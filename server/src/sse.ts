import type { Response } from 'express';
import type { AgentEvent } from '@web-agent/shared';

/**
 * 后端手写 text/event-stream (plan §4.4 / §〇.5 提示⑤):
 * 任务要 POST 传参,EventSource 只支持 GET 且不能带 body,所以前端用 fetch + ReadableStream 读流。
 *
 * 断线重连支持:
 * - 每个事件带自增 id(`id:` 行),前端记录最后收到的 id,重连时带 ?after=<id> 只补缺的部分。
 * - 心跳注释帧:模型长思考期间可能几十秒没有事件,中间代理/移动网络会掐"空闲"连接;
 *   定期发 `: hb` 注释(SSE 规范里以冒号开头的行是注释,客户端解析时自然忽略)保活。
 */
const HEARTBEAT_MS = 15_000;

export class SseChannel {
  private closed = false;
  private heartbeat: NodeJS.Timeout;
  private closeListeners: Array<() => void> = [];

  constructor(private res: Response, extraHeaders: Record<string, string> = {}) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // 关键:关掉 nginx/代理缓冲,否则事件会被攒着一次性吐出,失去 "实时" 意义
      'X-Accel-Buffering': 'no',
      ...extraHeaders,
    });
    // 立刻发一个注释行,促使部分代理 flush 响应头
    res.write(': connected\n\n');
    this.heartbeat = setInterval(() => {
      if (!this.closed) this.res.write(': hb\n\n');
    }, HEARTBEAT_MS);
    res.on('close', () => this.markClosed());
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** 连接断开(客户端息屏/切网)或主动 close 时触发 —— taskhub 靠它移除订阅者 */
  onClose(cb: () => void): void {
    if (this.closed) cb();
    else this.closeListeners.push(cb);
  }

  send(event: AgentEvent, id?: number): void {
    if (this.closed) return;
    // id: <n>\nevent: <type>\ndata: <json>\n\n —— 标准 SSE 帧
    if (id !== undefined) this.res.write(`id: ${id}\n`);
    this.res.write(`event: ${event.type}\n`);
    this.res.write(`data: ${JSON.stringify(event.data)}\n\n`);
  }

  close(): void {
    if (this.closed) return;
    this.markClosed();
    this.res.end();
  }

  private markClosed(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.heartbeat);
    for (const cb of this.closeListeners) cb();
    this.closeListeners = [];
  }
}
