import { useEffect, useState } from 'react';
import {
  Layout, Typography, Input, Button, Card, Space, Tag, Row, Col, Alert, Modal, Empty, Statistic, Divider,
} from 'antd';
import {
  ThunderboltOutlined, HistoryOutlined, PlayCircleOutlined, StopOutlined, SafetyCertificateOutlined,
} from '@ant-design/icons';
import { getHealth, type HealthResp } from './api';
import { useAgentStream } from './hooks/useAgentStream';
import { StepCard } from './components/StepCard';
import { BrowserView } from './components/BrowserView';
import { HistoryDrawer } from './components/HistoryDrawer';

const { Header, Content } = Layout;
const { Title, Text, Paragraph } = Typography;

const SANDBOX = 'http://localhost:8787/sandbox/search.html';
const EXAMPLES = [
  { label: '搜索 + 抽取', goal: '搜索 react,打开第一条结果,告诉我它的作者', url: SANDBOX },
  { label: '抽取前 3 条', goal: '搜索 ai,提取结果列表前 3 条的标题', url: SANDBOX },
  { label: '填表(触发确认)', goal: '把姓名填为张三、邮箱填 a@b.com、留言填你好,然后提交', url: 'http://localhost:8787/sandbox/form.html' },
];

const STATUS_TAG: Record<string, { color: string; text: string }> = {
  idle: { color: 'default', text: '空闲' },
  running: { color: 'processing', text: '运行中' },
  done: { color: 'success', text: '完成' },
  failed: { color: 'error', text: '失败' },
  aborted: { color: 'warning', text: '已中止' },
};

