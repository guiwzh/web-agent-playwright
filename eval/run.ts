/**
 * 基准跑分脚本 (plan §3 Phase 0 / §6 数据)。
 * 黑盒驱动:POST /api/task,读 SSE 流到 done,再用 expectedIncludes/Excludes 判成功。
 * 输出:逐任务结果 + 总成功率 + 平均步数 / token —— README "成功率" 数据的来源。
 *
 * 用法:先 `pnpm dev` 起服务 (并配好 .env 的 key),再 `pnpm eval`。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

interface Task {
  id: string;
  category: string;
  goal: string;
  startUrl?: string;
  expectedIncludes?: string[];
  expectedExcludes?: string[];
}
interface TaskFile {
  baseUrl: string;
  tasks: Task[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
const spec: TaskFile = JSON.parse(fs.readFileSync(path.join(here, 'tasks.json'), 'utf8'));

interface RunResult {
  id: string;
  category: string;
  ok: boolean;
  steps: number;
  tokens: number;
  result: string;
  reason?: string;
}

/** 读一个 SSE 流,收集 done / error / token / action 事件 */
async function runTask(baseUrl: string, task: Task): Promise<RunResult> {
  const res = await fetch(`${baseUrl}/api/task`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // autoConfirm:跑分无人值守,自动批准 HITL 危险动作(UI 里才走人工确认)
    body: JSON.stringify({ goal: task.goal, startUrl: task.startUrl, autoConfirm: true }),
  });
  if (!res.ok || !res.body) {
    return { id: task.id, category: task.category, ok: false, steps: 0, tokens: 0, result: '', reason: `HTTP ${res.status}` };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result = '';
  let steps = 0;
  let tokens = 0;
  let error = '';

  // 简易 SSE 解析:按空行切帧,取 event: / data: 两行
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const evLine = frame.split('\n').find((l) => l.startsWith('event:'));
      const dataLine = frame.split('\n').find((l) => l.startsWith('data:'));
      if (!evLine || !dataLine) continue;
      const type = evLine.slice(6).trim();
      const data = JSON.parse(dataLine.slice(5).trim());
      if (type === 'action') steps++;
      if (type === 'token') tokens = data.cumulative ?? tokens;
      if (type === 'done') result = data.result ?? '';
      if (type === 'error') error = data.message ?? 'error';
    }
  }

  const includesOk = (task.expectedIncludes ?? []).every((s) => result.includes(s));
  const excludesOk = (task.expectedExcludes ?? []).every((s) => !result.includes(s));
  const ok = !error && includesOk && excludesOk;
  return {
    id: task.id,
    category: task.category,
    ok,
    steps,
    tokens,
    result: result.slice(0, 80),
    reason: error || (ok ? undefined : '断言未通过'),
  };
}

async function main() {
  console.log(`\n基准任务集:${spec.tasks.length} 个 · 目标 ${spec.baseUrl}\n`);
  const results: RunResult[] = [];
  for (const task of spec.tasks) {
    process.stdout.write(`  跑 ${task.id} ... `);
    try {
      const r = await runTask(spec.baseUrl, task);
      results.push(r);
      console.log(`${r.ok ? '✅' : '❌'}  steps=${r.steps} tokens=${r.tokens} ${r.reason ?? ''}`);
    } catch (e) {
      results.push({ id: task.id, category: task.category, ok: false, steps: 0, tokens: 0, result: '', reason: String(e) });
      console.log(`❌  ${e instanceof Error ? e.message : e}`);
    }
  }

  const passed = results.filter((r) => r.ok).length;
  const rate = ((passed / results.length) * 100).toFixed(0);
  const avgSteps = (results.reduce((a, r) => a + r.steps, 0) / results.length).toFixed(1);
  const avgTokens = Math.round(results.reduce((a, r) => a + r.tokens, 0) / results.length);
  console.log(`\n  成功率 ${passed}/${results.length} = ${rate}%  ·  平均步数 ${avgSteps}  ·  平均 token ${avgTokens}\n`);
  process.exit(passed === results.length ? 0 : 1);
}

main();
