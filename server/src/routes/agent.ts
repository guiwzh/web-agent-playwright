import { Router } from 'express';
import type { AgentEvent, ToolName } from '@web-agent/shared';
import { browserManager, settle } from '../browser/manager.js';
import { observe } from '../agent/observer.js';
import { execute } from '../agent/executor.js';
import { TOOLS, TOOL_NAMES } from '../agent/tools.js';
import { buildSingleStepMessages } from '../agent/prompt.js';
import { runAgent } from '../agent/loop.js';
import { llm } from '../llm/client.js';

export const agentRouter = Router();

/**
 * Phase 3 测试接口:跑完整 Agent 循环,把所有事件缓冲后一次性返回(非流式)。
 * Phase 4 会新增 SSE 版 /api/task,复用同一个 runAgent。
 */
agentRouter.post('/run', async (req, res) => {
  const goal = String(req.body?.goal ?? '').trim();
  const startUrl = req.body?.startUrl ? String(req.body.startUrl) : undefined;
  if (!goal) {
    res.status(400).json({ error: '需要 goal' });
    return;
  }
  const events: AgentEvent[] = [];
  try {
    const record = await runAgent({ goal, startUrl, emit: (e) => events.push(e) });
    res.json({ record, events });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

/**
 * Phase 2 单步接口:open → observe → llm.decide(tools) → execute → 再 observe。
 * 既验证 deepseek-v4-pro 的 Function Calling(fcSupported),也验证"操作→观察"闭环。
 */
agentRouter.post('/step', async (req, res) => {
  const goal = String(req.body?.goal ?? req.body?.instruction ?? '').trim();
  const url = String(req.body?.url ?? '').trim();
  if (!goal || !url) {
    res.status(400).json({ error: '需要 goal 和 url' });
    return;
  }

  const { context, page } = await browserManager.newSession();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await settle(page);

    const before = await observe(page);
    const decision = await llm.decide({ messages: buildSingleStepMessages(goal, before), tools: TOOLS });
    const first = decision.toolCalls[0];

    let result = null;
    let after = null;
    if (first) {
      result = await execute(page, { tool: first.name as ToolName, params: first.args });
      const obs = await observe(page);
      after = { url: obs.url, title: obs.title, elementCount: obs.elements.length };
    }

    res.json({
      fcSupported: decision.toolCalls.length > 0, // 命门:模型是否返回了结构化 tool_calls
      reasoning: decision.reasoning.slice(0, 400),
      content: decision.content.slice(0, 200),
      toolCalls: decision.toolCalls,
      unknownTool: first ? !TOOL_NAMES.has(first.name) : null,
      result,
      tokens: { prompt: decision.promptTokens, completion: decision.completionTokens },
      before: { url: before.url, elementCount: before.elements.length },
      after,
    });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    await browserManager.closeSession(context);
  }
});
