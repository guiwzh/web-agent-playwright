import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { config } from '../config.js';

/**
 * 单 Node 进程 + 长驻 Playwright (plan §6.2 工程声明:单并发,demo 单用户够用)。
 * 一个 Browser 复用,每个任务开一个独立 context (互不污染 cookie / storage)。
 */
class BrowserManager {
  private browser: Browser | null = null;

  private async ensure(): Promise<Browser> {
    if (this.browser && this.browser.isConnected()) return this.browser;
    this.browser = await chromium.launch({ headless: config.browser.headless });
    return this.browser;
  }

  /** 为一个任务创建独立 context + page */
  async newSession(): Promise<{ context: BrowserContext; page: Page }> {
    const browser = await this.ensure();
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      // 真实站点会查 UA;sandbox 不在意。给一个普通桌面 UA。
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    });
    // tsx/esbuild 的 keepNames 会给命名函数注入 __name(...) 辅助;Playwright 把
    // page.evaluate 的函数序列化进页面执行时,该辅助在页面里不存在 → "__name is not defined"。
    // 注入一个透传 shim 兜底(用纯字符串,不经 esbuild 转译,避免鸡生蛋问题),
    // 让所有 page.evaluate(命名函数) 都能跑(observer 及后续 executor 都依赖)。
    await context.addInitScript('window.__name = window.__name || function (f) { return f; };');

    const page = await context.newPage();
    return { context, page };
  }

  async closeSession(context: BrowserContext): Promise<void> {
    await context.close().catch(() => {});
  }

  async shutdown(): Promise<void> {
    await this.browser?.close().catch(() => {});
    this.browser = null;
  }
}

export const browserManager = new BrowserManager();

/**
 * 每个动作后等页面 settle —— 不给模型 wait 工具 (plan §4.2)。
 * Playwright 自带 auto-wait,这里再补一层 networkidle/DOM 稳定的软等待。
 */
export async function settle(page: Page): Promise<void> {
  try {
    await page.waitForLoadState('domcontentloaded', { timeout: 5000 });
  } catch {
    /* 忽略:有些 SPA 不会再触发 load */
  }
  try {
    await page.waitForLoadState('networkidle', { timeout: 3000 });
  } catch {
    /* networkidle 经常超时 (长轮询等),不当错误 */
  }
}
