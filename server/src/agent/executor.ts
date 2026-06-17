import type { Locator, Page } from 'playwright';
import type { ToolCall, ToolResult } from '@web-agent/shared';
import { REF_ATTR } from './observer.js';
import { settle } from '../browser/manager.js';
import { llm } from '../llm/client.js';

/**
 * Executor (plan §4.2):接收模型的工具调用 → 用 Playwright 执行 → 返回结果。
 *
 * 关键约束:
 * - 元素定位走 ref(executor 只认"最近一次 observe 写到 DOM 上的 data-agent-ref"),
 *   不接受 CSS 选择器(plan §〇.5 提示⑥)。
 * - 每个会改变页面的动作后调用 settle(),不给模型 wait 工具。
 * - 失败要"可恢复":分类错误(element-not-found / timeout / navigation / bad-args),
 *   反馈给模型让它换策略(ReAct 式容错,Phase 5 深化)。
 */

const ACTION_TIMEOUT = 8000;
/** extract 喂给模型的正文上限(字符)。决策观察很精简,只有"读页面"这步才吃这么多。 */
const EXTRACT_TEXT_LIMIT = 15000;

function byRef(page: Page, ref: string): Locator {
  return page.locator(`[${REF_ATTR}="${ref}"]`);
}

export async function execute(page: Page, call: ToolCall): Promise<ToolResult> {
  try {
    switch (call.tool) {
      case 'navigate':
        return await doNavigate(page, String(call.params.url ?? ''));
      case 'click':
        return await doClick(page, String(call.params.ref ?? ''));
      case 'type':
        return await doType(page, String(call.params.ref ?? ''), String(call.params.text ?? ''), Boolean(call.params.submit));
      case 'scroll':
        return await doScroll(page, call.params.direction === 'up' ? 'up' : 'down');
      case 'extract':
        return await doExtract(page, String(call.params.query ?? ''));
      case 'done':
        return { ok: true, detail: String(call.params.result ?? '') };
      default:
        return { ok: false, detail: `未知工具:${call.tool}`, errorKind: 'bad-args' };
    }
  } catch (e) {
    return classify(e, call);
  }
}

async function doNavigate(page: Page, url: string): Promise<ToolResult> {
  if (!/^https?:\/\//i.test(url)) return { ok: false, detail: `非法 URL:${url}`, errorKind: 'bad-args' };
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  } catch {
    // 瞬时网络/超时:容错重试一次,仍失败则交给 classify 上报 navigation 错误
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  }
  await settle(page);
  return { ok: true, detail: `已打开 ${url}` };
}

async function doClick(page: Page, ref: string): Promise<ToolResult> {
  if (!ref) return { ok: false, detail: '缺少 ref', errorKind: 'bad-args' };
  const loc = byRef(page, ref);
  if ((await loc.count()) === 0) return { ok: false, detail: `找不到元素 ${ref}(可能页面已变,需重新观察)`, errorKind: 'element-not-found' };
  await loc.first().click({ timeout: ACTION_TIMEOUT });
  await settle(page);
  return { ok: true, detail: `已点击 ${ref}` };
}

async function doType(page: Page, ref: string, text: string, submit: boolean): Promise<ToolResult> {
  if (!ref) return { ok: false, detail: '缺少 ref', errorKind: 'bad-args' };
  const loc = byRef(page, ref);
  if ((await loc.count()) === 0) return { ok: false, detail: `找不到输入框 ${ref}`, errorKind: 'element-not-found' };
  await loc.first().fill(text, { timeout: ACTION_TIMEOUT });
  if (submit) {
    await loc.first().press('Enter');
    await settle(page);
    return { ok: true, detail: `已在 ${ref} 输入「${text}」并回车提交` };
  }
  return { ok: true, detail: `已在 ${ref} 输入「${text}」` };
}

async function doScroll(page: Page, direction: 'up' | 'down'): Promise<ToolResult> {
  const dy = direction === 'down' ? 800 : -800;
  await page.evaluate((d) => window.scrollBy(0, d), dy);
  await page.waitForTimeout(300);
  return { ok: true, detail: `已向${direction === 'down' ? '下' : '上'}滚动` };
}

/**
 * extract:不是 DOM 取值,而是一次抽取式 LLM 调用 (plan §4.2)。
 * 这里另抓"更完整的页面文本"(不是 Observer 给决策用的精简 lead),再交给模型抽。
 */
async function doExtract(page: Page, query: string): Promise<ToolResult> {
  if (!query) return { ok: false, detail: '缺少 query', errorKind: 'bad-args' };
  // 只取正文区(main/article),丢掉左侧导航/侧边栏/页脚等噪声 —— 长文档站点尤其关键
  const raw = await page.evaluate(() => {
    const main = document.querySelector('main, article, [role="main"]') as HTMLElement | null;
    return (main ?? document.body)?.innerText ?? '';
  });
  const cleaned = raw.replace(/\n{3,}/g, '\n\n').trim();
  const text = cleaned.slice(0, EXTRACT_TEXT_LIMIT);
  const { text: answer, tokens } = await llm.extract(text, query);
  // 正文被截断时告知模型,它可据此 scroll 或换更聚焦的 query
  const note = cleaned.length > EXTRACT_TEXT_LIMIT ? `(注:正文过长,仅抽取了前 ${EXTRACT_TEXT_LIMIT} 字符)` : '';
  return { ok: true, detail: answer + (note ? `\n${note}` : ''), llmTokens: tokens };
}

/** 把异常分类成可反馈给模型的错误 —— 区分"页面问题"和别的(plan §5 容错) */
function classify(e: unknown, call: ToolCall): ToolResult {
  const msg = e instanceof Error ? e.message : String(e);
  if (/Timeout.*exceeded|waiting for/i.test(msg)) {
    return { ok: false, detail: `执行 ${call.tool} 超时:元素可能不可点击/页面没加载完。原始:${msg.split('\n')[0]}`, errorKind: 'timeout' };
  }
  if (/net::|ERR_|navigation|goto/i.test(msg)) {
    return { ok: false, detail: `导航失败:${msg.split('\n')[0]}`, errorKind: 'navigation' };
  }
  return { ok: false, detail: `执行 ${call.tool} 出错:${msg.split('\n')[0]}`, errorKind: 'unknown' };
}
