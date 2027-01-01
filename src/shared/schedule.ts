import type { AutomationTaskRecord } from './types';

const WEEKDAY_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

export function formatScheduleSummary(
  task: Pick<
    AutomationTaskRecord,
    'frequency' | 'timeOfDay' | 'daysOfWeek' | 'intervalMinutes' | 'intervalHours' | 'onlyTradingHours'
  >,
): string {
  const time = task.timeOfDay || '15:35';
  const tradingSuffix = task.onlyTradingHours ? ' (仅交易时段)' : '';
  switch (task.frequency) {
    case 'manual':
      return '手动一键触发';
    case 'weekdays':
      return `周一至周五 ${time}`;
    case 'daily':
      return `每日 ${time}`;
    case 'weekly_days': {
      const days = (task.daysOfWeek && task.daysOfWeek.length > 0 ? task.daysOfWeek : [1, 3, 5])
        .map((d) => `周${WEEKDAY_NAMES[d] ?? d}`)
        .join('/');
      return `${days} ${time}`;
    }
    case 'interval_minutes':
      return `每 ${Math.max(1, task.intervalMinutes || 30)} 分钟${tradingSuffix}`;
    case 'interval_hours':
      return `每 ${Math.max(1, task.intervalHours || 4)} 小时${tradingSuffix}`;
  }
}
