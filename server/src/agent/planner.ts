import { llm } from '../llm/client.js';

/**
 * Planner (plan §3 Phase 3 / §4.3):高层目标 → 高层计划(步骤列表)。
 *
 * 作用是"给方向",不是死命令 —— 循环里会按真实页面动态调整(ReAct)。
 * 所以即便计划粗糙也无妨;解析失败就退回"计划 = 目标本身"。
 */
export async function plan(goal: string): Promise<{ steps: string[]; tokens: number }> {
  try {
    const r = await llm.raw.chat.completions.create({
      model: llm.model,
      messages: [
        {
          role: 'system',
          content:
            '你是网页操作任务的规划助手。把用户的高层任务拆成 2~5 个高层步骤' +
            '(例如「打开搜索页 → 输入关键词搜索 → 打开第一条结果 → 提取信息」)。' +
            '只输出一个 JSON 字符串数组,不要解释、不要 markdown 代码块。',
        },
        { role: 'user', content: goal },
      ],
      max_tokens: 500,
    });
    const tokens = (r.usage?.prompt_tokens ?? 0) + (r.usage?.completion_tokens ?? 0);
    const msg = r.choices[0]?.message as { content?: string; reasoning_content?: string } | undefined;
    const text = msg?.content?.trim() || msg?.reasoning_content?.trim() || '';
    const arr = extractJsonArray(text);
    if (arr && arr.length) return { steps: arr.slice(0, 6).map((s) => String(s)), tokens };
    return { steps: [goal], tokens };
  } catch {
    /* 规划失败不致命,走兜底 */
    return { steps: [goal], tokens: 0 };
  }
}

function extractJsonArray(text: string): unknown[] | null {
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) return null;
  try {
    const a = JSON.parse(m[0]);
    return Array.isArray(a) ? a : null;
  } catch {
    return null;
  }
}
