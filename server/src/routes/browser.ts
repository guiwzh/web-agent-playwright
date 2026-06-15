import { Router } from 'express';
import { browserManager, settle } from '../browser/manager.js';
import { estimateTokens } from '@web-agent/shared';
import { observe, serializeObservation, REF_ATTR } from '../agent/observer.js';

export const browserRouter = Router();

/**
 * Phase 0 冒烟接口:传 URL → 打开页面 → 返回
 *   - ariaSnapshot:可访问性树 (YAML 文本,给模型决策用 —— Phase 1 会升级成带 ref 的结构化 Observer)
 *   - screenshot:截图 (base64,仅给前端展示用,绝不进模型 prompt,plan §〇.8)
 * 证明 "DOM/可访问性树驱动 + 截图仅供展示" 这条主张能落地。
 */
browserRouter.post('/snapshot', async (req, res) => {
  const url = String(req.body?.url ?? '').trim();
  if (!url) {
    res.status(400).json({ error: '缺少 url' });
    return;
  }

  const { context, page } = await browserManager.newSession();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await settle(page);

    // 现代 API:locator.ariaSnapshot() 输出可访问性树的 YAML 表示
    // (老的 page.accessibility.snapshot() 已不推荐,plan §2.1 注)
    const ariaSnapshot = await page.locator('body').ariaSnapshot();
    const screenshot = (await page.screenshot({ type: 'jpeg', quality: 50 })).toString('base64');
    const html = await page.content();

    res.json({
      url: page.url(),
      title: await page.title(),
      ariaSnapshot,
      // 对比数据:可访问性树 vs 裸 HTML 的 token 量 (Phase 1 会做精细裁剪)
      tokens: {
        ariaSnapshot: estimateTokens(ariaSnapshot),
        rawHtml: estimateTokens(html),
      },
      screenshot: `data:image/jpeg;base64,${screenshot}`,
    });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    await browserManager.closeSession(context);
  }
});

/**
 * Phase 1 接口:传 URL → 跑结构化 Observer → 返回
 *   - observation:裁剪后的 PageObservation(元素清单 + ref + role/name/state/value + token 估算)
 *   - serialized:真正进 prompt 的紧凑文本(让你直观看到模型会读到什么)
 *   - refCheck:抽查若干 ref 能否用 Playwright 定位回唯一真实元素(验收点③)
 *   - screenshot:仅供前端展示
 */
browserRouter.post('/observe', async (req, res) => {
  const url = String(req.body?.url ?? '').trim();
  if (!url) {
    res.status(400).json({ error: '缺少 url' });
    return;
  }

  const { context, page } = await browserManager.newSession();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await settle(page);

    const observation = await observe(page);

    // 验收点③:ref → 真实元素映射。抽查前几个 ref,确认各自唯一定位到一个元素
    const sample = observation.elements.slice(0, 5);
    const refCheck = await Promise.all(
      sample.map(async (el) => {
        const loc = page.locator(`[${REF_ATTR}="${el.ref}"]`);
        const count = await loc.count();
        const tag = count > 0 ? await loc.first().evaluate((n) => n.tagName.toLowerCase()).catch(() => null) : null;
        return { ref: el.ref, expectedName: el.name, count, tag, unique: count === 1 };
      }),
    );

    const screenshot = (await page.screenshot({ type: 'jpeg', quality: 50 })).toString('base64');

    res.json({
      observation,
      serialized: serializeObservation(observation),
      refCheck,
      reduction: observation.tokenEstimate > 0
        ? +(observation.rawTokenEstimate / observation.tokenEstimate).toFixed(1)
        : null,
      screenshot: `data:image/jpeg;base64,${screenshot}`,
    });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  } finally {
    await browserManager.closeSession(context);
  }
});
