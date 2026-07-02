import { useCallback, useEffect, useReducer, useRef } from 'react';
import type { AgentEvent, TaskRecord } from '@web-agent/shared';
import { confirmAction, getTask, stopTask } from '../api';

/**
 * useAgentStream —— 任务执行流的前端接收端。
 *
 * 断线韧性(和后端 taskhub 配套):
 * - 任务与连接解耦:息屏/切网/刷新断的只是"这条流",任务在后端照跑;
 * - 每个 SSE 事件带 id,断线后 GET /api/task/:id/stream?after=<lastId> 只补缺的部分;
 * - 刷新页面:running 任务的 id 存在 sessionStorage,挂载时 after=0 全量回放重建时间线;
 * - 重连带指数退避,且监听 visibilitychange/online —— 亮屏/网络恢复的瞬间立刻重试;
 * - "停止"是显式 POST /stop(旧版关流即中止的语义已废弃)。
 */

/** 一步的视图模型(由若干事件聚合而成) */
export interface StepView {
  index: number;
  url?: string;
  title?: string;
  elementCount?: number;
  tokenEstimate?: number;
  rawTokenEstimate?: number;
  promptTokens?: number;
  cumulativeTokens?: number;
  screenshot?: string;
  reasoning?: string;
  action?: { tool: string; params: Record<string, unknown> };
  result?: { ok: boolean; detail: string };
}

export interface StreamState {
  status: 'idle' | 'running' | 'done' | 'failed' | 'aborted';
  plan: string[];
  steps: StepView[];
  result?: string;
  verified?: boolean;
  error?: string;
  pendingConfirm?: { tool: string; params: Record<string, unknown>; reason: string };
  totalTokens: number;
  /** 流断了、正在重连(任务仍在后端跑) */
  reconnecting?: boolean;
}

const RESUME_KEY = 'web-agent:running-task';
const MAX_BACKOFF = 15_000;

type Meta =
  | { type: '_start' }
  | { type: '_reset' }
  | { type: '_clearConfirm' }
  | { type: '_conn'; reconnecting: boolean }
  | { type: '_load'; record: TaskRecord };
type Action = AgentEvent | Meta;

function initial(): StreamState {
  return { status: 'idle', plan: [], steps: [], totalTokens: 0 };
}

function updateLast(state: StreamState, fn: (s: StepView) => StepView): StreamState {
  if (!state.steps.length) return state;
  const steps = state.steps.slice();
  steps[steps.length - 1] = fn(steps[steps.length - 1]);
  return { ...state, steps };
}

function reducer(state: StreamState, action: Action): StreamState {
  switch (action.type) {
    case '_reset':
      return initial();
    case '_start':
      return { ...initial(), status: 'running' };
    case '_clearConfirm':
      return { ...state, pendingConfirm: undefined };
    case '_conn':
      return { ...state, reconnecting: action.reconnecting };
    case '_load': {
      const r = action.record;
      return {
        status: r.status,
        plan: r.plan,
        steps: r.steps.map((s) => ({
          index: s.step,
          reasoning: s.reasoning,
          action: { tool: s.tool, params: s.params },
          result: s.result,
          promptTokens: s.promptTokens,
          tokenEstimate: s.observeTokens,
        })),
        result: r.result,
        verified: r.verified,
        totalTokens: r.totalTokens,
      };
    }
    case 'plan':
      return { ...state, status: 'running', plan: action.data.steps };
    case 'observe': {
      // 截图内存治理:BrowserView 只展示最新一张,旧步骤的 base64 大图就地丢弃
      const prev = action.data.screenshot
        ? state.steps.map((s) => (s.screenshot ? { ...s, screenshot: undefined } : s))
        : state.steps.slice();
      return {
        ...state,
        status: 'running',
        steps: [
          ...prev,
          {
            index: state.steps.length + 1,
            url: action.data.url,
            title: action.data.title,
            elementCount: action.data.elementCount,
            tokenEstimate: action.data.tokenEstimate,
            rawTokenEstimate: action.data.rawTokenEstimate,
            screenshot: action.data.screenshot,
          },
        ],
      };
    }
    case 'token':
      return {
        ...updateLast(state, (s) => ({ ...s, promptTokens: action.data.promptTokens, cumulativeTokens: action.data.cumulative })),
        totalTokens: action.data.cumulative,
      };
    case 'think':
      // 增量语义:delta 逐段追加到当前步骤(打字机效果的来源)
      return updateLast(state, (s) => ({ ...s, reasoning: (s.reasoning ?? '') + action.data.reasoning }));
    case 'action':
      return updateLast(state, (s) => ({ ...s, action: action.data }));
    case 'result':
      return { ...updateLast(state, (s) => ({ ...s, result: action.data })), pendingConfirm: undefined };
    case 'confirm':
      return { ...state, pendingConfirm: action.data };
    case 'done':
      return { ...state, status: 'done', result: action.data.result, verified: action.data.verified, pendingConfirm: undefined, reconnecting: false };
    case 'aborted':
      return { ...state, status: 'aborted', pendingConfirm: undefined, reconnecting: false };
    case 'error':
      return { ...state, status: 'failed', error: action.data.message, pendingConfirm: undefined, reconnecting: false };
    default:
      return state;
  }
}

