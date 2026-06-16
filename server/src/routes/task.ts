import { Router } from 'express';
import { nanoid } from 'nanoid';
import { SseChannel } from '../sse.js';
import { runAgent } from '../agent/loop.js';

export const taskRouter = Router();

/**
 * 待确认操作登记表(human-in-the-loop)。
 * 循环里碰到危险动作 → emit 'confirm' → 在这里挂一个 pending promise,
 * 等前端 POST /api/task/:id/confirm 来 resolve。
 */
const pendingConfirms = new Map<string, (approved: boolean) => void>();
const CONFIRM_TIMEOUT = 120_000;

/**
 * POST /api/task —— 跑一个任务,SSE 流式推执行过程 (plan §4)。
 * 因为要 POST 传 goal,前端用 fetch + ReadableStream 读流(不能用 EventSource)。
 * 任务 id 通过响应头 X-Task-Id 回传,供 HITL 确认用。
 */
taskRouter.post('/', async (req, res) => {
  const goal = String(req.body?.goal ?? '').trim();
  const startUrl = req.body?.startUrl ? String(req.body.startUrl) : undefined;
  const autoConfirm = Boolean(req.body?.autoConfirm); // eval / 自动化跑分用:自动批准危险动作
  if (!goal) {
    res.status(400).json({ error: '需要 goal' });
    return;
  }

  const taskId = nanoid();
  const channel = new SseChannel(res, {
    'X-Task-Id': taskId,
    'Access-Control-Expose-Headers': 'X-Task-Id',
  });

  const requestConfirm = autoConfirm
    ? async () => true
    : (info: { tool: string; params: Record<string, unknown>; reason: string }) =>
        new Promise<boolean>((resolve) => {
          channel.send({ type: 'confirm', data: info });
          const timer = setTimeout(() => {
            pendingConfirms.delete(taskId);
            resolve(false); // 超时未确认 → 安全起见拒绝
          }, CONFIRM_TIMEOUT);
          pendingConfirms.set(taskId, (approved) => {
            clearTimeout(timer);
            pendingConfirms.delete(taskId);
            resolve(approved);
          });
        });

  try {
    await runAgent({
      id: taskId,
      goal,
      startUrl,
      emit: (e) => channel.send(e),
      screenshots: true,
      requestConfirm,
      shouldAbort: () => channel.isClosed,
    });
  } catch (e) {
    channel.send({ type: 'error', data: { message: e instanceof Error ? e.message : String(e) } });
  } finally {
    pendingConfirms.delete(taskId);
    channel.close();
  }
});

/** 前端对 HITL 确认事件的回应 */
taskRouter.post('/:id/confirm', (req, res) => {
  const resolve = pendingConfirms.get(req.params.id);
  if (!resolve) {
    res.status(404).json({ error: '没有待确认的操作(可能已超时)' });
    return;
  }
  resolve(Boolean(req.body?.approved));
  res.json({ ok: true });
});
