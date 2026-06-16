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

export async function confirmAction(taskId: string, approved: boolean): Promise<void> {
  await fetch(`/api/task/${taskId}/confirm`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approved }),
  });
}
