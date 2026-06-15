import type { Page } from 'playwright';
import { estimateTokens, type PageObservation, type ObservedElement } from '@web-agent/shared';

/**
 * Observer —— 页面感知层 (plan §1, §4.1)。整个项目的地基,也是 token 治理的核心。
 *
 * 思路 (面试黑盒红线①):像屏幕阅读器一样,把页面读成"语义化的可交互元素清单",
 * 而不是裸 HTML(冗长)或截图(要视觉模型、贵)。每个可交互元素算出 role/name/state/value,
 * 并打上一个稳定 ref(data-agent-ref),executor 之后靠这个 ref 把操作定位回真实元素。
 *
 * ref 生命周期 = 一次 observe (plan §4.1 ④):每次 observe 都先清掉旧 ref、重新编号,
 * 所以页面跳转/刷新后旧 ref 自动失效,executor 永远只用最近一次 observe 的 ref。
 */

/** executor 与 observer 之间的契约:用这个属性把 ref 写到真实 DOM 元素上 */
export const REF_ATTR = 'data-agent-ref';

const MAX_ELEMENTS = 150;
/** 决策观察里只带一小段正文做上下文;extract 任务另抓更完整文本 (plan §4.1 ⑤ / §4.2) */
const MAX_TEXT_LEAD = 600;

/**
 * 在页面上下文里执行的采集函数 (闭包内不能引用 Node 侧变量)。
 * 返回未裁剪的原始元素清单 + 标题 + URL + 正文 lead。
 */
function collectInPage(opts: { refAttr: string; maxText: number }) {
  const { refAttr, maxText } = opts;

  // 1) 清掉上一次 observe 留下的 ref —— 保证 ref 生命周期 = 一次 observe
  document.querySelectorAll('[' + refAttr + ']').forEach((el) => el.removeAttribute(refAttr));

  const interactiveTags = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY']);
  const interactiveRoles = new Set([
    'button', 'link', 'checkbox', 'radio', 'textbox', 'combobox', 'menuitem',
    'menuitemcheckbox', 'menuitemradio', 'tab', 'switch', 'option', 'searchbox',
    'slider', 'spinbutton',
  ]);

  function isVisible(el: Element): boolean {
    const style = window.getComputedStyle(el as HTMLElement);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = (el as HTMLElement).getBoundingClientRect();
    return rect.width > 0 || rect.height > 0;
  }

  function roleOf(el: Element): string {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName;
    if (tag === 'A') return el.hasAttribute('href') ? 'link' : 'generic';
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'SELECT') return 'combobox';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'INPUT') {
      const t = (el as HTMLInputElement).type;
      if (t === 'checkbox') return 'checkbox';
      if (t === 'radio') return 'radio';
      if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return 'button';
      if (t === 'search') return 'searchbox';
      if (t === 'range') return 'slider';
      if (t === 'number') return 'spinbutton';
      if (t === 'hidden') return 'hidden';
      return 'textbox';
    }
    return 'generic';
  }

  function cleanText(s: string): string {
    return s.replace(/\s+/g, ' ').trim();
  }

  /** 可访问名称近似算法 (accname 简化版):aria-label → labelledby → label → placeholder → 文本 → title */
  function accName(el: Element): string {
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();

    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const names = labelledby
        .split(/\s+/)
        .map((id) => document.getElementById(id))
        .filter((n): n is HTMLElement => !!n)
        .map((n) => cleanText(n.textContent || ''));
      if (names.filter(Boolean).length) return names.join(' ');
    }

    const id = el.getAttribute('id');
    if (id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (lbl) {
        const t = cleanText(lbl.textContent || '');
        if (t) return t;
      }
    }
    const wrap = el.closest('label');
    if (wrap) {
      const t = cleanText(wrap.textContent || '');
      if (t) return t;
    }

    const tag = el.tagName;
    if (tag === 'INPUT') {
      const input = el as HTMLInputElement;
      if ((input.type === 'submit' || input.type === 'button') && input.value) return input.value;
      const ph = input.getAttribute('placeholder');
      if (ph) return ph;
    }
    if (tag === 'TEXTAREA') {
      const ph = el.getAttribute('placeholder');
      if (ph) return ph;
    }
    if (tag === 'IMG') {
      const alt = el.getAttribute('alt');
      if (alt) return alt;
    }

    const t = cleanText(el.textContent || '');
    if (t) return t.slice(0, 120);
    const title = el.getAttribute('title');
    return title ? title.trim() : '';
  }

  function stateOf(el: Element): string {
    const s: string[] = [];
    const any = el as unknown as { disabled?: boolean; readOnly?: boolean; required?: boolean; checked?: boolean };
    if (any.disabled || el.getAttribute('aria-disabled') === 'true') s.push('disabled');
    if (any.readOnly) s.push('readonly');
    if (any.required || el.getAttribute('aria-required') === 'true') s.push('required');
    if (any.checked) s.push('checked');
    const exp = el.getAttribute('aria-expanded');
    if (exp) s.push(exp === 'true' ? 'expanded' : 'collapsed');
    if (el.getAttribute('aria-selected') === 'true') s.push('selected');
    return s.join(' ');
  }

  function valueOf(el: Element): string | undefined {
    const tag = el.tagName;
    if (tag === 'INPUT') {
      const input = el as HTMLInputElement;
      if (['checkbox', 'radio', 'submit', 'button', 'reset', 'image', 'password', 'hidden'].includes(input.type))
        return undefined;
      return input.value || undefined;
    }
    if (tag === 'TEXTAREA') return (el as HTMLTextAreaElement).value || undefined;
    if (tag === 'SELECT') {
      const sel = el as HTMLSelectElement;
      return sel.options[sel.selectedIndex]?.text || undefined;
    }
    return undefined;
  }

  const candidates = Array.from(
    document.querySelectorAll('a[href], button, input, select, textarea, summary, [role], [onclick], [tabindex], [contenteditable]'),
  );

  const seen = new Set<Element>();
  const elements: Array<{ ref: string; role: string; name: string; state?: string; value?: string }> = [];
  let idx = 0;

  for (const el of candidates) {
    if (seen.has(el)) continue;
    seen.add(el);

    if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'hidden') continue;
    if (!isVisible(el)) continue;

    const role = roleOf(el);
    const ce = el.getAttribute('contenteditable');
    const tabindex = el.getAttribute('tabindex');
    const interactive =
      interactiveTags.has(el.tagName) ||
      interactiveRoles.has(role) ||
      el.hasAttribute('onclick') ||
      (tabindex !== null && Number(tabindex) >= 0) ||
      (ce !== null && ce !== 'false');
    if (!interactive) continue;

    const name = accName(el);
    // 去噪:没有名字的 generic 可点击元素(纯装饰/容器)丢掉
    if (!name && (role === 'generic' || role === 'hidden')) continue;

    const ref = 'e' + ++idx;
    el.setAttribute(refAttr, ref);
    const state = stateOf(el);
    const value = valueOf(el);
    elements.push({ ref, role, name, ...(state ? { state } : {}), ...(value ? { value } : {}) });
  }

  const text = cleanText(document.body?.innerText || '').slice(0, maxText);
  return { url: location.href, title: document.title, elements, text };
}

