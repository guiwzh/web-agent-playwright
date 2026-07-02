import type { AgentEvent } from '@web-agent/shared';
import type { SseChannel } from './sse.js';

/**
 * 任务会话中心 —— 把"任务的生命周期"和"某一条 SSE 连接的生命周期"解耦。
 *
 * 之前:POST /api/task 的连接一断(息屏/切网/刷新),shouldAbort 就把任务杀了,过程也丢了。
 * 现在:任务事件先进会话缓冲(每个事件带自增 id),连接只是"订阅者":
 *   - 断线 → 只是少了一个订阅者,任务照跑;
 *   - 重连(GET /api/task/:id/stream?after=<id>)→ 回放缺失的事件再续上直播;
 *   - after=0 全量回放 → 刷新页面/换设备也能完整重建执行时间线。
 * 停止任务改为显式 POST /api/task/:id/stop(stopRequested 由主循环轮询)。
 *
 * 边界(单用户 demo 口径,plan §6"单并发"声明的延伸):内存缓冲、进程重启即失
 * (最终结果仍有 store/db 持久化);缓冲有条数上限,截图只保留最新一张。
 */

/** 完结会话保留时长 —— 断线的客户端在这窗口内重连仍能拿到结局 */
const FINISHED_TTL = 10 * 60_000;
/** 单任务事件缓冲上限(流式 think 会产生大量小事件;超限丢最旧,after=0 回放可能不完整) */
const MAX_BUFFER = 20_000;
/** 同时保留的会话数上限(防内存泄漏;超限先踢最旧的已完结会话) */
const MAX_SESSIONS = 20;

interface BufferedEvent {
  id: number;
  event: AgentEvent;
}

export class TaskSession {
  readonly taskId: string;
  readonly goal: string;
  readonly createdAt = Date.now();
  finished = false;
  finishedAt?: number;
  /** 用户 POST /stop 后置位;Agent 主循环每步开头轮询它 */
  stopRequested = false;

  private seq = 0;
  private buffer: BufferedEvent[] = [];
  private subscribers = new Set<SseChannel>();

  constructor(taskId: string, goal: string) {
    this.taskId = taskId;
    this.goal = goal;
  }

  /** Agent 循环的 emit 入口:编号 → 进缓冲 → 广播给所有在线订阅者 */
  emit(event: AgentEvent): void {
    // 截图很大(每张几十 KB base64)且前端只展示最新一张 —— 缓冲里只留最新,旧的就地抹掉
    if (event.type === 'observe' && event.data.screenshot) {
      for (let i = this.buffer.length - 1; i >= 0; i--) {
        const prev = this.buffer[i].event;
        if (prev.type === 'observe' && prev.data.screenshot) {
          delete prev.data.screenshot;
          break;
        }
      }
    }
    const id = ++this.seq;
    this.buffer.push({ id, event });
    if (this.buffer.length > MAX_BUFFER) this.buffer.splice(0, this.buffer.length - MAX_BUFFER);
    for (const ch of this.subscribers) ch.send(event, id);
  }

  /** 订阅:先回放 after 之后的缓冲事件,再挂成直播订阅者;已完结则回放完直接关流 */
  subscribe(ch: SseChannel, after = 0): void {
    for (const b of this.buffer) {
      if (b.id > after) ch.send(b.event, b.id);
    }
    if (this.finished) {
      ch.close();
      return;
    }
    this.subscribers.add(ch);
    ch.onClose(() => this.subscribers.delete(ch));
  }

  /** 任务结束(done/failed/aborted 都算):关掉所有在线订阅者,缓冲留 TTL 供迟到重连 */
  finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.finishedAt = Date.now();
    for (const ch of this.subscribers) ch.close();
    this.subscribers.clear();
  }
}

const sessions = new Map<string, TaskSession>();

export function createSession(taskId: string, goal: string): TaskSession {
  if (sessions.size >= MAX_SESSIONS) evictOldestFinished();
  const s = new TaskSession(taskId, goal);
  sessions.set(taskId, s);
  return s;
}

export function getSession(taskId: string): TaskSession | undefined {
  return sessions.get(taskId);
}

function evictOldestFinished(): void {
  let oldest: TaskSession | undefined;
  for (const s of sessions.values()) {
    if (s.finished && (!oldest || (s.finishedAt ?? 0) < (oldest.finishedAt ?? 0))) oldest = s;
  }
  if (oldest) sessions.delete(oldest.taskId);
}

// 定期清理过期的完结会话;unref 避免拖住进程退出
setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) {
    if (s.finished && now - (s.finishedAt ?? now) > FINISHED_TTL) sessions.delete(s.taskId);
  }
}, 60_000).unref();
