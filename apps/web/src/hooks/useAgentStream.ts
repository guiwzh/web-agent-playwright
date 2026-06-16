import { useCallback, useReducer, useRef } from 'react';
import type { AgentEvent, TaskRecord } from '@web-agent/shared';
import { confirmAction } from '../api';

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
}

type Meta =
  | { type: '_start' }
  | { type: '_reset' }
  | { type: '_clearConfirm' }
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
    case 'observe':
      return {
        ...state,
        status: 'running',
        steps: [
          ...state.steps,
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
    case 'token':
      return {
        ...updateLast(state, (s) => ({ ...s, promptTokens: action.data.promptTokens, cumulativeTokens: action.data.cumulative })),
        totalTokens: action.data.cumulative,
      };
    case 'think':
      return updateLast(state, (s) => ({ ...s, reasoning: (s.reasoning ? s.reasoning + '\n' : '') + action.data.reasoning }));
    case 'action':
      return updateLast(state, (s) => ({ ...s, action: action.data }));
    case 'result':
      return { ...updateLast(state, (s) => ({ ...s, result: action.data })), pendingConfirm: undefined };
    case 'confirm':
      return { ...state, pendingConfirm: action.data };
    case 'done':
      return { ...state, status: 'done', result: action.data.result, verified: action.data.verified, pendingConfirm: undefined };
    case 'error':
      return { ...state, status: 'failed', error: action.data.message, pendingConfirm: undefined };
    default:
      return state;
  }
}

/** 解析一帧 SSE("event: x\ndata: {...}") → AgentEvent */
function parseFrame(frame: string): AgentEvent | null {
  const lines = frame.split('\n');
  const evLine = lines.find((l) => l.startsWith('event:'));
  const dataLine = lines.find((l) => l.startsWith('data:'));
  if (!evLine || !dataLine) return null;
  try {
    return { type: evLine.slice(6).trim(), data: JSON.parse(dataLine.slice(5).trim()) } as AgentEvent;
  } catch {
    return null;
  }
}

export function useAgentStream() {
  const [state, dispatch] = useReducer(reducer, undefined, initial);
  const taskIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const run = useCallback(async (goal: string, startUrl?: string) => {
    dispatch({ type: '_start' });
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const res = await fetch('/api/task', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal, startUrl: startUrl || undefined }),
        signal: ac.signal,
      });
      taskIdRef.current = res.headers.get('X-Task-Id');
      if (!res.body) throw new Error('服务端未返回数据流');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      // 手动读流 + 解析 SSE 帧(不能用 EventSource,因为任务要 POST 传 body)
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          const ev = parseFrame(frame);
          if (ev) dispatch(ev);
        }
      }
    } catch (e) {
      if ((e as { name?: string }).name !== 'AbortError') {
        dispatch({ type: 'error', data: { message: e instanceof Error ? e.message : String(e) } });
      }
    }
  }, []);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const respondConfirm = useCallback(async (approved: boolean) => {
    dispatch({ type: '_clearConfirm' });
    const id = taskIdRef.current;
    if (id) await confirmAction(id, approved);
  }, []);

  const reset = useCallback(() => dispatch({ type: '_reset' }), []);
  const loadRecord = useCallback((record: TaskRecord) => dispatch({ type: '_load', record }), []);

  return { state, run, stop, respondConfirm, reset, loadRecord };
}
