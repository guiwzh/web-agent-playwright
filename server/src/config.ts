import { fileURLToPath } from 'node:url';
import path from 'node:path';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
/** repo 根目录 (server/src → server → root) */
export const REPO_ROOT = path.resolve(here, '../..');

// .env 在 repo 根,而 pnpm 以 package 目录为 cwd,所以显式指向根
dotenv.config({ path: path.join(REPO_ROOT, '.env') });

function bool(v: string | undefined, def: boolean): boolean {
  if (v === undefined) return def;
  return v === 'true' || v === '1';
}

export const config = {
  port: Number(process.env.PORT ?? 8787),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',

  llm: {
    baseUrl: process.env.LLM_BASE_URL ?? 'https://api.deepseek.com',
    apiKey: process.env.LLM_API_KEY ?? '',
    model: process.env.LLM_MODEL ?? 'deepseek-v4-pro',
  },

  agent: {
    maxSteps: Number(process.env.MAX_STEPS ?? 15),
    enableHitl: bool(process.env.ENABLE_HITL, true),
  },

  browser: {
    headless: bool(process.env.HEADLESS, true),
  },

  repoRoot: REPO_ROOT,
  sandboxDir: path.join(REPO_ROOT, 'sandbox'),
  dataDir: path.join(REPO_ROOT, 'data'),
};

export function llmConfigured(): boolean {
  return Boolean(config.llm.apiKey) && config.llm.apiKey !== 'sk-replace-me';
}