/**
 * 把观察序列化成"模型友好"的紧凑文本 —— 这是真正进 prompt 的内容,
 * 也是 token 估算的对象。Phase 3 组装 prompt 时复用它。
 */
export function serializeObservation(obs: Pick<PageObservation, 'url' | 'title' | 'elements' | 'text'>): string {
  const lines: string[] = [`URL: ${obs.url}`, `TITLE: ${obs.title}`, '', '可交互元素 (用 ref 指代):'];
  for (const e of obs.elements) {
    let line = `[${e.ref}] ${e.role} "${e.name}"`;
    if (e.value) line += ` 值="${e.value}"`;
    if (e.state) line += ` (${e.state})`;
    lines.push(line);
  }
  if (obs.text) {
    lines.push('', '页面正文(节选,作决策参考;完整抽取请用 extract):', obs.text);
  }
  return lines.join('\n');
}

/** 主入口:对当前 page 产出裁剪后的 PageObservation + 前后 token 对比 */
export async function observe(page: Page): Promise<PageObservation> {
  const raw = await collectWithRetry(page);

  const truncatedByCount = raw.elements.length > MAX_ELEMENTS;
  const elements: ObservedElement[] = raw.elements.slice(0, MAX_ELEMENTS);
  const text = raw.text || undefined;

  // 对比数据 (plan §1 / 面试弹药):裸 HTML token vs 裁剪后观察 token
  const html = await page.content();
  const rawTokenEstimate = estimateTokens(html);
  const serialized = serializeObservation({ url: raw.url, title: raw.title, elements, text });
  const tokenEstimate = estimateTokens(serialized);

  return {
    url: raw.url,
    title: raw.title,
    elements,
    text,
    truncated: truncatedByCount || (raw.text?.length ?? 0) >= MAX_TEXT_LEAD,
    tokenEstimate,
    rawTokenEstimate,
  };
}

/** 导航瞬间偶发 "Execution context was destroyed",重试一次即可 */
async function collectWithRetry(page: Page) {
  try {
    return await page.evaluate(collectInPage, { refAttr: REF_ATTR, maxText: MAX_TEXT_LEAD });
  } catch {
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
    return await page.evaluate(collectInPage, { refAttr: REF_ATTR, maxText: MAX_TEXT_LEAD });
  }
}
