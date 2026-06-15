import path from 'node:path';
import fs from 'node:fs';
import { JSONFilePreset } from 'lowdb/node';
import type { TaskRecord } from '@web-agent/shared';
import { config } from '../config.js';

/**
 * 轻量持久化:lowdb (JSON 文件当库)。只存任务历史 + trace,数据量小,
 * 不必上 MySQL/SQLite 这类需起服务或编译原生模块的库 (plan §2.1)。
 */
interface DbShape {
  tasks: TaskRecord[];
}

fs.mkdirSync(config.dataDir, { recursive: true });
const dbFile = path.join(config.dataDir, 'tasks.json');

const dbPromise = JSONFilePreset<DbShape>(dbFile, { tasks: [] });

export async function saveTask(record: TaskRecord): Promise<void> {
  const db = await dbPromise;
  const idx = db.data.tasks.findIndex((t) => t.id === record.id);
  if (idx >= 0) db.data.tasks[idx] = record;
  else db.data.tasks.unshift(record);
  // 只保留最近 100 条,避免 JSON 无限膨胀
  db.data.tasks = db.data.tasks.slice(0, 100);
  await db.write();
}

export async function listTasks(): Promise<TaskRecord[]> {
  const db = await dbPromise;
  return db.data.tasks;
}

export async function getTask(id: string): Promise<TaskRecord | undefined> {
  const db = await dbPromise;
  return db.data.tasks.find((t) => t.id === id);
}
