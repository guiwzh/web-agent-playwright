/**
 * 前后端共享契约 (plan §4)。
 * 所有跨进程的数据结构都在这里定义,前端 / 后端 / eval 共用,避免协议漂移。
 */

// ───────────────────────── 页面感知契约 (plan §4.1) ─────────────────────────

/** 一个可交互元素。模型靠 ref 指代要操作的元素;ref 的生命周期 = 一次 observe。 */
export interface ObservedElement {
  /** 稳定引用 id (如 "e12"),executor 据此定位回真实元素 */
  ref: string;
  /** button / link / textbox / checkbox ... */
  role: string;
  /** 可访问名称 (按钮文字、输入框 label) */
  name: string;
  /** disabled / checked / selected / expanded ... (多个用空格连接) */
  state?: string;
  /** 输入框当前值 */
  value?: string;
}

/** Observer 输出:把可访问性树裁剪成模型友好的结构。 */
export interface PageObservation {
  url: string;
  title: string;
  /** 可交互元素清单 */
  elements: ObservedElement[];
  /** 关键正文摘要 (仅用于决策时的少量上下文;extract 任务另抓完整文本,见 §4.2) */
  text?: string;
  /** 是否因超长被截断 */
  truncated: boolean;
  /** 裁剪 / 序列化后的 token 估算 */
  tokenEstimate: number;
  /** 裸 HTML 的 token 估算 (用于 "a11y 树省 30x" 的对比数据) */
  rawTokenEstimate: number;
}

// ───────────────────────── 工具协议 (plan §4.2) ─────────────────────────

export type ToolName =
  | 'navigate'
  | 'click'
  | 'type'
  | 'scroll'
  | 'extract'
  | 'done';

export interface ToolCall {
  tool: ToolName;
  params: Record<string, unknown>;
}

export interface ToolResult {
  ok: boolean;
  /** 给模型看的简短结果描述 (成功摘要或错误信息) */
  detail: string;
  /** 区分 "页面问题" vs "模型理解错" —— 容错时用 (plan §5) */
  errorKind?: 'element-not-found' | 'timeout' | 'navigation' | 'bad-args' | 'unknown';
  /** 本次工具内部消耗的 LLM token (目前仅 extract 是抽取式 LLM 调用);用于诚实的总量统计 */
  llmTokens?: number;
}

// ───────────────────────── SSE 事件契约 (plan §4.4) ─────────────────────────

export type AgentEvent =
  | { type: 'plan'; data: { steps: string[] } }
  | {
      type: 'observe';
      data: {
        url: string;
        title: string;
        elementCount: number;
        tokenEstimate: number;
        rawTokenEstimate: number;
        /** 仅供前端 "浏览器画面" 展示,绝不进模型 prompt (plan §〇.8) */
        screenshot?: string;
      };
    }
  /** 增量语义:reasoning 是流式思维链的一小段 delta,前端按序追加到当前步骤(打字机) */
  | { type: 'think'; data: { reasoning: string } }
  | { type: 'action'; data: { tool: string; params: Record<string, unknown> } }
  | { type: 'result'; data: ToolResult }
  /** human-in-the-loop:危险动作执行前请求确认,前端 POST /api/task/:id/confirm 回应 */
  | { type: 'confirm'; data: { tool: string; params: Record<string, unknown>; reason: string } }
  /** token 随步数增长曲线 (循环历史治理的证据数据) */
  | { type: 'token'; data: { step: number; promptTokens: number; cumulative: number } }
  | { type: 'done'; data: { result: string; steps: number; verified: boolean } }
  /** 用户主动停止 (POST /api/task/:id/stop) —— 与 error 区分,前端展示为"已中止" */
  | { type: 'aborted'; data: { message: string } }
  | { type: 'error'; data: { message: string } };

export type AgentEventType = AgentEvent['type'];

// ───────────────────────── 任务请求 / 持久化 ─────────────────────────

export interface TaskRequest {
  goal: string;
  /** 起始 URL;不传则由 plan 决定首个 navigate */
  startUrl?: string;
}

/** 一步的完整 trace (plan §5 可观测性) */
export interface StepTrace {
  step: number;
  observeTokens: number;
  promptTokens: number;
  reasoning: string;
  tool: string;
  params: Record<string, unknown>;
  result: ToolResult;
  /** 本步耗时 (ms) */
  durationMs: number;
}

export interface TaskRecord {
  id: string;
  goal: string;
  startUrl?: string;
  status: 'running' | 'done' | 'failed' | 'aborted';
  plan: string[];
  steps: StepTrace[];
  result?: string;
  verified?: boolean;
  /** 累计 token */
  totalTokens: number;
  createdAt: number;
  finishedAt?: number;
  error?: string;
}

// ───────────────────────── 工具函数 (前后端共用) ─────────────────────────

/**
 * 极简 token 估算 (无需依赖 tokenizer):
 * 中文按 ~1.5 char/token、英文按 ~4 char/token 粗估,够做 "前后对比" 用。
 * 面试口径:这是估算不是精确计数,真要精确可换 tiktoken,但治理趋势看估算足够。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[一-鿿]/g) || []).length;
  const rest = text.length - cjk;
  return Math.ceil(cjk / 1.5 + rest / 4);
}
