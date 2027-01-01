import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiChatMessage,
  AutomationPipelineStep,
  AutomationStepTrace,
  AutomationTaskRecord,
  MathScreenerRequest,
  StockFactorRow,
  SyncTaskKind,
} from '../../shared/types';
import { formatScheduleSummary } from '../../shared/schedule';
import { FdcDuckDB } from '../db/duckdb-engine';
import { DeepSeekAgentService } from '../harness/deepseek-agent';
import { MathScreenerEngine } from '../screener/math-engine';
import { JsonStateStore } from '../security/secret-store';
import { ThsAccountPool } from '../ths/account-pool';
import { ThsSyncService } from '../ths/sync-service';
import { WorkspaceSessionManager } from '../workspace/workspace-manager';

export { formatScheduleSummary };

function parseTimeSlots(raw: string): Array<{ hh: number; mm: number }> {
  const parts = (raw || '15:35')
    .split(/[,;，；\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const slots: Array<{ hh: number; mm: number }> = [];
  for (const p of parts) {
    const m = p.match(/^(\d{1,2}):(\d{1,2})$/);
    if (m) {
      const hh = Math.min(23, Math.max(0, Number(m[1])));
      const mm = Math.min(59, Math.max(0, Number(m[2])));
      slots.push({ hh, mm });
    }
  }
  if (slots.length === 0) slots.push({ hh: 15, mm: 35 });
  slots.sort((a, b) => a.hh * 60 + a.mm - (b.hh * 60 + b.mm));
  return slots;
}

function isWithinShanghaiTradingHours(tsMs: number): boolean {
  const sh = new Date(tsMs + 8 * 3600 * 1000);
  const dow = sh.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const mins = sh.getUTCHours() * 60 + sh.getUTCMinutes();
  return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 10;
}

function computeNextRunMs(
  task: Pick<
    AutomationTaskRecord,
    | 'enabled'
    | 'frequency'
    | 'timeOfDay'
    | 'daysOfWeek'
    | 'intervalMinutes'
    | 'intervalHours'
    | 'onlyTradingHours'
  >,
): number | null {
  if (!task.enabled || task.frequency === 'manual') return null;
  const now = new Date();
  const nowMs = now.getTime();

  if (task.frequency === 'interval_minutes') {
    const mins = Math.max(1, task.intervalMinutes || 30);
    return nowMs + mins * 60 * 1000;
  }

  if (task.frequency === 'interval_hours') {
    const hrs = Math.max(1, task.intervalHours || 4);
    return nowMs + hrs * 3600 * 1000;
  }

  const slots = parseTimeSlots(task.timeOfDay || '15:35');
  const allowedDays =
    task.frequency === 'weekly_days' && task.daysOfWeek && task.daysOfWeek.length > 0
      ? new Set(task.daysOfWeek.map((d) => ((d % 7) + 7) % 7))
      : null;

  for (let dayOffset = 0; dayOffset <= 14; dayOffset++) {
    const base = new Date(nowMs);
    base.setDate(base.getDate() + dayOffset);
    const dow = base.getDay();

    if (task.frequency === 'weekdays' && (dow === 0 || dow === 6)) continue;
    if (allowedDays && !allowedDays.has(dow)) continue;

    for (const slot of slots) {
      const candidate = new Date(base.getTime());
      candidate.setHours(slot.hh, slot.mm, 0, 0);
      if (candidate.getTime() > nowMs + 5000) {
        return candidate.getTime();
      }
    }
  }
  return nowMs + 24 * 3600 * 1000;
}

function buildCsvText(rows: StockFactorRow[]): string {
  const headers = [
    '代码',
    '名称',
    '行业',
    '收盘/最新价',
    '涨跌幅(%)',
    '当日VWAP',
    '20日VWAP',
    '换手率(%)',
    'PE(TTM)',
    'PB(MRQ)',
    'ROE(%)',
    '营收同比(%)',
    '净利同比(%)',
    '净利现金含量(%)',
    '综合得分',
  ];
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [
    headers.join(','),
    ...rows.map((r) =>
      [
        r.thscode,
        r.name,
        r.industry ?? '',
        r.close ?? r.last_price ?? '',
        r.price_change_ratio_pct?.toFixed(2) ?? '',
        r.vwap?.toFixed(2) ?? '',
        r.vwap_20d?.toFixed(2) ?? '',
        r.turnover_rate_pct?.toFixed(2) ?? '',
        r.pe_ttm?.toFixed(2) ?? '',
        r.pb_mrq?.toFixed(2) ?? '',
        r.roe?.toFixed(2) ?? '',
        r.revenue_yoy?.toFixed(2) ?? '',
        r.net_profit_yoy?.toFixed(2) ?? '',
        r.net_profit_cash_content?.toFixed(2) ?? '',
        r.model_score?.toFixed(2) ?? '',
      ]
        .map(esc)
        .join(','),
    ),
  ].join('\n');
}

export class AutomationSchedulerService {
  private store: JsonStateStore<{ tasks: AutomationTaskRecord[] }>;
  private dataDir: string;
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
    this.dataDir = deps.dataDir;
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
    this.recoverInterruptedTasks();
    this.ensurePresetTasks();
    this.backfillLegacySteps();
  }

  getStoreFilePath(): string {
    return path.join(this.dataDir, 'automation-tasks.json');
  }

  /** A task persisted as `running` means the app quit mid-run; left as-is it would never be scheduled again. */
  private recoverInterruptedTasks(): void {
    const tasks = this.store.get().tasks;
    if (!tasks.some((t) => t.lastRunStatus === 'running')) return;
    this.store.update({
      tasks: tasks.map((t) =>
        t.lastRunStatus === 'running'
          ? { ...t, lastRunStatus: 'error' as const, lastRunSummary: '上次运行因应用退出而中断' }
          : t,
      ),
    });
  }

  /**
   * Gives single-action tasks from older versions an explicit step list so they can be edited.
   * `actionKind` is left alone, which keeps the file usable by those older versions.
   */
  private backfillLegacySteps(): void {
    const tasks = this.store.get().tasks;
    if (tasks.every((t) => t.steps?.length)) return;
    this.store.update({ tasks: tasks.map((t) => ({ ...t, steps: this.resolveSteps(t) })) });
  }

  private ensurePresetTasks(): void {
    const cur = this.store.get().tasks;
    if (cur.length > 0) return;

    const firstWs = this.workspaces.listSnapshot().workspaces[0]?.id;
    const now = Date.now();
    const presets: AutomationTaskRecord[] = [
      {
        id: 'auto-close-multistep-resonance',
        name: '盘后多步流水线：智能日K同步 -> 白马∩VWAP交集 -> 现金流排雷 -> 归档导出',
        description: '每日收盘后自动增量同步日K与复权，取护城河白马与VWAP资金共振交集，二次过滤应收风险并导出CSV归档。',
        enabled: false,
        frequency: 'weekdays',
        timeOfDay: '15:35',
        actionKind: 'multi_step_pipeline',
        steps: [
          {
            id: 'st-1',
            name: '智能同步全市场日 K 与除权复权因子',
            kind: 'ths_sync',
            enabled: true,
            syncKind: 'auto_kline_sync',
            onError: 'continue',
          },
          {
            id: 'st-2',
            name: '护城河白马 ∩ VWAP机构资金共振 (交集初筛)',
            kind: 'multi_model_set',
            enabled: true,
            inputScope: 'full_market',
            setOperator: 'intersect',
            primaryModelId: 'builtin-value-moat',
            setModelIds: ['builtin-value-moat', 'builtin-vwap-volume-flow'],
            scoreStrategy: 'equal_avg',
            topN: 30,
          },
          {
            id: 'st-3',
            name: '二次排雷过滤 (剔除高应收账款占收比 > 40%)',
            kind: 'pool_filter',
            enabled: true,
            when: 'if_pool_non_empty',
            filterFormula: 'coalesce(ar_to_revenue_pct, 10) <= 40',
            sortBy: 'model_score',
            sortOrder: 'DESC',
            topN: 10,
          },
          {
            id: 'st-4',
            name: '导出 CSV 报表并归档至工作区',
            kind: 'export_archive',
            enabled: true,
            when: 'if_pool_non_empty',
            targetWorkspaceId: firstWs,
            exportFormats: ['csv', 'markdown'],
            fileNamePrefix: 'daily-moat-vwap-picks',
          },
        ],
        lastRunAt: null,
        lastRunStatus: 'idle',
        lastRunSummary: '开启后每个交易日 15:35 自动执行 4 步漏斗同步、多模型交集筛选、排雷与本地报表导出',
        nextRunAt: null,
        createdAt: now,
      },
      {
        id: 'auto-ai-morning-brief',
        name: 'AI 技能深度巡检并归档至工作区会话',
        description: '先用数学模型筛出前8只低估高现金流候选，再交由 AI 技能做三表深度复核并归档会话。',
        enabled: false,
        frequency: 'weekdays',
        timeOfDay: '16:00',
        actionKind: 'multi_step_pipeline',
        steps: [
          {
            id: 'st-ai-1',
            name: '数学模型初筛高现金含量价值池 Top 8',
            kind: 'math_model',
            enabled: true,
            inputScope: 'full_market',
            mathModelId: 'builtin-value-moat',
            topN: 8,
          },
          {
            id: 'st-ai-2',
            name: '调用 /value-moat AI 技能对候选池深度点评并归档',
            kind: 'ai_skill_research',
            enabled: true,
            when: 'if_pool_non_empty',
            skillCommand: '/value-moat',
            prompt: '请基于上一步数学模型筛出的候选股票池，重点对比现金流含金量与估值安全边际，输出前5只核心标的及风险跟踪提示。',
            targetWorkspaceId: firstWs,
          },
        ],
        targetWorkspaceId: firstWs,
        lastRunAt: null,
        lastRunStatus: 'idle',
        lastRunSummary: '开启后自动完成数学初筛 + AI 深度投研归档闭环',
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
          if (
            (t.frequency === 'interval_minutes' || t.frequency === 'interval_hours') &&
            t.onlyTradingHours &&
            !isWithinShanghaiTradingHours(now)
          ) {
            this.patchTask(t.id, { nextRunAt: computeNextRunMs(t) });
            continue;
          }
          void this.runTaskNow(t.id);
        }
      }
    }, 20_000);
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

  /**
   * Resolves effective steps for both modern multi-step tasks and legacy single-action tasks.
   */
  resolveSteps(task: AutomationTaskRecord): AutomationPipelineStep[] {
    if (Array.isArray(task.steps) && task.steps.length > 0) {
      return task.steps;
    }
    if (task.actionKind === 'run_ai_skill_to_workspace') {
      return [
        {
          id: 'legacy-ai',
          name: `调用 ${task.skillCommand || '/value-moat'} 投研归档`,
          kind: 'ai_skill_research',
          enabled: true,
          skillCommand: task.skillCommand || '/value-moat',
          prompt: task.prompt || '',
          targetWorkspaceId: task.targetWorkspaceId,
        },
      ];
    }
    const steps: AutomationPipelineStep[] = [
      {
        id: 'legacy-sync',
        name:
          task.actionKind === 'sync_snapshots_and_math'
            ? '多账号并发刷新行情与估值快照'
            : '智能同步日 K 与复权因子',
        kind: 'ths_sync',
        enabled: true,
        syncKind: task.actionKind === 'sync_snapshots_and_math' ? 'snapshots' : 'auto_kline_sync',
        onError: 'continue',
      },
      {
        id: 'legacy-math',
        name: '运行绑定无 AI 数学模型',
        kind: 'math_model',
        enabled: true,
        inputScope: 'full_market',
        mathModelId: task.mathModelId || 'builtin-value-moat',
        topN: 50,
      },
    ];
    if (task.autoAddWatchlist) {
      steps.push({
        id: 'legacy-watch',
        name: '前 10 名自动并入自选股池',
        kind: 'watchlist_update',
        enabled: true,
        when: 'if_pool_non_empty',
        watchlistOp: 'add',
        topN: 10,
      });
    }
    return steps;
  }

  upsertTask(input: {
    id?: string;
    name: string;
    description?: string;
    enabled: boolean;
    frequency: AutomationTaskRecord['frequency'];
    timeOfDay: string;
    daysOfWeek?: number[];
    intervalMinutes?: number;
    intervalHours?: number;
    onlyTradingHours?: boolean;
    actionKind?: AutomationTaskRecord['actionKind'];
    steps?: AutomationPipelineStep[];
    mathModelId?: string;
    skillCommand?: string;
    prompt?: string;
    targetWorkspaceId?: string;
    autoAddWatchlist?: boolean;
  }): AutomationTaskRecord[] {
    const tasks = this.store.get().tasks;
    const id = input.id || `auto-${crypto.randomUUID().slice(0, 8)}`;
    const prev = tasks.find((t) => t.id === id);

    const normalizedSteps = input.steps?.map((st, idx) => ({
      ...st,
      id: st.id || `step-${idx + 1}-${crypto.randomUUID().slice(0, 4)}`,
      name: st.name?.trim() || `步骤 #${idx + 1}`,
      enabled: st.enabled !== false,
    }));

    const actionKind: AutomationTaskRecord['actionKind'] =
      normalizedSteps && normalizedSteps.length > 0
        ? 'multi_step_pipeline'
        : input.actionKind || prev?.actionKind || 'multi_step_pipeline';

    const record: AutomationTaskRecord = {
      id,
      name: input.name.trim() || '未命名自动化流水线',
      description: input.description?.trim() ?? prev?.description,
      enabled: input.enabled,
      frequency: input.frequency,
      timeOfDay: input.timeOfDay || '15:35',
      daysOfWeek: input.daysOfWeek,
      intervalMinutes: input.intervalMinutes,
      intervalHours: input.intervalHours,
      onlyTradingHours: input.onlyTradingHours,
      actionKind,
      steps: normalizedSteps ?? prev?.steps,
      mathModelId: input.mathModelId,
      skillCommand: input.skillCommand,
      prompt: input.prompt,
      targetWorkspaceId: input.targetWorkspaceId,
      autoAddWatchlist: input.autoAddWatchlist,
      lastRunAt: prev?.lastRunAt ?? null,
      lastRunStatus: prev?.lastRunStatus ?? 'idle',
      lastRunSummary: prev?.lastRunSummary ?? null,
      lastStepTraces: prev?.lastStepTraces,
      lastMatchedCodes: prev?.lastMatchedCodes,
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

  /**
   * Executes or dry-runs an ordered multi-step pipeline with stock-pool funnel context passing.
   */
  async executePipelineSteps(
    taskName: string,
    steps: AutomationPipelineStep[],
    options: { dryRun?: boolean } = {},
  ): Promise<{
    ok: boolean;
    traces: AutomationStepTrace[];
    finalRows: StockFactorRow[];
    finalCodes: string[];
    summary: string;
    error?: string;
  }> {
    const dryRun = Boolean(options.dryRun);
    const activeSteps = steps.filter((s) => s.enabled !== false);
    if (activeSteps.length === 0) {
      return {
        ok: false,
        traces: [],
        finalRows: [],
        finalCodes: [],
        summary: '流水线中没有任何启用中的步骤',
        error: '流水线至少需要 1 个启用步骤',
      };
    }

    let poolRows: StockFactorRow[] = [];
    let poolCodes: string[] = [];
    let hasInitializedPool = false;
    let latestAiMsg: AiChatMessage | null = null;
    const traces: AutomationStepTrace[] = [];

    for (let i = 0; i < activeSteps.length; i++) {
      const st = activeSteps[i];
      const t0 = performance.now();
      const beforeSize = poolCodes.length;

      // Evaluate step precondition
      if (st.when === 'if_pool_non_empty' && hasInitializedPool && poolCodes.length === 0) {
        traces.push({
          stepId: st.id,
          stepName: st.name,
          kind: st.kind,
          status: 'skipped',
          durationMs: 0,
          poolSizeBefore: beforeSize,
          poolSizeAfter: 0,
          detail: '上一步候选股池为 0 只，按条件跳过后续动作',
        });
        continue;
      }
      if (st.when === 'if_pool_empty' && (!hasInitializedPool || poolCodes.length > 0)) {
        traces.push({
          stepId: st.id,
          stepName: st.name,
          kind: st.kind,
          status: 'skipped',
          durationMs: 0,
          poolSizeBefore: beforeSize,
          poolSizeAfter: poolCodes.length,
          detail: '当前候选股池非空，按条件跳过备用分支',
        });
        continue;
      }

      try {
        switch (st.kind) {
          case 'ths_sync': {
            const syncKind = st.syncKind || 'auto_kline_sync';
            if (dryRun) {
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'success',
                durationMs: Number((performance.now() - t0).toFixed(1)),
                poolSizeBefore: beforeSize,
                poolSizeAfter: poolCodes.length,
                detail: `[试跑校验通过] 正式运行时将触发同花顺采集任务: ${syncKind}`,
              });
            } else if (!this.pool.hasUsableAccount()) {
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'skipped',
                durationMs: Number((performance.now() - t0).toFixed(1)),
                poolSizeBefore: beforeSize,
                poolSizeAfter: poolCodes.length,
                detail: '账号池未配置在线 Key，自动基于本地现有数仓继续后续步骤',
              });
            } else if (syncKind === 'single_stock_deep_pool') {
              const targets = poolCodes.slice(0, Math.max(1, Math.min(20, st.topN || 8)));
              for (const code of targets) {
                await this.sync.syncSingleStockDeep(code);
              }
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'success',
                durationMs: Number((performance.now() - t0).toFixed(1)),
                poolSizeBefore: beforeSize,
                poolSizeAfter: poolCodes.length,
                sampleStocks: targets.slice(0, 5),
                detail: `已对候选池前 ${targets.length} 只标的完成单股深度三表与龙虎榜实时补齐`,
              });
            } else {
              await this.sync.startTask(syncKind as SyncTaskKind, { scope: st.syncScope || 'watchlist' });
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'success',
                durationMs: Number((performance.now() - t0).toFixed(1)),
                poolSizeBefore: beforeSize,
                poolSizeAfter: poolCodes.length,
                detail: `已完成在线数据同步 (${syncKind})`,
              });
            }
            break;
          }

          case 'math_model': {
            // An `if_pool_empty` step is a fallback branch, so it must restart from the full market by default.
            const scope =
              st.inputScope ||
              (hasInitializedPool && st.when !== 'if_pool_empty' ? 'previous_pool' : 'full_market');
            if (scope === 'previous_pool' && hasInitializedPool && poolCodes.length === 0) {
              poolRows = [];
              poolCodes = [];
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'skipped',
                durationMs: 0,
                poolSizeBefore: 0,
                poolSizeAfter: 0,
                detail: '输入候选池为空，结果保持 0 只',
              });
              break;
            }

            let baseReq: MathScreenerRequest = {
              mode: 'hybrid',
              logic: 'AND',
              conditions: [],
              filterFormula: st.filterFormula || '',
              scoreFormula: st.scoreFormula || '',
              sortBy: st.sortBy || (st.scoreFormula ? 'model_score' : 'turnover'),
              sortOrder: st.sortOrder || 'DESC',
              limit: Math.max(1, Math.min(2000, st.topN || 200)),
            };
            let modelLabel = '内联数学公式';

            if (st.mathModelId) {
              const found = this.math.getModelById(st.mathModelId);
              if (!found) {
                throw new Error(`未找到数学模型 ID "${st.mathModelId}"`);
              }
              modelLabel = found.name;
              baseReq = {
                ...found.request,
                filterFormula: st.filterFormula
                  ? found.request.filterFormula
                    ? `(${found.request.filterFormula}) and (${st.filterFormula})`
                    : st.filterFormula
                  : found.request.filterFormula,
                scoreFormula: st.scoreFormula || found.request.scoreFormula,
                sortBy: st.sortBy || found.request.sortBy,
                sortOrder: st.sortOrder || found.request.sortOrder,
                limit: Math.max(1, Math.min(2000, st.topN || found.request.limit || 100)),
              };
            }

            let res = await this.math.execute({
              ...baseReq,
              onlyWatchlist: scope === 'watchlist' || baseReq.onlyWatchlist,
              thscodes:
                scope === 'previous_pool' && hasInitializedPool ? poolCodes : undefined,
            });
            if (res.ok && baseReq.mode === 'sql') {
              // SQL models ignore the DSL fields, so apply the step's own formulas as a second pass.
              if ((st.filterFormula || st.scoreFormula) && res.rows.length > 0) {
                res = await this.math.execute({
                  mode: 'hybrid',
                  logic: 'AND',
                  conditions: [],
                  filterFormula: st.filterFormula || '',
                  scoreFormula: st.scoreFormula || '',
                  sortBy: st.sortBy || (st.scoreFormula ? 'model_score' : 'turnover'),
                  sortOrder: st.sortOrder || 'DESC',
                  limit: baseReq.limit,
                  thscodes: res.rows.map((r) => r.thscode),
                });
              } else {
                res = { ...res, rows: await this.math.hydrateRows(res.rows) };
              }
            }
            if (!res.ok) throw new Error(res.error || '数学模型执行失败');

            poolRows = st.topN ? res.rows.slice(0, st.topN) : res.rows;
            poolCodes = poolRows.map((r) => r.thscode);
            hasInitializedPool = true;
            const samples = poolRows.slice(0, 5).map((r) => `${r.name}(${r.thscode})`);
            traces.push({
              stepId: st.id,
              stepName: st.name,
              kind: st.kind,
              status: 'success',
              durationMs: Number((performance.now() - t0).toFixed(1)),
              poolSizeBefore: beforeSize,
              poolSizeAfter: poolCodes.length,
              sampleStocks: samples,
              detail: `模型「${modelLabel}」命中 ${res.totalMatched} 只，输出 ${poolCodes.length} 只${samples.length ? ` (前排: ${samples.join('、')})` : ''}`,
            });
            break;
          }

          case 'multi_model_set': {
            const scope = st.inputScope || 'full_market';
            const ids = (st.setModelIds ?? []).filter(Boolean);
            const op = st.setOperator || 'intersect';
            if (scope === 'previous_pool' && hasInitializedPool && poolCodes.length === 0) {
              // An empty thscodes filter means "whole market" to the engine, so never forward an empty pool.
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'skipped',
                durationMs: 0,
                poolSizeBefore: 0,
                poolSizeAfter: 0,
                detail: '输入候选池为空，结果保持 0 只',
              });
              break;
            }
            const res = await this.math.executeSetOperation({
              operator: op,
              primaryModelId: st.primaryModelId || ids[0] || 'builtin-value-moat',
              models: ids.map((id) => ({ modelId: id, weight: 1 })),
              minHitCount: st.minHitCount,
              scoreStrategy: st.scoreStrategy || 'equal_avg',
              onlyWatchlist: scope === 'watchlist',
              thscodes:
                scope === 'previous_pool' && hasInitializedPool ? poolCodes : undefined,
              sortBy: st.sortBy || 'model_score',
              sortOrder: st.sortOrder || 'DESC',
              limit: Math.max(1, Math.min(2000, st.topN || 100)),
            });
            if (!res.ok) throw new Error(res.error || '多模型集合运算失败');

            poolRows = st.topN ? res.rows.slice(0, st.topN) : res.rows;
            poolCodes = poolRows.map((r) => r.thscode);
            hasInitializedPool = true;
            const samples = poolRows.slice(0, 5).map((r) => `${r.name}(${r.thscode})`);
            const bdText = res.breakdown.map((b) => `${b.modelName}(${b.matchedCount})`).join(' / ');
            traces.push({
              stepId: st.id,
              stepName: st.name,
              kind: st.kind,
              status: 'success',
              durationMs: Number((performance.now() - t0).toFixed(1)),
              poolSizeBefore: beforeSize,
              poolSizeAfter: poolCodes.length,
              sampleStocks: samples,
              detail: `集合运算 [${op.toUpperCase()}] (${bdText}) -> 命中 ${res.totalMatched} 只，输出 ${poolCodes.length} 只`,
            });
            break;
          }

          case 'duckdb_sql': {
            const sql = (st.customSql || '').trim();
            if (st.inputScope === 'previous_pool' && hasInitializedPool && poolCodes.length === 0) {
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'skipped',
                durationMs: 0,
                poolSizeBefore: 0,
                poolSizeAfter: 0,
                detail: '输入候选池为空，结果保持 0 只',
              });
              break;
            }
            const res = await this.math.execute({
              mode: 'sql',
              logic: 'AND',
              conditions: [],
              filterFormula: '',
              scoreFormula: '',
              sortBy: 'turnover',
              sortOrder: 'DESC',
              limit: Math.max(1, Math.min(500, st.topN || 100)),
              customSql: sql,
              onlyWatchlist: st.inputScope === 'watchlist',
              thscodes:
                st.inputScope === 'previous_pool' && hasInitializedPool ? poolCodes : undefined,
            });
            if (!res.ok) throw new Error(res.error || 'SQL 步骤执行失败');
            if (res.rows.length === 0 && res.totalMatched > 0) {
              throw new Error('SQL 结果缺少 thscode 列，无法向后续步骤传递候选股池');
            }

            const sqlRows = await this.math.hydrateRows(res.rows);
            poolRows = st.topN ? sqlRows.slice(0, st.topN) : sqlRows;
            poolCodes = poolRows.map((r) => r.thscode);
            hasInitializedPool = true;
            const samples = poolRows.slice(0, 5).map((r) => `${r.name || r.thscode}`);
            traces.push({
              stepId: st.id,
              stepName: st.name,
              kind: st.kind,
              status: 'success',
              durationMs: Number((performance.now() - t0).toFixed(1)),
              poolSizeBefore: beforeSize,
              poolSizeAfter: poolCodes.length,
              sampleStocks: samples,
              detail: `自定义 SQL 提取 ${poolCodes.length} 只候选标的`,
            });
            break;
          }

          case 'pool_filter': {
            if (hasInitializedPool && poolCodes.length === 0) {
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'skipped',
                durationMs: 0,
                poolSizeBefore: 0,
                poolSizeAfter: 0,
                detail: '上一步候选池为空，无需二次过滤',
              });
              break;
            }
            // Without a new score formula, upstream scores stay valid and drive both ranking and topN.
            const priorScores = new Map(poolRows.map((r) => [r.thscode, r.model_score ?? null]));
            const keepPriorScore =
              hasInitializedPool &&
              !st.scoreFormula &&
              [...priorScores.values()].some((v) => v !== null);
            const res = await this.math.execute({
              mode: 'hybrid',
              logic: 'AND',
              conditions: [],
              filterFormula: st.filterFormula || '',
              scoreFormula: st.scoreFormula || '',
              sortBy: st.sortBy || (st.scoreFormula ? 'model_score' : 'turnover'),
              sortOrder: st.sortOrder || 'DESC',
              thscodes: hasInitializedPool ? poolCodes : undefined,
              onlyWatchlist: st.inputScope === 'watchlist',
              limit: keepPriorScore
                ? poolCodes.length
                : Math.max(1, Math.min(2000, st.topN || poolCodes.length || 100)),
            });
            if (!res.ok) throw new Error(res.error || '候选池二次过滤失败');

            let filteredRows = res.rows;
            if (keepPriorScore) {
              filteredRows = filteredRows.map((r) => ({
                ...r,
                model_score: priorScores.get(r.thscode) ?? null,
              }));
              if (!st.sortBy || st.sortBy === 'model_score') {
                const dir = st.sortOrder === 'ASC' ? 1 : -1;
                filteredRows.sort((a, b) => {
                  if (a.model_score == null) return b.model_score == null ? 0 : 1;
                  if (b.model_score == null) return -1;
                  return dir * (a.model_score - b.model_score);
                });
              }
            }
            poolRows = st.topN ? filteredRows.slice(0, st.topN) : filteredRows;
            poolCodes = poolRows.map((r) => r.thscode);
            hasInitializedPool = true;
            const samples = poolRows.slice(0, 5).map((r) => `${r.name}(${r.thscode})`);
            traces.push({
              stepId: st.id,
              stepName: st.name,
              kind: st.kind,
              status: 'success',
              durationMs: Number((performance.now() - t0).toFixed(1)),
              poolSizeBefore: beforeSize,
              poolSizeAfter: poolCodes.length,
              sampleStocks: samples,
              detail: `漏斗精筛 ${beforeSize || '全市场'} -> ${poolCodes.length} 只${samples.length ? ` (前排: ${samples.join('、')})` : ''}`,
            });
            break;
          }

          case 'watchlist_update': {
            const op = st.watchlistOp || 'add';
            const slice = st.topN ? poolCodes.slice(0, st.topN) : poolCodes;
            if (dryRun) {
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'success',
                durationMs: Number((performance.now() - t0).toFixed(1)),
                poolSizeBefore: beforeSize,
                poolSizeAfter: poolCodes.length,
                sampleStocks: slice.slice(0, 5),
                detail: `[试跑校验通过] 正式运行时将对 ${slice.length} 只股票执行自选股操作 (${op})`,
              });
              break;
            }
            if (slice.length === 0) {
              // `replace` with an empty pool would silently wipe the user's whole watchlist.
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'skipped',
                durationMs: 0,
                poolSizeBefore: beforeSize,
                poolSizeAfter: poolCodes.length,
                detail: '候选股池为空，自选股保持不变',
              });
              break;
            }
            if (op === 'replace') {
              await this.db.exec(`DELETE FROM watchlist;`);
              await this.db.addBatchToWatchlist(slice);
            } else if (op === 'remove') {
              for (const c of slice) {
                await this.db.toggleWatchlist(c, false);
              }
            } else {
              await this.db.addBatchToWatchlist(slice);
            }
            traces.push({
              stepId: st.id,
              stepName: st.name,
              kind: st.kind,
              status: 'success',
              durationMs: Number((performance.now() - t0).toFixed(1)),
              poolSizeBefore: beforeSize,
              poolSizeAfter: poolCodes.length,
              sampleStocks: slice.slice(0, 5),
              detail:
                op === 'replace'
                  ? `已用最新 ${slice.length} 只候选股替换自选股池`
                  : op === 'remove'
                    ? `已从自选股剔除 ${slice.length} 只标的`
                    : `已将前 ${slice.length} 只候选股并入自选股池`,
            });
            break;
          }

          case 'ai_skill_research': {
            const focusRows = poolRows.slice(0, Math.max(1, Math.min(15, st.topN || 8)));
            if (dryRun) {
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'success',
                durationMs: Number((performance.now() - t0).toFixed(1)),
                poolSizeBefore: beforeSize,
                poolSizeAfter: poolCodes.length,
                sampleStocks: focusRows.slice(0, 5).map((r) => `${r.name}(${r.thscode})`),
                detail: `[试跑校验通过] 正式运行时将把 ${focusRows.length || '全市场'} 只候选股传入 ${st.skillCommand || 'AI 投研智能体'} 深度分析并归档会话`,
              });
              break;
            }

            const snap = this.workspaces.listSnapshot();
            const ws =
              snap.workspaces.find((w) => w.id === st.targetWorkspaceId) || snap.workspaces[0];
            const timeTag = new Date().toLocaleString('zh-CN', {
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
            });
            const sess = this.workspaces.createSession({
              workspaceId: ws.id,
              title: `[流水线] ${taskName.slice(0, 14)} (${timeTag})`,
            });

            const poolContextBlock =
              focusRows.length > 0
                ? `\n\n【前置量化流水线已精确筛出以下 ${focusRows.length} 只候选标的（共命中 ${poolCodes.length} 只），请直接围绕这批标的开展深度核查与优选】：\n` +
                  focusRows
                    .map(
                      (r, idx) =>
                        `${idx + 1}. ${r.name} (${r.thscode}, ${r.industry || 'A股'}): 现价=${r.close ?? r.last_price ?? '--'}, VWAP20=${r.vwap_20d?.toFixed(2) ?? '--'}, PE=${r.pe_ttm?.toFixed(1) ?? '--'}, ROE=${r.roe?.toFixed(1) ?? '--'}%, 净利同比=${r.net_profit_yoy?.toFixed(1) ?? '--'}%, 现金含量=${r.net_profit_cash_content?.toFixed(0) ?? '--'}%, 综合分=${r.model_score ?? '--'}`,
                    )
                    .join('\n')
                : '';

            const fullPrompt = `${st.skillCommand || ''} ${st.prompt || '请对当前候选池执行深度基本面与风险复核，并调用 publish_screening_result 输出交付卡。'}${poolContextBlock}`.trim();
            const userMsg: AiChatMessage = {
              id: `u-${Date.now()}`,
              role: 'user',
              content: fullPrompt,
              createdAt: Date.now(),
            };
            const aiMsg = await this.agent.runChatTurn([], fullPrompt, focusRows[0]?.thscode ?? null, () => undefined, {
              sessionId: sess.id,
              workspace: { name: ws.name, folderPath: ws.folderPath },
              background: true,
            });
            latestAiMsg = aiMsg;
            if (aiMsg.executedScreening && aiMsg.executedScreening.rows.length > 0 && !hasInitializedPool) {
              poolRows = aiMsg.executedScreening.rows;
              poolCodes = poolRows.map((r) => r.thscode);
              hasInitializedPool = true;
            }
            this.workspaces.saveSessionMessages(sess.id, [userMsg, aiMsg]);

            traces.push({
              stepId: st.id,
              stepName: st.name,
              kind: st.kind,
              status: 'success',
              durationMs: Number((performance.now() - t0).toFixed(1)),
              poolSizeBefore: beforeSize,
              poolSizeAfter: poolCodes.length,
              detail: `已完成 AI 深度研判并归档至工作区「${ws.name}」会话：${sess.title}`,
            });
            break;
          }

          case 'export_archive': {
            const snap = this.workspaces.listSnapshot();
            const ws =
              snap.workspaces.find((w) => w.id === st.targetWorkspaceId) || snap.workspaces[0];
            const formats: NonNullable<AutomationPipelineStep['exportFormats']> =
              st.exportFormats && st.exportFormats.length > 0
                ? st.exportFormats
                : ['csv', 'markdown'];

            if (dryRun) {
              traces.push({
                stepId: st.id,
                stepName: st.name,
                kind: st.kind,
                status: 'success',
                durationMs: Number((performance.now() - t0).toFixed(1)),
                poolSizeBefore: beforeSize,
                poolSizeAfter: poolCodes.length,
                detail: `[试跑校验通过] 正式运行时将向工作目录「${ws.name}」导出 ${formats.join(' + ')} (${poolRows.length} 只标的)`,
              });
              break;
            }

            const exportDir = path.join(ws.folderPath, 'exports');
            fs.mkdirSync(exportDir, { recursive: true });
            const stamp = new Date(Date.now() + 8 * 3600 * 1000)
              .toISOString()
              .replace(/[:T]/g, '-')
              .slice(0, 16);
            const prefix = (st.fileNamePrefix || 'pipeline-output').replace(/[^a-zA-Z0-9_-]/g, '-');
            const writtenFiles: string[] = [];

            if (formats.includes('csv')) {
              const csvPath = path.join(exportDir, `${prefix}-${stamp}.csv`);
              fs.writeFileSync(csvPath, '\uFEFF' + buildCsvText(poolRows), 'utf-8');
              writtenFiles.push(csvPath);
            }
            if (formats.includes('markdown')) {
              const mdPath = path.join(exportDir, `${prefix}-${stamp}.md`);
              const mdLines = [
                `# ${taskName} · 自动化流水线报告`,
                `- 生成时间: ${new Date().toLocaleString('zh-CN')}`,
                `- 最终命中股数: ${poolRows.length}`,
                '',
                '## 流水线漏斗轨迹',
                ...traces.map(
                  (tr, idx) =>
                    `${idx + 1}. **${tr.stepName}** (\`${tr.kind}\`): ${tr.detail} (${tr.durationMs}ms)`,
                ),
                '',
                '## 命中股票明细 (Top 30)',
                '| 代码 | 名称 | 行业 | 收盘价 | 涨跌幅 | VWAP20 | PE(TTM) | ROE | 净利同比 | 综合分 |',
                '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
                ...poolRows.slice(0, 30).map(
                  (r) =>
                    `| ${r.thscode} | ${r.name} | ${r.industry ?? '--'} | ${r.close ?? r.last_price ?? '--'} | ${r.price_change_ratio_pct?.toFixed(2) ?? '--'}% | ${r.vwap_20d?.toFixed(2) ?? '--'} | ${r.pe_ttm?.toFixed(1) ?? '--'} | ${r.roe?.toFixed(1) ?? '--'}% | ${r.net_profit_yoy?.toFixed(1) ?? '--'}% | ${r.model_score ?? '--'} |`,
                ),
              ];
              if (latestAiMsg?.content) {
                mdLines.push('', '## AI 深度投研纪要', latestAiMsg.content);
              }
              fs.writeFileSync(mdPath, mdLines.join('\n'), 'utf-8');
              writtenFiles.push(mdPath);
            }
            if (formats.includes('workspace_session') && !latestAiMsg) {
              const sess = this.workspaces.createSession({
                workspaceId: ws.id,
                title: `[量化归档] ${taskName.slice(0, 14)} (${stamp.slice(5)})`,
              });
              this.workspaces.saveSessionMessages(sess.id, [
                {
                  id: `sys-${Date.now()}`,
                  role: 'assistant',
                  content: `自动化流水线「${taskName}」执行完毕，最终命中 ${poolRows.length} 只标的：\n${poolRows
                    .slice(0, 15)
                    .map((r, idx) => `${idx + 1}. **${r.name}** (\`${r.thscode}\`) — 得分 ${r.model_score ?? '--'}, PE ${r.pe_ttm?.toFixed(1) ?? '--'}, ROE ${r.roe?.toFixed(1) ?? '--'}%`)
                    .join('\n')}`,
                  executedScreening: {
                    filterFormula: '',
                    scoreFormula: '',
                    totalMatched: poolRows.length,
                    rows: poolRows.slice(0, 50),
                  },
                  createdAt: Date.now(),
                },
              ]);
            }

            traces.push({
              stepId: st.id,
              stepName: st.name,
              kind: st.kind,
              status: 'success',
              durationMs: Number((performance.now() - t0).toFixed(1)),
              poolSizeBefore: beforeSize,
              poolSizeAfter: poolCodes.length,
              outputFiles: writtenFiles,
              detail: `已归档导出至工作区「${ws.name}」(${writtenFiles.map((f) => path.basename(f)).join(', ') || '会话已保存'})`,
            });
            break;
          }
        }
      } catch (stepErr) {
        const errMsg = stepErr instanceof Error ? stepErr.message : String(stepErr);
        traces.push({
          stepId: st.id,
          stepName: st.name,
          kind: st.kind,
          status: 'error',
          durationMs: Number((performance.now() - t0).toFixed(1)),
          poolSizeBefore: beforeSize,
          poolSizeAfter: poolCodes.length,
          detail: errMsg,
        });
        const policy = st.onError || (st.kind === 'ths_sync' ? 'continue' : 'abort');
        if (policy === 'abort') {
          return {
            ok: false,
            traces,
            finalRows: poolRows,
            finalCodes: poolCodes,
            summary: `步骤「${st.name}」执行失败: ${errMsg}`,
            error: `步骤 #${i + 1}「${st.name}」报错: ${errMsg}`,
          };
        }
      }
    }

    const topPreview = poolRows
      .slice(0, 4)
      .map((r) => `${r.name}(${r.thscode})`)
      .join('、');
    const summary = hasInitializedPool
      ? `共完成 ${traces.length} 步流水线 · 最终产出 ${poolCodes.length} 只标的${topPreview ? ` (Top: ${topPreview})` : ''}`
      : traces.map((tr) => tr.detail).join(' → ');

    return {
      ok: true,
      traces,
      finalRows: poolRows,
      finalCodes: poolCodes,
      summary,
    };
  }

  async runTaskNow(id: string): Promise<AutomationTaskRecord[]> {
    const task = this.store.get().tasks.find((t) => t.id === id);
    if (!task) throw new Error('未找到该自动化任务');

    this.patchTask(id, {
      lastRunStatus: 'running',
      lastRunSummary: '正在按序执行多步骤自动化流水线...',
    });

    const steps = this.resolveSteps(task);
    const out = await this.executePipelineSteps(task.name, steps, { dryRun: false });

    this.patchTask(id, {
      lastRunAt: Date.now(),
      lastRunStatus: out.ok ? 'success' : 'error',
      lastRunSummary: out.summary,
      lastStepTraces: out.traces,
      lastMatchedCodes: out.finalCodes.slice(0, 100),
      nextRunAt: computeNextRunMs(task),
    });

    return this.emit();
  }
}
