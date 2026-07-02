import type { TaskRecord } from '@web-agent/shared';

export interface HealthResp {
  ok: boolean;
  llmConfigured: boolean;
  model: string;
  sandbox: string;
}

export interface TaskSummary {
  id: string;
  goal: string;
  status: TaskRecord['status'];
  result?: string;
  verified?: boolean;
  steps: number;
  totalTokens: number;
  createdAt: number;
  durationMs?: number;
}

export async function getHealth(): Promise<HealthResp> {
  const r = await fetch('/api/health');
  return r.json();
}

export async function getTasks(): Promise<TaskSummary[]> {
  const r = await fetch('/api/tasks');
  return r.json();
}

export async function getTask(id: string): Promise<TaskRecord> {
  const r = await fetch(`/api/tasks/${id}`);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** 显式停止任务(任务与连接已解耦,关页面/断网不再中止任务,停止必须走这里) */
export async function stopTask(taskId: string): Promise<boolean> {
  const r = await fetch(`/api/task/${taskId}/stop`, { method: 'POST' });
  return r.ok;
}

export async function confirmAction(taskId: string, approved: boolean): Promise<void> {
  await fetch(`/api/task/${taskId}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approved }),
  });
}
