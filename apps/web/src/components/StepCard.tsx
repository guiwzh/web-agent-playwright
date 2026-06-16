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

export function StepCard({ step }: { step: StepView }) {
  const tool = step.action?.tool;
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

      {step.reasoning && (
        <Paragraph
          type="secondary"
          style={{ marginBottom: 8, fontSize: 13 }}
          ellipsis={{ rows: 2, expandable: true, symbol: '展开思考' }}
        >
          <BulbOutlined style={{ marginRight: 6, color: '#faad14' }} />
          {step.reasoning}
        </Paragraph>
      )}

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
}
