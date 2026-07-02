import { Router } from 'express';
import { nanoid } from 'nanoid';
import { SseChannel } from '../sse.js';
import { runAgent } from '../agent/loop.js';
import { createSession, getSession } from '../taskhub.js';

export const taskRouter = Router();

/**
 * 待确认操作登记表(human-in-the-loop)。
 * 循环里碰到危险动作 → emit 'confirm' → 在这里挂一个 pending promise,
 * 等前端 POST /api/task/:id/confirm 来 resolve。
 * confirm 事件也进会话缓冲 —— 断线重连回放后,前端照样能弹出确认框。
 */
const pendingConfirms = new Map<string, (approved: boolean) => void>();
const CONFIRM_TIMEOUT = 120_000;

/**
 * POST /api/task —— 跑一个任务,SSE 流式推执行过程 (plan §4)。
 * 因为要 POST 传 goal,前端用 fetch + ReadableStream 读流(不能用 EventSource)。
 * 任务 id 通过响应头 X-Task-Id 回传,供 HITL 确认 / 断线重连 / 停止用。
 *
 * 任务与连接解耦(taskhub):事件写进会话缓冲再广播,本连接只是首个订阅者。
 * 息屏/切网断了这条流,任务照跑;前端拿 X-Task-Id 走 GET /:id/stream 重连续播。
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
  const session = createSession(taskId, goal);
  const channel = new SseChannel(res, {
    'X-Task-Id': taskId,
    'Access-Control-Expose-Headers': 'X-Task-Id',
  });
  session.subscribe(channel);

  const requestConfirm = autoConfirm
    ? async () => true
    : (info: { tool: string; params: Record<string, unknown>; reason: string }) =>
        new Promise<boolean>((resolve) => {
          session.emit({ type: 'confirm', data: info });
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
      emit: (e) => session.emit(e),
      screenshots: true,
      requestConfirm,
      // 注意:不再以"连接断了"为中止条件 —— 只有显式 POST /:id/stop 才停任务
      shouldAbort: () => session.stopRequested,
    });
  } catch (e) {
    session.emit({ type: 'error', data: { message: e instanceof Error ? e.message : String(e) } });
  } finally {
    pendingConfirms.delete(taskId);
    session.finish(); // 关掉所有订阅者;缓冲留 TTL 供迟到的重连拿结局
  }
});

/**
 * GET /api/task/:id/stream?after=<eventId> —— 断线重连 / 刷新重挂。
 * 回放缓冲里 id > after 的事件(after=0 即全量重建),任务还在跑就续上直播。
 */
taskRouter.get('/:id/stream', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    // 会话已过期/进程重启:前端退回 /api/tasks/:id 读持久化的最终记录
    res.status(404).json({ error: '任务会话不存在(可能已过期)' });
    return;
  }
  const after = Math.max(0, Number(req.query.after ?? 0) || 0);
  const channel = new SseChannel(res);
  session.subscribe(channel, after);
});

/**
 * POST /api/task/:id/stop —— 显式停止任务(取代旧的"断连即中止")。
 * 若任务正卡在 HITL 等确认,顺手替它回"拒绝",让循环尽快走到 abort 检查点。
 */
taskRouter.post('/:id/stop', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: '任务不存在' });
    return;
  }
  session.stopRequested = true;
  pendingConfirms.get(req.params.id)?.(false);
  res.json({ ok: true, finished: session.finished });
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
