import { Router } from 'express';
import { listTasks, getTask } from '../store/db.js';

export const historyRouter = Router();

/** GET /api/tasks —— 历史任务列表(摘要) */
historyRouter.get('/', async (_req, res) => {
  const tasks = await listTasks();
  res.json(
    tasks.map((t) => ({
      id: t.id,
      goal: t.goal,
      status: t.status,
      result: t.result,
      verified: t.verified,
      steps: t.steps.length,
      totalTokens: t.totalTokens,
      createdAt: t.createdAt,
      durationMs: t.finishedAt ? t.finishedAt - t.createdAt : undefined,
    })),
  );
});

/** GET /api/tasks/:id —— 单个任务完整 trace */
historyRouter.get('/:id', async (req, res) => {
  const t = await getTask(req.params.id);
  if (!t) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  res.json(t);
});
