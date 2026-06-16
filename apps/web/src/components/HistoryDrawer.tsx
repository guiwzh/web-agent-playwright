import { useEffect, useState } from 'react';
import { Drawer, List, Tag, Typography, Empty } from 'antd';
import type { TaskRecord } from '@web-agent/shared';
import { getTasks, getTask, type TaskSummary } from '../api';

const { Text } = Typography;

const STATUS_COLOR: Record<string, string> = { done: 'green', failed: 'red', running: 'blue', aborted: 'orange' };

export function HistoryDrawer({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (record: TaskRecord) => void;
}) {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);

  useEffect(() => {
    if (open) getTasks().then(setTasks).catch(() => setTasks([]));
  }, [open]);

  return (
    <Drawer title="任务历史" placement="right" width={420} open={open} onClose={onClose}>
      {tasks.length === 0 ? (
        <Empty description="还没有历史任务" />
      ) : (
        <List
          dataSource={tasks}
          renderItem={(t) => (
            <List.Item
              style={{ cursor: 'pointer' }}
              onClick={async () => {
                const record = await getTask(t.id);
                onPick(record);
                onClose();
              }}
            >
              <List.Item.Meta
                title={
                  <span>
                    <Tag color={STATUS_COLOR[t.status]}>{t.status}</Tag>
                    {t.verified === false && <Tag color="orange">未校验</Tag>}
                    <Text>{t.goal}</Text>
                  </span>
                }
                description={
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {t.steps} 步 · {t.totalTokens} tok
                    {t.durationMs ? ` · ${(t.durationMs / 1000).toFixed(1)}s` : ''} ·{' '}
                    {new Date(t.createdAt).toLocaleString()}
                    {t.result ? ` · ${t.result.slice(0, 40)}` : ''}
                  </Text>
                }
              />
            </List.Item>
          )}
        />
      )}
    </Drawer>
  );
}
