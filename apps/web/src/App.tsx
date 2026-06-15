import { useEffect, useState } from 'react';
import {
  Layout,
  Typography,
  Input,
  Button,
  Card,
  Space,
  Tag,
  Statistic,
  Row,
  Col,
  Alert,
  message,
} from 'antd';
import { ApiOutlined, CameraOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { getHealth, pingLlm, snapshot, type HealthResp, type SnapshotResp } from './api';

const { Header, Content } = Layout;
const { Title, Paragraph, Text } = Typography;

export default function App() {
  const [health, setHealth] = useState<HealthResp | null>(null);
  const [url, setUrl] = useState('http://localhost:8787/sandbox/search.html');
  const [snap, setSnap] = useState<SnapshotResp | null>(null);
  const [loading, setLoading] = useState(false);
  const [pinging, setPinging] = useState(false);

  useEffect(() => {
    getHealth().then(setHealth).catch(() => setHealth(null));
  }, []);

  async function onSnapshot() {
    setLoading(true);
    try {
      setSnap(await snapshot(url));
    } catch (e) {
      message.error(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  async function onPing() {
    setPinging(true);
    try {
      const r = await pingLlm();
      if (r.ok) message.success(`模型连通:${r.model} → "${r.reply}"`);
      else message.error(`模型不通:${r.error}`);
    } finally {
      setPinging(false);
    }
  }

  const ratio =
    snap && snap.tokens.ariaSnapshot > 0
      ? (snap.tokens.rawHtml / snap.tokens.ariaSnapshot).toFixed(1)
      : '–';

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Header style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <ThunderboltOutlined style={{ color: '#fff', fontSize: 22 }} />
        <Title level={4} style={{ color: '#fff', margin: 0 }}>
          Web Agent · 网页操作智能体
        </Title>
        <span style={{ flex: 1 }} />
        {health && (
          <Space>
            <Tag color="blue">model: {health.model}</Tag>
            <Tag color={health.llmConfigured ? 'green' : 'red'}>
              {health.llmConfigured ? 'API key 已配置' : 'API key 未配置'}
            </Tag>
          </Space>
        )}
      </Header>

      <Content style={{ padding: 24, maxWidth: 1100, margin: '0 auto', width: '100%' }}>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="Phase 0 · 脚手架 + 浏览器跑通"
          description="后端用 Playwright 打开页面 → 返回可访问性树(给模型) + 截图(仅展示);并验证模型连通。后续 Phase 会在此基础上接入 Observer / 工具集 / Agent 循环 / 实时可视化。"
        />

        <Row gutter={16}>
          <Col xs={24} md={14}>
            <Card
              title={
                <Space>
                  <CameraOutlined /> 浏览器快照冒烟测试
                </Space>
              }
            >
              <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
                <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="要打开的 URL" />
                <Button type="primary" loading={loading} onClick={onSnapshot}>
                  抓取快照
                </Button>
              </Space.Compact>

              {snap ? (
                <>
                  <Paragraph type="secondary" style={{ marginBottom: 8 }}>
                    {snap.title} · <Text code>{snap.url}</Text>
                  </Paragraph>
                  <img
                    src={snap.screenshot}
                    alt="页面截图(仅供展示,不进模型)"
                    style={{ width: '100%', border: '1px solid #eee', borderRadius: 8 }}
                  />
                </>
              ) : (
                <Text type="secondary">点「抓取快照」试试默认的 sandbox 搜索页。</Text>
              )}
            </Card>
          </Col>

          <Col xs={24} md={10}>
            <Card title="模型连通性" style={{ marginBottom: 16 }}>
              <Button icon={<ApiOutlined />} loading={pinging} onClick={onPing} block>
                Ping 模型(验证 key / 端点)
              </Button>
              {health && !health.llmConfigured && (
                <Paragraph type="warning" style={{ marginTop: 12, marginBottom: 0 }}>
                  尚未配置 key:复制 <Text code>.env.example</Text> 为 <Text code>.env</Text> 并填入{' '}
                  <Text code>LLM_API_KEY</Text>。
                </Paragraph>
              )}
            </Card>

            <Card title="token 对比(可访问性树 vs 裸 HTML)">
              <Row gutter={16}>
                <Col span={8}>
                  <Statistic title="a11y 树" value={snap?.tokens.ariaSnapshot ?? '–'} />
                </Col>
                <Col span={8}>
                  <Statistic title="裸 HTML" value={snap?.tokens.rawHtml ?? '–'} />
                </Col>
                <Col span={8}>
                  <Statistic title="倍数" value={ratio} suffix="×" valueStyle={{ color: '#2f6bff' }} />
                </Col>
              </Row>
              <Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0, fontSize: 12 }}>
                这是 Phase 0 的粗对比;Phase 1 的 Observer 会做精细裁剪,差距更大。
              </Paragraph>
            </Card>
          </Col>
        </Row>

        {snap && (
          <Card title="可访问性树快照(YAML · 给模型决策用)" style={{ marginTop: 16 }}>
            <pre
              style={{
                maxHeight: 320,
                overflow: 'auto',
                background: '#0d1117',
                color: '#c9d1d9',
                padding: 16,
                borderRadius: 8,
                fontSize: 12,
                margin: 0,
              }}
            >
              {snap.ariaSnapshot}
            </pre>
          </Card>
        )}
      </Content>
    </Layout>
  );
}
