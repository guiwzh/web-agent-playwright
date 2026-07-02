import { nanoid } from 'nanoid';
import type { AgentEvent, TaskRecord, ToolName } from '@web-agent/shared';
import { browserManager, settle } from '../browser/manager.js';
import { observe } from './observer.js';
import { execute } from './executor.js';
import { plan as makePlan } from './planner.js';
import { Memory } from './memory.js';
import { buildLoopMessages } from './prompt.js';
import { TOOLS } from './tools.js';
import { llm } from '../llm/client.js';
import { config } from '../config.js';
import { saveTask } from '../store/db.js';

/**
 * Agent 主循环 (plan §3 Phase 3 / §4.3) —— 项目灵魂。
 *
 *   plan = planner(goal)                  // 给方向
 *   while step < MAX:
 *     obs  = observe()                    // 当前页完整观察
 *     ctx  = compact(history) + obs       // 历史压缩(token 大头治理)
 *     dec  = llm.decide(goal, plan, ctx)  // 决定下一动作
 *     if done: verify → 通过则结束,否则继续(防"假装完成")
 *     result = execute(dec)               // 执行
 *     失败 → 反馈给模型下轮调整(ReAct 式容错)
 *     重复动作/步数上限 → 终止(循环保护)
 *
 * 通过 emit 回调对外发事件 —— 不依赖 Express,Phase 4 的 SSE / Phase 3 的测试路由都能复用。
 */
export interface RunAgentOptions {
  goal: string;
  startUrl?: string;
  emit: (e: AgentEvent) => void;
  /** 指定任务 id(SSE 路由用它关联 HITL 确认);不传则自动生成 */
  id?: string;
  /** 是否在 observe 事件里带截图(SSE 展示用;测试时关掉省体积) */
  screenshots?: boolean;
  /** 客户端断开时让循环及时停下 */
  shouldAbort?: () => boolean;
  /** human-in-the-loop:危险动作执行前请求确认,返回 false 则跳过该动作 */
  requestConfirm?: (info: { tool: string; params: Record<string, unknown>; reason: string }) => Promise<boolean>;
}

const MAX_DONE_REJECTS = 2;

/** 危险动作模式(提交/支付/删除/登录等)—— 命中则走 human-in-the-loop 确认 */
const DANGER_PATTERN = /(提交|确认|下单|支付|付款|删除|发送|登录|注册|购买|submit|confirm|delete|pay|buy|sign\s?in|log\s?in|register)/i;

