import crypto from 'node:crypto';
import type { AutomationTaskRecord } from '../../shared/types';
import { FdcDuckDB } from '../db/duckdb-engine';
import { DeepSeekAgentService } from '../harness/deepseek-agent';
import { MathScreenerEngine } from '../screener/math-engine';
import { JsonStateStore } from '../security/secret-store';
import { ThsAccountPool } from '../ths/account-pool';
import { ThsSyncService } from '../ths/sync-service';
import { WorkspaceSessionManager } from '../workspace/workspace-manager';

function computeNextRunMs(task: Pick<AutomationTaskRecord, 'enabled' | 'frequency' | 'timeOfDay' | 'intervalHours'>): number | null {
  if (!task.enabled || task.frequency === 'manual') return null;
  const now = new Date();

  if (task.frequency === 'interval_hours') {
    const hrs = Math.max(1, task.intervalHours || 4);
    return now.getTime() + hrs * 3600 * 1000;
  }

  const [hhStr, mmStr] = (task.timeOfDay || '15:35').split(':');
  const hh = Math.min(23, Math.max(0, Number(hhStr) || 15));
  const mm = Math.min(59, Math.max(0, Number(mmStr) || 35));

  const candidate = new Date(now.getTime());
  candidate.setHours(hh, mm, 0, 0);
  if (candidate.getTime() <= now.getTime() + 5000) {
    candidate.setDate(candidate.getDate() + 1);
  }

  if (task.frequency === 'weekdays') {
    while (candidate.getDay() === 0 || candidate.getDay() === 6) {
      candidate.setDate(candidate.getDate() + 1);
    }
  }
  return candidate.getTime();
}

export class AutomationSchedulerService {
  private store: JsonStateStore<{ tasks: AutomationTaskRecord[] }>;
  private db: FdcDuckDB;
  private pool: ThsAccountPool;
  private sync: ThsSyncService;
  private math: MathScreenerEngine;
  private agent: DeepSeekAgentService;
  private workspaces: WorkspaceSessionManager;
  private onChanged?: (tasks: AutomationTaskRecord[]) => void;
  private timer: NodeJS.Timeout | null = null;

  constructor(deps: {
    dataDir: string;
    db: FdcDuckDB;
    pool: ThsAccountPool;
    sync: ThsSyncService;
    math: MathScreenerEngine;
    agent: DeepSeekAgentService;
    workspaces: WorkspaceSessionManager;
    onChanged?: (tasks: AutomationTaskRecord[]) => void;
  }) {
    this.db = deps.db;
    this.pool = deps.pool;
    this.sync = deps.sync;
    this.math = deps.math;
    this.agent = deps.agent;
    this.workspaces = deps.workspaces;
    this.onChanged = deps.onChanged;

    this.store = new JsonStateStore<{ tasks: AutomationTaskRecord[] }>(
      deps.dataDir,
      'automation-tasks.json',
      { tasks: [] },
    );
    this.ensurePresetTasks();
  }

  private ensurePresetTasks(): void {
    const cur = this.store.get().tasks;
    if (cur.length > 0) return;

    const firstWs = this.workspaces.listSnapshot().workspaces[0]?.id;
    const now = Date.now();
    const presets: AutomationTaskRecord[] = [
      {
        id: 'auto-close-parquet-value',
        name: '盘后日K增量入库 + 护城河低估白马自动巡检',
        enabled: false,
        frequency: 'weekdays',
        timeOfDay: '15:35',
        actionKind: 'sync_10d_parquet_and_math',
        mathModelId: 'builtin-value-moat',
        autoAddWatchlist: false,
        lastRunAt: null,
        lastRunStatus: 'idle',
        lastRunSummary: '开启后每个交易日 15:35 自动增量拉取日K并运行护城河白马模型',
        nextRunAt: null,
        createdAt: now,
      },
      {
        id: 'auto-ai-morning-brief',
        name: 'AI 技能定时巡检并归档至工作区会话',
        enabled: false,
        frequency: 'weekdays',
        timeOfDay: '16:00',
        actionKind: 'run_ai_skill_to_workspace',
        skillCommand: '/value-moat',
        prompt: '请对当前数仓执行护城河与现金流价值筛选，输出前5只核心标的及风险跟踪提示。',
        targetWorkspaceId: firstWs,
        lastRunAt: null,
        lastRunStatus: 'idle',
        lastRunSummary: '开启后自动在目标工作目录下生成带时间戳的 AI 投研归档会话',
        nextRunAt: null,
        createdAt: now + 1,
      },
    ];
    this.store.update({ tasks: presets });
  }