/** 解析一帧 SSE("id: n\nevent: x\ndata: {...}")→ 事件 + 事件 id;注释帧(心跳)返回 null */
function parseFrame(frame: string): { id?: number; ev: AgentEvent } | null {
  const lines = frame.split('\n');
  const idLine = lines.find((l) => l.startsWith('id:'));
  const evLine = lines.find((l) => l.startsWith('event:'));
  const dataLine = lines.find((l) => l.startsWith('data:'));
  if (!evLine || !dataLine) return null;
  try {
    return {
      id: idLine ? Number(idLine.slice(3).trim()) : undefined,
      ev: { type: evLine.slice(6).trim(), data: JSON.parse(dataLine.slice(5).trim()) } as AgentEvent,
    };
  } catch {
    return null;
  }
}

export function useAgentStream() {
  const [state, dispatch] = useReducer(reducer, undefined, initial);
  const taskIdRef = useRef<string | null>(null);
  /** 最后收到的事件 id —— 重连时 ?after=<id> 只补缺的 */
  const lastIdRef = useRef(0);
  /** 收到 done/aborted/error 终局事件后置真,重连循环据此退出 */
  const finishedRef = useRef(true);
  /** 重连退避 sleep 的提前唤醒器(亮屏/网络恢复时调用) */
  const wakeRef = useRef<(() => void) | null>(null);
  const reconnectingRef = useRef(false);

  const handleEvent = useCallback((id: number | undefined, ev: AgentEvent) => {
    if (id !== undefined) lastIdRef.current = id;
    dispatch(ev);
    if (ev.type === 'done' || ev.type === 'aborted' || ev.type === 'error') {
      finishedRef.current = true;
      sessionStorage.removeItem(RESUME_KEY);
    }
  }, []);

  /** 消费一条 SSE 流直到它结束(正常关闭或断线都以"流结束"呈现) */
  const readStream = useCallback(
    async (body: ReadableStream<Uint8Array>) => {
      const reader = body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const parsed = parseFrame(frame);
          if (parsed) handleEvent(parsed.id, parsed.ev);
        }
      }
    },
    [handleEvent],
  );

  /** 会话在服务端已不存在(过期/重启):退回持久化的最终记录 */
  const fallbackToRecord = useCallback(async () => {
    finishedRef.current = true;
    sessionStorage.removeItem(RESUME_KEY);
    try {
      const record = await getTask(taskIdRef.current!);
      dispatch({ type: '_load', record });
    } catch {
      dispatch({ type: 'error', data: { message: '任务会话已丢失(服务端可能重启),且未找到历史记录' } });
    }
  }, []);

  /** 重连循环:指数退避,直到拿到终局事件;404 → 退回历史记录 */
  const reconnectLoop = useCallback(async () => {
    if (reconnectingRef.current || !taskIdRef.current) return;
    reconnectingRef.current = true;
    let attempt = 0;
    try {
      while (!finishedRef.current) {
        dispatch({ type: '_conn', reconnecting: true });
        try {
          const res = await fetch(`/api/task/${taskIdRef.current}/stream?after=${lastIdRef.current}`);
          if (res.status === 404) {
            await fallbackToRecord();
            break;
          }
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
          attempt = 0;
          dispatch({ type: '_conn', reconnecting: false });
          await readStream(res.body);
        } catch {
          /* 连接失败/中断 → 退避后重试 */
        }
        if (finishedRef.current) break;
        attempt++;
        const delay = Math.min(1000 * 2 ** attempt, MAX_BACKOFF);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            wakeRef.current = null;
            resolve();
          }, delay);
          wakeRef.current = () => {
            clearTimeout(timer);
            wakeRef.current = null;
            resolve();
          };
        });
      }
    } finally {
      reconnectingRef.current = false;
      dispatch({ type: '_conn', reconnecting: false });
    }
  }, [fallbackToRecord, readStream]);

  const run = useCallback(
    async (goal: string, startUrl?: string) => {
      dispatch({ type: '_start' });
      taskIdRef.current = null;
      lastIdRef.current = 0;
      finishedRef.current = false;
      try {
        const res = await fetch('/api/task', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ goal, startUrl: startUrl || undefined }),
        });
        taskIdRef.current = res.headers.get('X-Task-Id');
        if (taskIdRef.current) sessionStorage.setItem(RESUME_KEY, taskIdRef.current);
        if (!res.ok || !res.body) throw new Error(`服务端错误(HTTP ${res.status})`);
        // 手动读流 + 解析 SSE 帧(不能用 EventSource,因为任务要 POST 传 body)
        await readStream(res.body);
      } catch (e) {
        // 任务都没建立(连 X-Task-Id 都没拿到)才算真失败;否则交给重连循环续命
        if (!taskIdRef.current) {
          finishedRef.current = true;
          dispatch({ type: 'error', data: { message: e instanceof Error ? e.message : String(e) } });
          return;
        }
      }
      if (!finishedRef.current) await reconnectLoop();
    },
    [readStream, reconnectLoop],
  );

  /** 显式停止(任务与连接解耦后,断流不再中止任务);终局由 aborted 事件回流确认 */
  const stop = useCallback(async () => {
    const id = taskIdRef.current;
    if (!id) return;
    const ok = await stopTask(id);
    if (!ok && !finishedRef.current) {
      await fallbackToRecord(); // 会话已不在了,兜底读历史记录
      return;
    }
    wakeRef.current?.(); // 若正在退避等待,立刻去重连取 aborted 结局
  }, [fallbackToRecord]);

  const respondConfirm = useCallback(async (approved: boolean) => {
    dispatch({ type: '_clearConfirm' });
    const id = taskIdRef.current;
    if (id) await confirmAction(id, approved);
  }, []);

  const reset = useCallback(() => dispatch({ type: '_reset' }), []);
  const loadRecord = useCallback((record: TaskRecord) => dispatch({ type: '_load', record }), []);

  // 挂载时:sessionStorage 里有跑着的任务 → after=0 全量回放重建(刷新页面不丢现场)
  useEffect(() => {
    const saved = sessionStorage.getItem(RESUME_KEY);
    if (saved) {
      taskIdRef.current = saved;
      lastIdRef.current = 0;
      finishedRef.current = false;
      dispatch({ type: '_start' });
      void reconnectLoop();
    }
  }, [reconnectLoop]);

  // 亮屏/切回前台/网络恢复的瞬间,提前结束退避立刻重连
  useEffect(() => {
    const wake = () => {
      if (document.visibilityState === 'visible') wakeRef.current?.();
    };
    const wakeNow = () => wakeRef.current?.();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wakeNow);
    window.addEventListener('focus', wakeNow);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wakeNow);
      window.removeEventListener('focus', wakeNow);
    };
  }, []);

  return { state, run, stop, respondConfirm, reset, loadRecord };
}