export default function App() {
  const [health, setHealth] = useState<HealthResp | null>(null);
  const [goal, setGoal] = useState(EXAMPLES[0].goal);
  const [startUrl, setStartUrl] = useState(SANDBOX);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { state, run, stop, respondConfirm, loadRecord } = useAgentStream();

  useEffect(() => {
    getHealth().then(setHealth).catch(() => setHealth(null));
  }, []);

  const running = state.status === 'running';
  const statusTag = STATUS_TAG[state.status];

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Header style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <ThunderboltOutlined style={{ color: '#fff', fontSize: 22 }} />
        <Title level={4} style={{ color: '#fff', margin: 0 }}>
          Web Agent · 网页操作智能体
        </Title>
        <span style={{ flex: 1 }} />
        {health && <Tag color={health.llmConfigured ? 'green' : 'red'}>{health.model}</Tag>}
        <Button icon={<HistoryOutlined />} onClick={() => setHistoryOpen(true)}>
          历史
        </Button>
      </Header>

      <Content style={{ padding: 20, maxWidth: 1200, margin: '0 auto', width: '100%' }}>
        <Row gutter={16}>
          {/* 左:任务输入 + 计划 + 执行时间线 */}
          <Col xs={24} md={14}>
            <Card size="small" style={{ marginBottom: 16 }}>
              <Input.TextArea
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="用一句话描述网页任务,例如:搜索 react,打开第一条结果,提取作者"
                autoSize={{ minRows: 2, maxRows: 4 }}
                style={{ marginBottom: 8 }}
              />
              <Input
                value={startUrl}
                onChange={(e) => setStartUrl(e.target.value)}
                addonBefore="起始页"
                style={{ marginBottom: 8 }}
              />
              <Space wrap style={{ marginBottom: 8 }}>
                {EXAMPLES.map((ex) => (
                  <Tag
                    key={ex.label}
                    style={{ cursor: 'pointer' }}
                    onClick={() => {
                      setGoal(ex.goal);
                      setStartUrl(ex.url);
                    }}
                  >
                    {ex.label}
                  </Tag>
                ))}
              </Space>
              <Space>
                {running ? (
                  <Button danger icon={<StopOutlined />} onClick={stop}>
                    停止
                  </Button>
                ) : (
                  <Button
                    type="primary"
                    icon={<PlayCircleOutlined />}
                    disabled={!goal.trim() || !health?.llmConfigured}
                    onClick={() => run(goal, startUrl)}
                  >
                    运行任务
                  </Button>
                )}
                <Tag color={statusTag.color}>{statusTag.text}</Tag>
                {state.reconnecting && <Tag color="orange">连接断开,重连中…(任务仍在后台执行)</Tag>}
                {state.totalTokens > 0 && <Text type="secondary">累计 {state.totalTokens} token</Text>}
              </Space>
              {health && !health.llmConfigured && (
                <Alert style={{ marginTop: 8 }} type="warning" showIcon message="未配置模型 API key,无法运行" />
              )}
            </Card>

            {state.plan.length > 0 && (
              <Card size="small" title="高层计划 (Planner)" style={{ marginBottom: 16 }}>
                <ol style={{ margin: 0, paddingLeft: 20 }}>
                  {state.plan.map((s, i) => (
                    <li key={i}>
                      <Text>{s}</Text>
                    </li>
                  ))}
                </ol>
              </Card>
            )}

            {state.result && (
              <Alert
                style={{ marginBottom: 16 }}
                type={state.status === 'done' ? 'success' : 'info'}
                message={
                  <Space>
                    最终结果
                    {state.verified ? (
                      <Tag color="green" icon={<SafetyCertificateOutlined />}>done 已校验</Tag>
                    ) : (
                      <Tag color="orange">未通过校验(兜底接受)</Tag>
                    )}
                  </Space>
                }
                description={<Paragraph style={{ marginBottom: 0, whiteSpace: 'pre-wrap' }}>{state.result}</Paragraph>}
              />
            )}
            {state.error && <Alert style={{ marginBottom: 16 }} type="error" showIcon message={state.error} />}

            <div>
              {state.steps.length === 0 ? (
                <Empty description="输入任务并点击「运行」,执行过程会在这里实时出现" />
              ) : (
                state.steps.map((s, i) => (
                  <StepCard key={s.index} step={s} live={running && i === state.steps.length - 1} />
                ))
              )}
            </div>
          </Col>

          {/* 右:浏览器画面 + 统计 */}
          <Col xs={24} md={10}>
            <BrowserView steps={state.steps} />
            {(state.status === 'done' || state.status === 'failed') && (
              <Card size="small" style={{ marginTop: 16 }}>
                <Row gutter={16}>
                  <Col span={8}>
                    <Statistic title="步数" value={state.steps.length} />
                  </Col>
                  <Col span={8}>
                    <Statistic title="累计 token" value={state.totalTokens} />
                  </Col>
                  <Col span={8}>
                    <Statistic title="状态" value={statusTag.text} valueStyle={{ fontSize: 18 }} />
                  </Col>
                </Row>
                <Divider style={{ margin: '12px 0' }} />
                <Text type="secondary" style={{ fontSize: 12 }}>
                  token 不随步数线性增长 —— 历史被压缩成摘要,只保留最近一次完整观察。
                </Text>
              </Card>
            )}
          </Col>
        </Row>
      </Content>

      {/* human-in-the-loop:危险动作确认 */}
      <Modal
        open={!!state.pendingConfirm}
        title="需要你确认(human-in-the-loop)"
        okText="批准执行"
        cancelText="拒绝"
        onOk={() => respondConfirm(true)}
        onCancel={() => respondConfirm(false)}
        closable={false}
        maskClosable={false}
      >
        {state.pendingConfirm && (
          <>
            <Paragraph>Agent 想执行一个敏感动作,需你确认:</Paragraph>
            <Alert type="warning" showIcon message={state.pendingConfirm.reason} style={{ marginBottom: 8 }} />
            <Text code>
              {state.pendingConfirm.tool}(
              {Object.entries(state.pendingConfirm.params).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')})
            </Text>
          </>
        )}
      </Modal>

      <HistoryDrawer open={historyOpen} onClose={() => setHistoryOpen(false)} onPick={loadRecord} />
    </Layout>
  );
}
