import { memo, useEffect, useRef } from 'react';
import { Card, Tag, Typography, Space } from 'antd';
import { CheckCircleFilled, CloseCircleFilled, BulbOutlined } from '@ant-design/icons';
import type { StepView } from '../hooks/useAgentStream';

const { Paragraph, Text } = Typography;

const TOOL_COLOR: Record<string, string> = {
  navigate: 'geekblue',
  click: 'purple',
  type: 'cyan',
  scroll: 'default',
  extract: 'gold',
  done: 'green',
};

/**
 * 一步的卡片。memo 是流式渲染下的关键:think delta 每秒可到几十次 dispatch,
 * reducer 只替换最后一步的对象、其余步骤引用不变 —— memo 让历史卡片全部跳过重渲染,
 * 每次真正重渲的只有正在打字的那一张。
 */
export const StepCard = memo(function StepCard({ step, live = false }: { step: StepView; live?: boolean }) {
  const tool = step.action?.tool;
  // 动作还没定 = 思维链还在流式生成 → 打字机视图(自动滚到最新);定格后换成可折叠段落
  const streaming = live && !step.action;
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (streaming && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [streaming, step.reasoning]);

  return (
    <Card size="small" style={{ marginBottom: 10 }} styles={{ body: { padding: 12 } }}>
      <Space align="center" style={{ marginBottom: 6 }} wrap>
        <Text strong>步骤 {step.index}</Text>
        {tool && <Tag color={TOOL_COLOR[tool] ?? 'blue'}>{tool}</Tag>}
        {step.title && <Text type="secondary" style={{ fontSize: 12 }}>{step.title}</Text>}
        {step.result &&
          (step.result.ok ? (
            <CheckCircleFilled style={{ color: '#52c41a' }} />
          ) : (
            <CloseCircleFilled style={{ color: '#ff4d4f' }} />
          ))}
      </Space>

      {step.reasoning &&
        (streaming ? (
          <div
            ref={boxRef}
            style={{
              maxHeight: 132,
              overflowY: 'auto',
              marginBottom: 8,
              fontSize: 13,
              color: 'rgba(0,0,0,0.45)',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            <BulbOutlined style={{ marginRight: 6, color: '#faad14' }} />
            {step.reasoning}
            <span style={{ color: '#faad14' }}>▍</span>
          </div>
        ) : (
          <Paragraph
            type="secondary"
            style={{ marginBottom: 8, fontSize: 13 }}
            ellipsis={{ rows: 2, expandable: true, symbol: '展开思考' }}
          >
            <BulbOutlined style={{ marginRight: 6, color: '#faad14' }} />
            {step.reasoning}
          </Paragraph>
        ))}

      {step.action && (
        <div style={{ fontSize: 13, marginBottom: 4 }}>
          <Text type="secondary">动作:</Text>{' '}
          <Text code>
            {step.action.tool}({Object.entries(step.action.params).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')})
          </Text>
        </div>
      )}

      {step.result && (
        <div style={{ fontSize: 13 }}>
          <Text type="secondary">结果:</Text>{' '}
          <Text type={step.result.ok ? undefined : 'danger'}>{step.result.detail}</Text>
        </div>
      )}

      {(step.elementCount !== undefined || step.promptTokens !== undefined) && (
        <Space size={12} style={{ marginTop: 6, fontSize: 11, color: '#999' }} wrap>
          {step.elementCount !== undefined && <span>元素 {step.elementCount}</span>}
          {step.tokenEstimate !== undefined && <span>观察 {step.tokenEstimate} tok</span>}
          {step.promptTokens !== undefined && <span>prompt {step.promptTokens} tok</span>}
        </Space>
      )}
    </Card>
  );
});
