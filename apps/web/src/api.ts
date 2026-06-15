export interface HealthResp {
  ok: boolean;
  llmConfigured: boolean;
  model: string;
  sandbox: string;
}

export interface SnapshotResp {
  url: string;
  title: string;
  ariaSnapshot: string;
  tokens: { ariaSnapshot: number; rawHtml: number };
  screenshot: string;
}

export async function getHealth(): Promise<HealthResp> {
  const r = await fetch('/api/health');
  return r.json();
}

export async function pingLlm(): Promise<{ ok: boolean; model: string; reply?: string; error?: string }> {
  const r = await fetch('/api/llm/ping');
  return r.json();
}

export async function snapshot(url: string): Promise<SnapshotResp> {
  const r = await fetch('/api/browser/snapshot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  if (!r.ok) throw new Error((await r.json()).error ?? `HTTP ${r.status}`);
  return r.json();
}
