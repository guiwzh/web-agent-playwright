import { Router } from 'express';
import { llm } from '../llm/client.js';

export const llmRouter = Router();

/** Phase 0:验证模型 key + 端点连通 */
llmRouter.get('/ping', async (_req, res) => {
  const result = await llm.ping();
  res.status(result.ok ? 200 : 502).json(result);
});