  startBackgroundLoop(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const t of this.store.get().tasks) {
        if (t.enabled && t.nextRunAt && now >= t.nextRunAt && t.lastRunStatus !== 'running') {
          void this.runTaskNow(t.id);
        }
      }
    }, 25_000);
  }

  stopBackgroundLoop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  listTasks(): AutomationTaskRecord[] {
    return this.store.get().tasks;
  }

  private emit(): AutomationTaskRecord[] {
    const list = this.listTasks();
    this.onChanged?.(list);
    return list;
  }

  upsertTask(input: {
    id?: string;
    name: string;
    enabled: boolean;
    frequency: AutomationTaskRecord['frequency'];
    timeOfDay: string;
    intervalHours?: number;
    actionKind: AutomationTaskRecord['actionKind'];
    mathModelId?: string;
    skillCommand?: string;
    prompt?: string;
    targetWorkspaceId?: string;
    autoAddWatchlist?: boolean;
  }): AutomationTaskRecord[] {
    const tasks = this.store.get().tasks;
    const id = input.id || `auto-${crypto.randomUUID().slice(0, 8)}`;
    const prev = tasks.find((t) => t.id === id);

    const record: AutomationTaskRecord = {
      id,
      name: input.name.trim() || '未命名自动化任务',
      enabled: input.enabled,
      frequency: input.frequency,
      timeOfDay: input.timeOfDay || '15:35',
      intervalHours: input.intervalHours,
      actionKind: input.actionKind,
      mathModelId: input.mathModelId,
      skillCommand: input.skillCommand,
      prompt: input.prompt,
      targetWorkspaceId: input.targetWorkspaceId,
      autoAddWatchlist: input.autoAddWatchlist,
      lastRunAt: prev?.lastRunAt ?? null,
      lastRunStatus: prev?.lastRunStatus ?? 'idle',
      lastRunSummary: prev?.lastRunSummary ?? null,
      nextRunAt: computeNextRunMs(input),
      createdAt: prev?.createdAt ?? Date.now(),
    };

    const next = prev ? tasks.map((t) => (t.id === id ? record : t)) : [record, ...tasks];
    this.store.update({ tasks: next });
    return this.emit();
  }

  toggleTask(id: string, enabled: boolean): AutomationTaskRecord[] {
    const tasks = this.store.get().tasks.map((t) => {
      if (t.id !== id) return t;
      const updated = { ...t, enabled };
      updated.nextRunAt = computeNextRunMs(updated);
      return updated;
    });
    this.store.update({ tasks });
    return this.emit();
  }

  deleteTask(id: string): AutomationTaskRecord[] {
    this.store.update({
      tasks: this.store.get().tasks.filter((t) => t.id !== id),
    });
    return this.emit();
  }

  private patchTask(id: string, patch: Partial<AutomationTaskRecord>): void {
    this.store.update({
      tasks: this.store.get().tasks.map((t) => (t.id === id ? { ...t, ...patch } : t)),
    });
    this.emit();
  }

  async runTaskNow(id: string): Promise<AutomationTaskRecord[]> {
    const task = this.store.get().tasks.find((t) => t.id === id);
    if (!task) throw new Error('未找到该自动化任务');

    this.patchTask(id, {
      lastRunStatus: 'running',
      lastRunSummary: '正在执行自动化流水线...',
    });

    try {
      let summary = '';

      if (
        task.actionKind === 'sync_snapshots_and_math' ||
        task.actionKind === 'sync_10d_parquet_and_math'
      ) {
        let syncNote = '本地库直接筛选';
        if (this.pool.hasUsableAccount()) {
          const syncKind =
            task.actionKind === 'sync_10d_parquet_and_math' ? 'auto_kline_sync' : 'snapshots';
          await this.sync.startTask(syncKind);
          syncNote =
            syncKind === 'auto_kline_sync'
              ? '已完成智能日K与复权同步(含断层检测)'
              : '已完成多账号快照刷新';
        } else {
          syncNote = '账号池未配置在线Key，基于本地现有数仓执行';
        }

        const models = this.math.listModels();
        const targetModel =
          models.find((m) => m.id === task.mathModelId) || models[0];
        const res = await this.math.execute(targetModel.request);
        if (!res.ok) throw new Error(res.error || '数学模型运行失败');

        const topNames = res.rows
          .slice(0, 5)
          .map((r) => `${r.name}(${r.thscode})`)
          .join('、');
        if (task.autoAddWatchlist && res.rows.length > 0) {
          await this.db.addBatchToWatchlist(res.rows.slice(0, 10).map((r) => r.thscode));
        }
        summary = `${syncNote} · 模型「${targetModel.name}」命中 ${res.totalMatched} 只，Top: ${topNames || '无'}`;
      } else if (task.actionKind === 'run_ai_skill_to_workspace') {
        const snap = this.workspaces.listSnapshot();
        const ws =
          snap.workspaces.find((w) => w.id === task.targetWorkspaceId) || snap.workspaces[0];
        const timeTag = new Date().toLocaleString('zh-CN', {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
        });
        const sess = this.workspaces.createSession({
          workspaceId: ws.id,
          title: `[自动] ${task.name.slice(0, 12)} (${timeTag})`,
        });

        const fullPrompt = `${task.skillCommand || '/value-moat'} ${task.prompt || ''}`.trim();
        const userMsg = {
          id: `u-${Date.now()}`,
          role: 'user' as const,
          content: fullPrompt,
          createdAt: Date.now(),
        };
        const aiMsg = await this.agent.runChatTurn([], fullPrompt, null, () => undefined, {
          sessionId: sess.id,
          workspace: { name: ws.name, folderPath: ws.folderPath },
        });
        this.workspaces.saveSessionMessages(sess.id, [userMsg, aiMsg]);
        summary = `已归档至工作目录「${ws.name}」会话：${sess.title}`;
      }

      this.patchTask(id, {
        lastRunAt: Date.now(),
        lastRunStatus: 'success',
        lastRunSummary: summary,
        nextRunAt: computeNextRunMs(task),
      });
    } catch (err) {
      this.patchTask(id, {
        lastRunAt: Date.now(),
        lastRunStatus: 'error',
        lastRunSummary: err instanceof Error ? err.message : String(err),
        nextRunAt: computeNextRunMs(task),
      });
    }

    return this.emit();
  }
}
