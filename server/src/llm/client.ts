import OpenAI from 'openai';
import { config, llmConfigured } from '../config.js';

/**
 * 模型调用封装 —— 可换 provider (plan §2.1)。
 * 只认 "OpenAI 兼容端点 + Function Calling",换 DeepSeek / 智谱 / OpenAI 只改 .env 三个值。
 * key 只在后端,绝不下发前端。
 */
class LlmClient {
  private client: OpenAI;

  constructor() {
    this.client = new OpenAI({
      baseURL: config.llm.baseUrl,
      apiKey: config.llm.apiKey || 'missing',
    });
  }

  get model(): string {
    return config.llm.model;
  }

  /** Phase 0 连通性验证:随便问一句,确认 key + 端点 + 模型可用 */
  async ping(): Promise<{ ok: boolean; model: string; reply?: string; error?: string }> {
    if (!llmConfigured()) {
      return { ok: false, model: this.model, error: '未配置 LLM_API_KEY (复制 .env.example 为 .env 并填入)' };
    }
    try {
      const r = await this.client.chat.completions.create({
        model: this.model,
        messages: [{ role: 'user', content: '回复两个字:OK' }],
        max_tokens: 64,
      });
      const msg = r.choices[0]?.message as { content?: string; reasoning_content?: string } | undefined;
      // 兼容"推理型"模型:正文为空时退回 reasoning_content,确认它确实在产出
      const reply = (msg?.content?.trim() || msg?.reasoning_content?.trim() || '').slice(0, 60);
      return { ok: true, model: this.model, reply };
    } catch (e) {
      return { ok: false, model: this.model, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** 暴露底层 client,供 Phase 2/3 的 function-calling / extract 复用 */
  get raw(): OpenAI {
    return this.client;
  }
}

export const llm = new LlmClient();
