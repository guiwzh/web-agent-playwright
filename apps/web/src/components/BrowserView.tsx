import { Card, Empty, Typography, Tag } from 'antd';
import { DesktopOutlined } from '@ant-design/icons';
import type { StepView } from '../hooks/useAgentStream';

const { Text } = Typography;

/** "AI 此刻看到的页面" —— 取最近一次带截图的观察。截图仅供展示,不进模型 prompt。 */
export function BrowserView({ steps }: { steps: StepView[] }) {
  // 从尾部找,不复制数组(流式 think 下这个组件每秒重渲多次)
  let latest: StepView | undefined;
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i].screenshot) {
      latest = steps[i];
      break;
    }
  }
  const reduction =
    latest?.rawTokenEstimate && latest.tokenEstimate
      ? (latest.rawTokenEstimate / latest.tokenEstimate).toFixed(1)
      : null;

  return (
    <Card
      size="small"
      title={
        <span>
          <DesktopOutlined /> 浏览器画面(AI 所见)
        </span>
      }
      style={{ position: 'sticky', top: 16 }}
    >
      {latest?.screenshot ? (
        <>
          <div style={{ marginBottom: 8 }}>
            <Text type="secondary" style={{ fontSize: 12 }} ellipsis>
              {latest.title} · {latest.url}
            </Text>
          </div>
          <img
            src={latest.screenshot}
            alt="AI 当前看到的页面"
            style={{ width: '100%', border: '1px solid #eee', borderRadius: 8, display: 'block' }}
          />
          <div style={{ marginTop: 8 }}>
            {latest.elementCount !== undefined && <Tag>可交互元素 {latest.elementCount}</Tag>}
            {reduction && <Tag color="blue">a11y 树省 token {reduction}×</Tag>}
          </div>
        </>
      ) : (
        <Empty description="运行任务后这里会实时显示 AI 操作的页面" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      )}
    </Card>
  );
}
