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

  /**
   * 把历史步骤压成紧凑摘要(不含旧观察)。
   * 例外:extract 的结果是"找到的信息/交付物"本身,要尽量完整保留 —— 否则模型
   * 在历史里只看到前 100 字,会误以为没拿到内容而反复重抽(实测烧 8 次)。
   * 其它工具(click/type/navigate)的结果只是状态,压到 100 字即可。
   */
  compact(): string {
    if (!this.steps.length) return '';
    return this.steps
      .map((s) => {
        const status = s.result.ok ? '成功' : `失败(${s.result.errorKind ?? 'err'})`;
        const limit = s.tool === 'extract' && s.result.ok ? 1200 : 100;
        return `第${s.step}步: ${s.tool}(${briefParams(s.params)}) → ${status}: ${truncate(s.result.detail, limit)}`;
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
