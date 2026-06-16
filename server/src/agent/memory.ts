import type { ToolResult } from '@web-agent/shared';

/**
 * 循环历史治理 (plan §〇.9 / §4.3) —— Agent 真正的 token 大头。
 *
 * 核心思想:每步都把"当前页完整观察"塞进 prompt(由 loop 负责),而 **过往步骤只压成
 * 一行 action+result 摘要**,不保留旧观察、旧截图、旧思维链。这样 prompt 大小主要由
 * "当前观察"决定,不会随步数线性累积膨胀 —— 这是模型多步后不变笨、不跑飞、不烧钱的关键。
 */
export interface HistoryStep {
  step: number;
  tool: string;
  params: Record<string, unknown>;
  result: ToolResult;
}

export class Memory {
  private steps: HistoryStep[] = [];

  push(s: HistoryStep): void {
    this.steps.push(s);
  }

  get size(): number {
    return this.steps.length;
  }

  /** 把所有历史步骤压成紧凑的一行行摘要(不含旧观察) */
  compact(): string {
    if (!this.steps.length) return '';
    return this.steps
      .map((s) => {
        const status = s.result.ok ? '成功' : `失败(${s.result.errorKind ?? 'err'})`;
        return `第${s.step}步: ${s.tool}(${briefParams(s.params)}) → ${status}: ${truncate(s.result.detail, 100)}`;
      })
      .join('\n');
  }
}

function briefParams(p: Record<string, unknown>): string {
  const parts = Object.entries(p).map(([k, v]) => `${k}=${truncate(String(v), 40)}`);
  return parts.join(', ');
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}