export async function runAgent(opts: RunAgentOptions): Promise<TaskRecord> {
  const { goal, startUrl, emit } = opts;
  const record: TaskRecord = {
    id: opts.id ?? nanoid(),
    goal,
    startUrl,
    status: 'running',
    plan: [],
    steps: [],
    totalTokens: 0,
    createdAt: Date.now(),
  };
  const memory = new Memory();
  let cumulativeTokens = 0;
  const { context, page } = await browserManager.newSession();

  try {
    // 1) 规划:目标 → 高层计划
    const planResult = await makePlan(goal);
    record.plan = planResult.steps;
    cumulativeTokens += planResult.tokens;
    emit({ type: 'plan', data: { steps: record.plan } });

    if (startUrl) {
      await page.goto(startUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await settle(page);
    }

    const actionSignatures: string[] = [];
    let doneRejects = 0;
    let step = 0;

    while (step < config.agent.maxSteps) {
      if (opts.shouldAbort?.()) {
        record.status = 'aborted';
        break;
      }

      // a) 观察(只有"最近一次"是完整观察)
      const obs = await observe(page);
      let screenshot: string | undefined;
      if (opts.screenshots) {
        screenshot = `data:image/jpeg;base64,${(await page.screenshot({ type: 'jpeg', quality: 40 })).toString('base64')}`;
      }
      emit({
        type: 'observe',
        data: {
          url: obs.url,
          title: obs.title,
          elementCount: obs.elements.length,
          tokenEstimate: obs.tokenEstimate,
          rawTokenEstimate: obs.rawTokenEstimate,
          screenshot,
        },
      });

      // b) 决策:plan + 压缩历史 + 当前观察
      const t0 = Date.now();
      const decision = await llm.decide({
        messages: buildLoopMessages(goal, record.plan, memory.compact(), obs),
        tools: TOOLS,
        // 思维链 delta 实时推给前端(SSE think 事件),打字机渲染;完整 reasoning 仍留在 decision 里进 trace
        onReasoningDelta: (t) => emit({ type: 'think', data: { reasoning: t } }),
      });
      cumulativeTokens += decision.promptTokens + decision.completionTokens;
      emit({ type: 'token', data: { step: step + 1, promptTokens: decision.promptTokens, cumulative: cumulativeTokens } });
      // 决策一次可长达几十秒,期间用户可能已请求停止 —— 执行动作前再查一次
      if (opts.shouldAbort?.()) {
        record.status = 'aborted';
        break;
      }

      const call = decision.toolCalls[0];

      // 模型没调工具:记一笔并继续(下轮再催它用工具)
      if (!call) {
        // think 是追加语义,补个换行和前面的思维链隔开
        if (decision.content) emit({ type: 'think', data: { reasoning: `\n${decision.content}` } });
        memory.push({ step: step + 1, tool: '(none)', params: {}, result: { ok: false, detail: '未调用任何工具;必须通过工具行动' } });
        step++;
        continue;
      }

      // c) done:校验防"假装完成"
      if (call.name === 'done') {
        const result = String(call.args.result ?? '');
        // 连续被拒 MAX 次后兜底接受,但诚实标记 verified=false(未通过真校验,避免死循环)
        if (doneRejects >= MAX_DONE_REJECTS) {
          record.status = 'done';
          record.result = result;
          record.verified = false;
          emit({ type: 'done', data: { result, steps: step + 1, verified: false } });
          break;
        }
        const verify = await verifyDone(goal, result);
        cumulativeTokens += verify.tokens;
        if (verify.ok) {
          record.status = 'done';
          record.result = result;
          record.verified = true;
          emit({ type: 'done', data: { result, steps: step + 1, verified: true } });
          break;
        }
        doneRejects++;
        memory.push({ step: step + 1, tool: 'done', params: call.args, result: { ok: false, detail: 'done 校验未通过:结果尚未满足目标,请继续操作' } });
        emit({ type: 'result', data: { ok: false, detail: 'done 校验未通过,继续执行' } });
        step++;
        continue;
      }

      // d) 普通工具:执行
      emit({ type: 'action', data: { tool: call.name, params: call.args } });
      const sig = `${call.name}:${JSON.stringify(call.args)}`;
      actionSignatures.push(sig);

      // human-in-the-loop:危险动作(提交/支付/删除…)执行前请求确认
      const danger = dangerOf(call, obs.elements);
      if (danger && config.agent.enableHitl && opts.requestConfirm) {
        const approved = await opts.requestConfirm({ tool: call.name, params: call.args, reason: danger });
        if (!approved) {
          const skipped = { ok: false as const, detail: `用户拒绝执行该操作(${danger}),已跳过` };
          emit({ type: 'result', data: skipped });
          memory.push({ step: step + 1, tool: call.name, params: call.args, result: skipped });
          step++;
          continue;
        }
      }

      const result = await execute(page, { tool: call.name as ToolName, params: call.args });
      cumulativeTokens += result.llmTokens ?? 0; // extract 等工具内部的 LLM 消耗也要计入
      emit({ type: 'result', data: result });

      memory.push({ step: step + 1, tool: call.name, params: call.args, result });
      record.steps.push({
        step: step + 1,
        observeTokens: obs.tokenEstimate,
        promptTokens: decision.promptTokens,
        reasoning: decision.reasoning,
        tool: call.name,
        params: call.args,
        result,
        durationMs: Date.now() - t0,
      });

      // e) 循环保护:
      //   ① 完全相同的动作出现 ≥3 次 → 卡死
      //   ② 同一工具连续调用 ≥4 次(参数略不同也算,如反复 extract 同一页)→ 卡死
      const exactRepeat = actionSignatures.filter((s) => s === sig).length >= 3;
      const sameToolStreak = actionSignatures.slice(-4).every((s) => s.startsWith(`${call.name}:`)) && actionSignatures.length >= 4;
      if (exactRepeat || sameToolStreak) {
        record.status = 'failed';
        record.error = '检测到重复动作(可能卡死)';
        emit({ type: 'error', data: { message: '检测到重复动作,终止以防死循环' } });
        break;
      }
      step++;
    }

    if (record.status === 'aborted') {
      emit({ type: 'aborted', data: { message: '任务已被用户停止' } });
    } else if (record.status === 'running') {
      record.status = 'failed';
      record.error = `达到最大步数 ${config.agent.maxSteps}`;
      emit({ type: 'error', data: { message: `达到最大步数 ${config.agent.maxSteps},终止` } });
    }
  } catch (e) {
    record.status = 'failed';
    record.error = e instanceof Error ? e.message : String(e);
    emit({ type: 'error', data: { message: record.error } });
  } finally {
    record.finishedAt = Date.now();
    record.totalTokens = cumulativeTokens;
    await browserManager.closeSession(context);
    await saveTask(record).catch(() => {});
  }

  return record;
}

/**
 * done 校验 (plan §3 Phase 3):把 goal + 声称结果交给模型问"是否真满足"。
 * 模型提前收工 / 谎报完成是 Agent 经典失败模式,这里轻量拦一道。
 * 已知局限:仍是模型判模型,模糊时默认放行以免死循环 —— 面试要诚实说明。
 */
async function verifyDone(goal: string, result: string): Promise<{ ok: boolean; tokens: number }> {
  try {
    const r = await llm.raw.chat.completions.create({
      model: llm.model,
      messages: [
        { role: 'system', content: '你是验收员。判断"声称的结果"是否满足"任务目标"。只要结果实质回答了目标就算满足,不必苛求措辞。最后只输出一个词:YES 或 NO。' },
        { role: 'user', content: `任务目标:${goal}\n声称的结果:${result}` },
      ],
      max_tokens: 600,
    });
    const tokens = (r.usage?.prompt_tokens ?? 0) + (r.usage?.completion_tokens ?? 0);
    const msg = r.choices[0]?.message as { content?: string; reasoning_content?: string } | undefined;
    // 关键:优先看最终 content(裁决),只有 content 没给结论时才退回 reasoning_content。
    // 否则思维链里的"可能不行…"会污染判断,导致误拒正确答案。
    const ok = parseYesNo(msg?.content ?? '') ?? parseYesNo(msg?.reasoning_content ?? '') ?? true;
    return { ok, tokens };
  } catch {
    return { ok: true, tokens: 0 }; // 校验本身出错不阻塞
  }
}

/** 从一段文本里取最后出现的 YES/NO;两者都没有返回 null(交给下一来源判断) */
function parseYesNo(text: string): boolean | null {
  const t = text.toUpperCase();
  const yes = t.lastIndexOf('YES');
  const no = t.lastIndexOf('NO');
  if (yes === -1 && no === -1) return null;
  return yes >= no;
}

/**
 * 判断一个动作是否"危险"(需 HITL 确认);返回原因字符串,否则空串。
 * 只盯"点击危险按钮(提交/支付/删除/登录…)"——搜索框回车这类不算,避免每次搜索都打断。
 */
function dangerOf(call: { name: string; args: Record<string, unknown> }, elements: { ref: string; name: string }[]): string {
  if (call.name === 'click') {
    const el = elements.find((e) => e.ref === String(call.args.ref));
    if (el && DANGER_PATTERN.test(el.name)) return `点击「${el.name}」可能提交/执行敏感操作`;
  }
  return '';
}
