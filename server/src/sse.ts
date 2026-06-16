import type { Response } from 'express';
import type { AgentEvent } from '@web-agent/shared';

/**
 * 后端手写 text/event-stream (plan §4.4 / §〇.5 提示⑤):
 * 任务要 POST 传参,EventSource 只支持 GET 且不能带 body,所以前端用 fetch + ReadableStream 读流。
 */
export class SseChannel {
  private closed = false;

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
    res.on('close', () => {
      this.closed = true;
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  send(event: AgentEvent): void {
    if (this.closed) return;
    // event: <type>\ndata: <json>\n\n —— 标准 SSE 帧
    this.res.write(`event: ${event.type}\n`);
    this.res.write(`data: ${JSON.stringify(event.data)}\n\n`);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.res.end();
  }
}
