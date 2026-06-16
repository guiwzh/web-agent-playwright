import type OpenAI from 'openai';

/**
 * 浏览器工具集 (plan §4.2)。给模型的 Function Calling schema。
 *
 * 设计要点:
 * - 描述要简洁 —— 每次调用都把全部工具定义塞进 context,耗 token。
 * - 不设 `wait` 工具:模型不擅长决定"等多久",改由 executor 每个动作后自动等页面 settle。
 * - 元素用 ref 指代(来自 Observer),executor 再把 ref→真实元素;不暴露 CSS 选择器给模型。
 * - `extract` 性质特殊:不是 DOM 取值,而是一次"抽取式 LLM 调用"(executor 内部再调模型)。
 */
export const TOOLS: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'navigate',
      description: '在浏览器里打开一个网址',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: '完整 URL,含 http(s)://' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click',
      description: '点击页面上的某个元素(按钮/链接等)',
      parameters: {
        type: 'object',
        properties: { ref: { type: 'string', description: '元素的 ref,如 e3,来自当前页面观察' } },
        required: ['ref'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'type',
      description: '在输入框/搜索框里输入文本(会先清空原值)',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'string', description: '输入框的 ref' },
          text: { type: 'string', description: '要输入的文本' },
          submit: { type: 'boolean', description: '输入后是否按回车提交,默认 false' },
        },
        required: ['ref', 'text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'scroll',
      description: '上下滚动当前页面以露出更多内容',
      parameters: {
        type: 'object',
        properties: { direction: { type: 'string', enum: ['up', 'down'], description: '滚动方向' } },
        required: ['direction'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'extract',
      description: '从当前页面按自然语言描述抽取信息(用于"提取/读取/总结当前页内容")',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: '要抽取什么,如"前三条结果的标题"' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'done',
      description: '任务已完成,返回给用户的最终结果',
      parameters: {
        type: 'object',
        properties: { result: { type: 'string', description: '面向用户的最终答案/结果' } },
        required: ['result'],
      },
    },
  },
];

/** 工具名集合,用于校验模型是否调了未知工具 */
export const TOOL_NAMES = new Set(TOOLS.map((t) => t.function.name));
