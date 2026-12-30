import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BalanceSheetRow,
  CashFlowRow,
  IncomeStatementRow,
  KlineBar,
  SyncProgressEvent,
  SyncTaskKind,
} from '../../shared/types';
import { FdcDuckDB, toShanghaiMidnightMs } from '../db/duckdb-engine';
import { ThsAccountPool } from './account-pool';

const MAX_INCREMENTAL_LAG_TRADING_DAYS = 7;

async function runConcurrentPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let cursor = 0;
  const activeCount = Math.max(1, Math.min(concurrency, items.length));
  const runners = Array.from({ length: activeCount }, async () => {
    while (true) {
      if (signal?.aborted) throw new Error('同步任务已取消');
      const idx = cursor++;
      if (idx >= items.length) break;
      await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

function guessLatestReportPeriod(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  if (m >= 11) return `${y}-3`;
  if (m >= 9) return `${y}-2`;
  if (m >= 5) return `${y}-1`;
  return `${y - 1}-3`;
}

export class ThsSyncService {
  private db: FdcDuckDB;
  private pool: ThsAccountPool;
  private tempDir: string;
  private onProgress?: (evt: SyncProgressEvent) => void;
  private activeJob: { id: string; controller: AbortController; state: SyncProgressEvent } | null = null;

  constructor(
    db: FdcDuckDB,
    pool: ThsAccountPool,
    dataDir: string,
    onProgress?: (evt: SyncProgressEvent) => void,
  ) {
    this.db = db;
    this.pool = pool;
    this.tempDir = path.join(dataDir, 'tmp-dumps');
    fs.mkdirSync(this.tempDir, { recursive: true });
    this.onProgress = onProgress;
  }

  setProgressListener(listener: (evt: SyncProgressEvent) => void): void {
    this.onProgress = listener;
  }

  getActiveJob(): SyncProgressEvent | null {
    return this.activeJob?.state ?? null;
  }

  cancelActiveJob(): boolean {
    if (!this.activeJob) return false;
    this.activeJob.controller.abort();
    return true;
  }

  private emit(patch: Partial<SyncProgressEvent>, logLine?: string): void {
    if (!this.activeJob) return;
    const prev = this.activeJob.state;
    const logs = logLine
      ? [...prev.logs.slice(-79), `[${new Date().toLocaleTimeString('zh-CN')}] ${logLine}`]
      : prev.logs;
    const completed = patch.completedUnits ?? prev.completedUnits;
    const total = Math.max(1, patch.totalUnits ?? prev.totalUnits);
    const elapsedSec = Math.max(0.2, (Date.now() - prev.startedAt) / 1000);
    const next: SyncProgressEvent = {
      ...prev,
      ...patch,
      completedUnits: completed,
      totalUnits: total,
      percent: patch.percent ?? Math.min(100, Math.round((completed / total) * 100)),
      activeWorkers: this.pool.getSummary().activeInFlight,
      requestsPerSec: Number((completed / elapsedSec).toFixed(1)),
      logs,
    };
    this.activeJob.state = next;
    this.onProgress?.(next);
  }

  async startTask(
    kind: SyncTaskKind,
    options: { scope?: 'watchlist' | 'top200' | 'all'; thscode?: string; report?: string } = {},
  ): Promise<SyncProgressEvent> {
    if (this.activeJob && this.activeJob.state.status === 'running') {
      throw new Error(`当前已有采集任务「${this.activeJob.state.title}」正在运行，请等待完成或先取消。`);
    }

    const titles: Record<SyncTaskKind, string> = {
      universe: '同步全 A 股代码表 (Meta Tickers)',
      snapshots: '多账号并发刷新全市场实时行情、估值与竞价流通市值',
      auction_snapshot: '全市场集合竞价与流通市值专项并发快照',
      special_market_data: '同步全市场公开特色盘面数据 (涨跌停池/龙虎榜/热榜/异动)',
      ths_indices_sectors: '同步同花顺行业与概念指数目录、行情及成分股归属',
      auto_kline_sync: '智能日 K 自动同步 (<=7交易日增量 / >7交易日自动全量 + 复权因子)',
      market_dump_10d: '智能增量同步全市场近 10 交易日日 K (带断层自动补全保护)',
      market_dump_full: '全量构建全市场 10 年日 K 历史库 + 复权因子 (Parquet Dump)',
      adjustment_factors: '同步全市场除权除息复权事件库 (Parquet Dump)',
      financials_batch: '多账号并发采集财务三表与五维财务指标',
      single_stock_deep: `单股全维实时拉取 (${options.thscode ?? ''})`,
    };

    const jobId = crypto.randomUUID();
    const controller = new AbortController();
    const initial: SyncProgressEvent = {
      jobId,
      kind,
      title: titles[kind],
      status: 'running',
      completedUnits: 0,
      totalUnits: 1,
      percent: 0,
      activeWorkers: 0,
      requestsPerSec: 0,
      message: '正在准备账号池与并发调度器...',
      logs: [`[${new Date().toLocaleTimeString('zh-CN')}] 启动任务：${titles[kind]}`],
      startedAt: Date.now(),
    };
    this.activeJob = { id: jobId, controller, state: initial };
    this.onProgress?.(initial);

    const signal = controller.signal;
    try {
      switch (kind) {
        case 'universe':
          await this.runUniverseSync(signal);
          break;
        case 'snapshots':
          await this.runSnapshotsSync(signal);
          break;
        case 'auction_snapshot':
          await this.runAuctionSnapshotSync(signal);
          break;
        case 'special_market_data':
          await this.runSpecialMarketDataSync(signal);
          break;
        case 'ths_indices_sectors':
          await this.runThsIndicesSectorsSync(signal);
          break;
        case 'auto_kline_sync':
        case 'market_dump_10d':
          await this.runSmartKlineSync(false, signal);
          break;
        case 'market_dump_full':
          await this.runSmartKlineSync(true, signal);
          break;
        case 'adjustment_factors':
          await this.runAdjustmentFactorsOnlySync(signal);
          break;
        case 'financials_batch':
          await this.runFinancialsBatchSync(options.scope ?? 'watchlist', options.report, signal);
          break;
        case 'single_stock_deep':
          if (!options.thscode) throw new Error('缺少股票代码 thscode');
          await this.syncSingleStockDeep(options.thscode, signal);
          break;
      }

      await this.db.setMeta('is_demo_data', 'false');
      this.emit(
        {
          status: 'completed',
          percent: 100,
          message: '采集并入库完成',
          finishedAt: Date.now(),
        },
        `任务完成，总耗时 ${((Date.now() - initial.startedAt) / 1000).toFixed(1)}s`,
      );
      return this.activeJob.state;
    } catch (err) {
      const aborted = signal.aborted;
      const msg = err instanceof Error ? err.message : String(err);
      this.emit(
        {
          status: aborted ? 'cancelled' : 'failed',
          message: msg,
          finishedAt: Date.now(),
        },
        `${aborted ? '已取消' : '任务异常中断'}：${msg}`,
      );
      throw err;
    }
  }

  private async ensureUniverseReady(signal: AbortSignal): Promise<string[]> {
    const purged = await this.db.purgeDemoDataIfActive();
    if (purged) {
      this.emit({ message: '已清理初始演示样本，准备写入官方真实全量数据...' }, '已清理 30 只演示样本残留记录');
    }
    const stats = await this.db.getCoverageStats();
    if (stats.tickerCount < 100) {
      this.emit({ message: '首次同步全市场代码表...' }, '代码表不足，先同步官方全 A 代码表');
      await this.runUniverseSync(signal);
    }
    const { rows } = await this.db.queryRows<{ thscode: string }>(
      `SELECT thscode FROM tickers WHERE asset_type = 'a-share' ORDER BY thscode ASC`,
    );
    const allCodes = rows.map((r) => r.thscode);
    if (allCodes.length === 0) throw new Error('本地代码表为空，请先同步代码表');
    return allCodes;
  }

  private async runUniverseSync(signal: AbortSignal): Promise<void> {
    await this.db.purgeDemoDataIfActive();
    const pageSize = 2000;
    let offset = 0;
    let totalSaved = 0;
    let page = 0;

    while (true) {
      page++;
      this.emit(
        { message: `正在拉取 A 股代码表第 ${page} 页 (offset=${offset})...`, totalUnits: page + 1 },
      );
      const data = await this.pool.request<{
        timestamp: number;
        item: Array<{
          thscode: string;
          ticker: string;
          name: string;
          exchange: string | null;
          asset_type: string;
          currency: string;
          list_date: string | null;
        }>;
      }>('/api/meta/tickers/list', { asset_type: 'a-share', limit: pageSize, offset }, { signal });

      const items = data?.item ?? [];
      if (items.length > 0) {
        totalSaved += await this.db.upsertTickers(items);
      }
      this.emit(
        { completedUnits: page, message: `已累计入库 ${totalSaved} 只 A 股标的` },
        `第 ${page} 页获取 ${items.length} 条代码记录`,
      );
      if (items.length < pageSize) break;
      offset += pageSize;
    }

    // Sync official past-1Y trading calendar (zero parameters per official contract)
    try {
      const cal = await this.pool.request<{
        timestamp?: number;
        item?: Array<{ date_ms: number; date: string }>;
      }>('/api/a-share/calendar/trading-days', {}, { signal });
      if (cal?.item?.length) {
        await this.db.setMeta('trading_days_recent_1y', JSON.stringify(cal.item));
      }
    } catch {
      // Optional calendar enrichment
    }
  }

  private async runSnapshotsSync(signal: AbortSignal): Promise<void> {
    const allCodes = await this.ensureUniverseReady(signal);

    // Chunk by 100 codes (max limit for /valuations/snapshot, /prices/snapshot, and /auction/snapshot)
    const chunks = chunkArray(allCodes, 100);
    const totalUnits = chunks.length * 3;
    let completed = 0;
    const concurrency = this.pool.getRecommendedConcurrency();

    this.emit(
      {
        completedUnits: 0,
        totalUnits,
        message: `启动 ${concurrency} 并发通道采集 ${allCodes.length} 只股票行情、估值与竞价流通市值...`,
      },
      `共划分 ${chunks.length} 个分片（行情+估值+竞价市值共 ${totalUnits} 个请求单元），并发度=${concurrency}`,
    );

    await runConcurrentPool(
      chunks,
      concurrency,
      async (codes, idx) => {
        const joined = codes.join(',');
        // 1. Prices snapshot
        const priceData = await this.pool.request<{
          timestamp: number | null;
          item: Array<{
            thscode: string;
            ticker: string;
            last_price: number;
            price_change: number;
            price_change_ratio_pct: number;
            open_price: number;
            high_price: number;
            low_price: number;
            prev_price: number;
            volume: number;
            turnover: number;
          }>;
        }>('/api/a-share/prices/snapshot', { thscodes: joined }, { signal });

        if (priceData?.item?.length) {
          await this.db.upsertQuotesSnapshot(priceData.item, priceData.timestamp);
        }
        completed++;
        this.emit({
          completedUnits: completed,
          totalUnits,
          message: `已完成分片 #${idx + 1}/${chunks.length} 行情快照 (${completed}/${totalUnits})`,
        });

        // 2. Valuations snapshot (PE_TTM, PE_MRQ, PB_MRQ, PS_TTM, PCF_TTM)
        const valData = await this.pool.request<{
          timestamp: number | null;
          item: Array<{
            thscode: string;
            ticker: string;
            name: string | null;
            pe_ttm: number | null;
            pe_mrq: number | null;
            pb_mrq: number | null;
            ps_ttm: number | null;
            pcf_ttm: number | null;
          }>;
        }>('/api/a-share/valuations/snapshot', { thscodes: joined }, { signal });

        if (valData?.item?.length) {
          await this.db.upsertValuations(valData.item, valData.timestamp);
        }
        completed++;

        // 3. Public Call Auction snapshot (unlocks float_market_cap, real turnover_rate_pct & auction factors)
        try {
          const aucData = await this.pool.request<{
            timestamp: number | null;
            auction_phase?: string;
            item: Array<{
              thscode: string;
              auction_price: number | null;
              auction_pct: number | null;
              auction_volume: number | null;
              auction_amount: number | null;
              auction_unmatched: number | null;
              auction_turnover_pct: number | null;
              auction_yesterday_ratio_pct: number | null;
              auction_volume_ratio: number | null;
              pre_close_price: number | null;
              float_market_cap: number | null;
            }>;
          }>('/api/a-share/auction/snapshot', { thscodes: joined, stage: 'final' }, { signal });

          if (aucData?.item?.length) {
            await this.db.upsertAuctionSnapshots(
              aucData.item,
              aucData.auction_phase ?? 'final',
              aucData.timestamp,
            );
          }
        } catch {
          // Non-fatal outside auction readiness window
        }

        completed++;
        if (completed % 15 === 0 || completed === totalUnits) {
          this.emit(
            {
              completedUnits: completed,
              totalUnits,
              message: `并发入库进度 ${completed}/${totalUnits}`,
            },
            `已落盘 ${completed}/${totalUnits} 批次行情、估值与竞价流通市值`,
          );
        } else {
          this.emit({ completedUnits: completed, totalUnits });
        }
      },
      signal,
    );
  }

  private async runAuctionSnapshotSync(signal: AbortSignal): Promise<void> {
    const allCodes = await this.ensureUniverseReady(signal);
    const chunks = chunkArray(allCodes, 100);
    const totalUnits = chunks.length + 1;
    let completed = 0;
    const concurrency = this.pool.getRecommendedConcurrency();

    // Determine whether currently inside 09:15-09:26 Shanghai live auction window
    const shNow = new Date(Date.now() + 8 * 3600 * 1000);
    const hhmm = shNow.getUTCHours() * 100 + shNow.getUTCMinutes();
    const stage = hhmm >= 915 && hhmm < 926 ? 'live' : 'final';

    this.emit(
      {
        completedUnits: 0,
        totalUnits,
        message: `并发采集全市场 ${allCodes.length} 只股票集合竞价 (${stage}) 与流通市值...`,
      },
      `请求 /api/a-share/auction/snapshot (stage=${stage})，共 ${chunks.length} 批`,
    );

    await runConcurrentPool(
      chunks,
      concurrency,
      async (codes) => {
        const aucData = await this.pool.request<{
          timestamp: number | null;
          auction_phase?: string;
          item: Array<{
            thscode: string;
            auction_price: number | null;
            auction_pct: number | null;
            auction_volume: number | null;
            auction_amount: number | null;
            auction_unmatched: number | null;
            auction_turnover_pct: number | null;
            auction_yesterday_ratio_pct: number | null;
            auction_volume_ratio: number | null;
            pre_close_price: number | null;
            float_market_cap: number | null;
          }>;
        }>('/api/a-share/auction/snapshot', { thscodes: codes.join(','), stage }, { signal });

        if (aucData?.item?.length) {
          await this.db.upsertAuctionSnapshots(
            aucData.item,
            aucData.auction_phase ?? stage,
            aucData.timestamp,
          );
        }
        completed++;
        this.emit({
          completedUnits: completed,
          totalUnits,
          message: `集合竞价与流通市值入库进度 ${completed}/${totalUnits}`,
        });
      },
      signal,
    );

    try {
      const bench = await this.pool.request<Record<string, unknown>>(
        '/api/a-share/auction/short-term-benchmark',
        {},
        { signal },
      );
      if (bench) {
        await this.db.setMeta('latest_auction_benchmark', JSON.stringify(bench));
      }
    } catch {
      // ignore if today is non-trading day
    }
    completed++;
    this.emit({ completedUnits: totalUnits, totalUnits }, '已完成集合竞价快照与短线风向标基准同步');
  }

  /**
   * Synchronizes all public A-share special-data endpoints:
   * - limit-up-pool / limit-down-pool / limit-break-pool / limit-up-statistics / limit-up-ladder
   * - dragon-tiger-list (all + org)
   * - hot-stock-list + skyrocket-list
   * - abnormal-monitor-list + anomaly-analysis-list + auction-stock-opportunities
   */
  private async runSpecialMarketDataSync(signal: AbortSignal): Promise<void> {
    const totalUnits = 8;
    let completed = 0;

    // 1. Limit-Up / Limit-Down / Limit-Break Pools
    this.emit({ completedUnits: completed, totalUnits, message: '正在拉取涨停、跌停与炸板股票池...' });
    const limitRecords: Parameters<FdcDuckDB['replaceLimitPoolSnapshot']>[0] = [];
    let limitTs: number | null = null;

    const fetchPaginatedPool = async <T>(
      endpoint: string,
      sortField: string,
      mapper: (item: T) => void,
    ) => {
      for (let page = 1; page <= 5; page++) {
        try {
          const res = await this.pool.request<{
            timestamp?: number;
            pagination?: { pages?: number; page?: number; total?: number };
            item?: T[];
          }>(
            endpoint,
            { page, size: 200, sort_field: sortField, sort_dir: 'desc' },
            { signal },
          );
          if (res?.timestamp) limitTs = res.timestamp;
          const list = res?.item ?? [];
          for (const it of list) mapper(it);
          const totalPages = res?.pagination?.pages ?? 1;
          if (page >= totalPages || list.length < 200) break;
        } catch {
          break;
        }
      }
    };

    await fetchPaginatedPool<{
      thscode: string;
      continue_day_cnt?: number;
      continue_day_text?: string;
      seal_money?: number;
      max_seal_money?: number;
      limit_up_time?: string;
      limit_up_reason?: string | null;
    }>('/api/a-share/special-data/limit-up-pool', 'seal_money', (r) => {
      limitRecords.push({
        thscode: r.thscode,
        pool_status: 'limit_up',
        continue_day_cnt: r.continue_day_cnt ?? 1,
        continue_day_text: r.continue_day_text ?? null,
        seal_money: r.seal_money ?? null,
        max_seal_money: r.max_seal_money ?? null,
        limit_time: r.limit_up_time ?? null,
        limit_reason: r.limit_up_reason ?? null,
      });
    });
    completed++;
    this.emit({ completedUnits: completed, totalUnits });

    await fetchPaginatedPool<{
      thscode: string;
      last_limit_time?: string;
      turnover_ratio_pct?: number;
    }>('/api/a-share/special-data/limit-down-pool', 'last_limit_time', (r) => {
      limitRecords.push({
        thscode: r.thscode,
        pool_status: 'limit_down',
        continue_day_cnt: 0,
        limit_time: r.last_limit_time ?? null,
        turnover_ratio_pct: r.turnover_ratio_pct ?? null,
      });
    });

    await fetchPaginatedPool<{
      thscode: string;
      open_times?: number;
      turnover_ratio_pct?: number;
    }>('/api/a-share/special-data/limit-break-pool', 'open_times', (r) => {
      limitRecords.push({
        thscode: r.thscode,
        pool_status: 'limit_break',
        continue_day_cnt: 0,
        open_times: r.open_times ?? null,
        turnover_ratio_pct: r.turnover_ratio_pct ?? null,
      });
    });

    const savedLimitCnt = await this.db.replaceLimitPoolSnapshot(limitRecords, limitTs);
    completed += 2;
    this.emit(
      { completedUnits: completed, totalUnits, message: `涨跌停与炸板池已入库 (${savedLimitCnt} 只)` },
      `涨跌停/炸板池共入库 ${savedLimitCnt} 只股票`,
    );

    // 2. Limit-Up Statistics & 30-day Ladder
    try {
      const [statsRes, ladderRes] = await Promise.all([
        this.pool
          .request<Record<string, unknown>>('/api/a-share/special-data/limit-up-statistics', {}, { signal })
          .catch(() => null),
        this.pool
          .request<Record<string, unknown>>('/api/a-share/special-data/limit-up-ladder', {}, { signal })
          .catch(() => null),
      ]);
      if (statsRes) await this.db.setMeta('latest_limit_up_statistics', JSON.stringify(statsRes));
      if (ladderRes) await this.db.setMeta('latest_limit_up_ladder', JSON.stringify(ladderRes));
    } catch {
      // ignore optional summary error
    }
    completed++;
    this.emit({ completedUnits: completed, totalUnits, message: '正在同步公开龙虎榜席位与机构净买...' });

    // 3. Dragon-Tiger List (all + org)
    let savedLhbCnt = 0;
    try {
      const [lhbAll, lhbOrg] = await Promise.all([
        this.pool
          .request<{ timestamp?: number; trade_date?: string; stock_items?: any[] }>(
            '/api/a-share/special-data/dragon-tiger-list',
            { board_type: 'all' },
            { signal },
          )
          .catch(() => null),
        this.pool
          .request<{ timestamp?: number; trade_date?: string; stock_items?: any[] }>(
            '/api/a-share/special-data/dragon-tiger-list',
            { board_type: 'org' },
            { signal },
          )
          .catch(() => null),
      ]);
      const combined = [...(lhbAll?.stock_items ?? []), ...(lhbOrg?.stock_items ?? [])];
      const tradeDate = lhbAll?.trade_date ?? lhbOrg?.trade_date ?? null;
      savedLhbCnt = await this.db.upsertDragonTigerItems(
        tradeDate,
        combined,
        lhbAll?.timestamp ?? lhbOrg?.timestamp ?? Date.now(),
        true,
      );
    } catch {
      // ignore
    }
    completed += 2;
    this.emit(
      { completedUnits: completed, totalUnits, message: '正在同步同花顺热股榜与热度飙升榜...' },
      `龙虎榜及机构席位净买已入库 ${savedLhbCnt} 只股票`,
    );

    // 4. Hot Stock List & Skyrocket List
    let savedHotCnt = 0;
    try {
      const [hotRes, skyRes] = await Promise.all([
        this.pool
          .request<{ timestamp?: number; item?: any[] }>(
            '/api/a-share/special-data/hot-stock-list',
            { period: 'day', limit: 100 },
            { signal },
          )
          .catch(() => null),
        this.pool
          .request<{ timestamp?: number; item?: any[] }>(
            '/api/a-share/special-data/skyrocket-list',
            { period: 'day', limit: 100 },
            { signal },
          )
          .catch(() => null),
      ]);
      savedHotCnt = await this.db.replaceHotRankSnapshot(
        hotRes?.item ?? [],
        skyRes?.item ?? [],
        hotRes?.timestamp ?? skyRes?.timestamp ?? Date.now(),
      );
    } catch {
      // ignore
    }
    completed++;
    this.emit(
      { completedUnits: completed, totalUnits, message: '正在同步盘面异动监控与竞价机会池...' },
      `同花顺热股榜与飙升榜已入库 ${savedHotCnt} 只股票`,
    );

    // 5. Abnormal Monitor, Anomaly Analysis & Auction Opportunities
    const anomalyRows: Parameters<FdcDuckDB['upsertStockAnomalies']>[0] = [];
    const [abnMonitor, anomList, aucOpp] = await Promise.all([
      this.pool
        .request<{ item?: Array<{ thscode: string | null; monitor_type?: number; monitor_label?: string }> }>(
          '/api/a-share/special-data/abnormal-monitor-list',
          { state: 'current', page: 1, size: 30 },
          { signal },
        )
        .catch(() => null),
      this.pool
        .request<{ item?: Array<{ thscode: string; tag_name?: string; analysis_content?: string }> }>(
          '/api/a-share/special-data/anomaly-analysis-list',
          {},
          { signal },
        )
        .catch(() => null),
      this.pool
        .request<{
          item?: Array<{ thscode: string; warn_name?: string | null; bid_change_ratio?: number | null }>;
        }>(
          '/api/a-share/special-data/auction-stock-opportunities',
          { page: 1, size: 20, exclude_st: true },
          { signal },
        )
        .catch(() => null),
    ]);

    for (const r of abnMonitor?.item ?? []) {
      if (r.thscode) {
        anomalyRows.push({
          thscode: r.thscode,
          abnormal_monitor_type: r.monitor_type ?? null,
          abnormal_monitor_label: r.monitor_label ?? null,
        });
      }
    }
    for (const r of anomList?.item ?? []) {
      if (r.thscode) {
        anomalyRows.push({
          thscode: r.thscode,
          anomaly_tag: r.tag_name ?? null,
          anomaly_reason: r.analysis_content ?? null,
        });
      }
    }
    for (const r of aucOpp?.item ?? []) {
      if (r.thscode) {
        anomalyRows.push({
          thscode: r.thscode,
          auction_warn_name: r.warn_name ?? null,
          auction_bid_change_pct:
            typeof r.bid_change_ratio === 'number' ? r.bid_change_ratio * 100.0 : null,
        });
      }
    }
    const savedAnomCnt = await this.db.upsertStockAnomalies(anomalyRows, Date.now(), true);
    completed = totalUnits;
    this.emit(
      { completedUnits: totalUnits, totalUnits, message: '公开特色数据全部同步完成' },
      `异动监控与竞价异动机会已入库 ${savedAnomCnt} 只股票`,
    );
  }

  /**
   * Synchronizes public Tonghuashun Indices (/api/a-share-index/*):
   * - Industry, Concept, Region, and Featured index catalogs
   * - Batch latest index quotes (/api/a-share-index/prices/snapshot)
   * - Constituents for all Industry indices (/api/a-share-index/constituents/ths-stock-list)
   *   which maps all A-share stocks to their official industry & industry daily return!
   */
  private async runThsIndicesSectorsSync(signal: AbortSignal): Promise<void> {
    await this.ensureUniverseReady(signal);

    const tags = ['industry', 'cn_concept', 'region', 'tszs'] as const;
    const allIndices: Array<{ thscode: string; name: string; tag: string }> = [
      { thscode: '000001.SH', name: '上证指数', tag: 'benchmark' },
      { thscode: '399001.SZ', name: '深证成指', tag: 'benchmark' },
      { thscode: '399006.SZ', name: '创业板指', tag: 'benchmark' },
      { thscode: '000300.SH', name: '沪深300', tag: 'benchmark' },
      { thscode: '000905.SH', name: '中证500', tag: 'benchmark' },
      { thscode: '000852.SH', name: '中证1000', tag: 'benchmark' },
    ];
    await this.db.upsertThsIndices(
      allIndices.map((x) => ({ thscode: x.thscode, name: x.name })),
      'benchmark',
    );

    this.emit({ completedUnits: 0, totalUnits: 10, message: '正在拉取同花顺行业与概念指数目录...' });
    for (const tag of tags) {
      const cat = await this.pool.request<{
        timestamp?: number;
        item?: Array<{ thscode: string; name: string }>;
      }>('/api/a-share-index/catalog/ths-index-list', { tag }, { signal });
      const list = cat?.item ?? [];
      if (list.length > 0) {
        await this.db.upsertThsIndices(list, tag, cat?.timestamp);
        for (const item of list) {
          allIndices.push({ thscode: item.thscode, name: item.name, tag });
        }
      }
    }

    const industryIndices = allIndices.filter((x) => x.tag === 'industry');
    const quoteChunks = chunkArray(
      Array.from(new Set(allIndices.map((x) => x.thscode.toUpperCase()))),
      80,
    );
    const totalUnits = quoteChunks.length + industryIndices.length;
    let completed = 0;
    const concurrency = this.pool.getRecommendedConcurrency();

    this.emit(
      {
        completedUnits: 0,
        totalUnits: Math.max(1, totalUnits),
        message: `并发刷新 ${allIndices.length} 个指数行情与 ${industryIndices.length} 个行业板块成分股映射...`,
      },
      `已加载指数目录 ${allIndices.length} 个（其中同花顺行业板块 ${industryIndices.length} 个）`,
    );

    // 1. Batch index quotes
    await runConcurrentPool(
      quoteChunks,
      concurrency,
      async (codes) => {
        try {
          const snap = await this.pool.request<{
            timestamp?: number;
            item?: Array<{
              thscode: string;
              last_price: number;
              price_change: number;
              price_change_ratio_pct: number;
              volume: number;
              turnover: number;
            }>;
          }>('/api/a-share-index/prices/snapshot', { thscodes: codes.join(',') }, { signal });
          if (snap?.item?.length) {
            await this.db.upsertThsIndexQuotes(snap.item, snap.timestamp);
          }
        } catch {
          // ignore unsupported code batch edge case
        }
        completed++;
        this.emit({ completedUnits: completed, totalUnits });
      },
      signal,
    );

    // 2. Industry index constituents -> maps stocks to official industry & industry_change_pct
    let mappedMembers = 0;
    await runConcurrentPool(
      industryIndices,
      concurrency,
      async (ind) => {
        try {
          const members = await this.pool.request<{
            item?: Array<{ thscode: string; ticker: string; name: string }>;
          }>('/api/a-share-index/constituents/ths-stock-list', { thscode: ind.thscode }, { signal });
          if (members?.item?.length) {
            mappedMembers += await this.db.replaceThsIndexConstituents(
              ind.thscode,
              ind.name,
              'industry',
              members.item,
            );
          }
        } catch {
          // keep going on partial constituent errors
        }
        completed++;
        if (completed % 15 === 0 || completed === totalUnits) {
          this.emit(
            {
              completedUnits: completed,
              totalUnits,
              message: `行业成分股归属同步进度 ${completed}/${totalUnits}`,
            },
            `已关联 ${mappedMembers} 条行业成分股归属记录`,
          );
        } else {
          this.emit({ completedUnits: completed, totalUnits });
        }
      },
      signal,
    );
  }

  /**
   * Official marketdb-compatible smart K-line & adjustment-factors sync:
   * - Purges synthetic demo data on first real sync
   * - Ensures full A-share universe symbol table exists
   * - Checks trading-day calendar lag & local stock coverage:
   *   * Force full OR empty OR <1000 stocks OR mixed-adjusted legacy rows OR lag > 7 trading days -> FULL 10Y daily-k
   *   * Otherwise -> INCREMENTAL daily-k-10d, with strict window overlap check (if a gap is detected between
   *     local MAX(date_ms) and 10d Parquet MIN(date_ms), seamlessly escalates to FULL 10Y daily-k!)
   * - Refreshes full adjustment-factors Parquet dump on every run so forward-adjusted (qfq) K-lines & MAs never drift.
   */
  private async runSmartKlineSync(forceFull: boolean, signal: AbortSignal): Promise<void> {
    await this.ensureUniverseReady(signal);
    const statsBefore = await this.db.getCoverageStats();
    const localMaxMs = statsBefore.latestBarDateMs !== null
      ? toShanghaiMidnightMs(statsBefore.latestBarDateMs)
      : null;

    let useFull = forceFull;
    let decisionReason = forceFull ? '用户指定 10 年全量重建' : '';

    // Query official past-1Y trading calendar to measure exact trading-day lag
    const cal = await this.pool
      .request<{ timestamp?: number; item?: Array<{ date_ms: number; date: string }> }>(
        '/api/a-share/calendar/trading-days',
        {},
        { signal },
      )
      .catch(() => null);

    if (cal?.item?.length) {
      await this.db.setMeta('trading_days_recent_1y', JSON.stringify(cal.item));
    }

    if (!useFull) {
      if (localMaxMs === null || statsBefore.dailyBarCount === 0) {
        useFull = true;
        decisionReason = '本地日 K 数仓为空，自动执行 10 年全量建库';
      } else if (statsBefore.dailyBarStocks < 1000) {
        useFull = true;
        decisionReason = `本地日 K 仅覆盖 ${statsBefore.dailyBarStocks} 只股票（不足全市场），自动升级为 10 年全量同步`;
      } else if (statsBefore.mixedAdjustBarCount > 0) {
        useFull = true;
        decisionReason = `检测到 ${statsBefore.mixedAdjustBarCount} 条历史混杂复权记录，自动执行 10 年全量标准化修复`;
      } else if (cal?.item?.length) {
        // Count completed trading days strictly after localMaxMs (excluding today if before 16:30 Shanghai when dump may not have today yet)
        const shNow = new Date(Date.now() + 8 * 3600 * 1000);
        const todayMidnightMs = toShanghaiMidnightMs(Date.now());
        const beforeNightlyDump = shNow.getUTCHours() < 17;
        const lagDays = cal.item.filter((d) => {
          const dMs = toShanghaiMidnightMs(d.date_ms);
          if (beforeNightlyDump && dMs >= todayMidnightMs) return false;
          return dMs > localMaxMs;
        }).length;

        if (lagDays > MAX_INCREMENTAL_LAG_TRADING_DAYS) {
          useFull = true;
          decisionReason = `本地日 K 落后 ${lagDays} 个交易日（超过官方 10 日增量包安全重叠阈值 7 日），自动升级为 10 年全量同步以防断层`;
        } else {
          decisionReason = `本地日 K 仅落后 ${lagDays} 个交易日（<=7 日），执行 10 日增量无缝合并`;
        }
      } else {
        const calendarLagDays = Math.floor((toShanghaiMidnightMs(Date.now()) - localMaxMs) / 86_400_000);
        if (calendarLagDays > 11) {
          useFull = true;
          decisionReason = `本地最新日 K 距今已 ${calendarLagDays} 个自然日，自动升级为 10 年全量同步以防中间年份/月份缺失`;
        } else {
          decisionReason = '执行 10 日增量 Parquet 同步（含窗口重叠校验）';
        }
      }
    }

    this.emit(
      { completedUnits: 3, totalUnits: 100, percent: 3, message: decisionReason },
      `[同步决策] ${decisionReason}`,
    );

    const downloadParquetToTemp = async (
      dumpType: 'daily-k' | 'daily-k-10d' | 'adjustment-factors',
      pctStart: number,
      pctSpan: number,
    ): Promise<string> => {
      const file = path.join(this.tempDir, `${dumpType}-${Date.now()}.parquet`);
      this.emit(
        {
          completedUnits: pctStart,
          totalUnits: 100,
          percent: pctStart,
          message: `正在签发 ${dumpType} 预签名 Parquet 下载链接...`,
        },
        `请求 /api/dump/market-dumps/${dumpType}/download-url`,
      );
      let lastMb = -1;
      await this.pool.downloadMarketDumpParquet(
        dumpType,
        file,
        (downloaded, total) => {
          const mb = Math.floor(downloaded / (1024 * 1024));
          const pct = total
            ? Math.min(pctStart + pctSpan, pctStart + Math.round((downloaded / total) * pctSpan))
            : pctStart + Math.round(pctSpan * 0.6);
          if (mb !== lastMb) {
            lastMb = mb;
            const totalText = total ? ` / ${(total / 1048576).toFixed(1)} MB` : '';
            this.emit({
              completedUnits: pct,
              totalUnits: 100,
              percent: pct,
              message: `正在流式下载 ${dumpType} (${(downloaded / 1048576).toFixed(1)} MB${totalText})...`,
            });
          }
        },
        signal,
      );
      return file;
    };

    const cleanupFile = (f: string | null) => {
      if (!f) return;
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore cleanup error
      }
    };

    let klineTmp: string | null = null;
    let adjTmp: string | null = null;
    try {
      if (!useFull) {
        klineTmp = await downloadParquetToTemp('daily-k-10d', 5, 45);
        const win = await this.db.inspectParquetDailyWindow(klineTmp);
        // Zero-gap mathematical guarantee: localMaxMs MUST overlap or touch 10d Parquet's minDateMs!
        if (localMaxMs !== null && win.minDateMs !== null && localMaxMs < win.minDateMs) {
          const localStr = new Date(localMaxMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
          const minStr = new Date(win.minDateMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
          this.emit(
            {
              completedUnits: 52,
              totalUnits: 100,
              percent: 52,
              message: `检测到断层 (${localStr} < 增量包起点 ${minStr})，自动升级下载 10 年全量日 K...`,
            },
            `检测到本地最新日 K (${localStr}) 与 10 日增量包起点 (${minStr}) 之间存在缺失窗口，自动切换全量 daily-k 消除断层！`,
          );
          cleanupFile(klineTmp);
          klineTmp = null;
          useFull = true;
        } else {
          this.emit(
            { completedUnits: 55, totalUnits: 100, percent: 55, message: '正在合并 10 日增量日 K 至本地 DuckDB...' },
            `10 日增量窗口校验通过，开始入库 ${win.rowCount.toLocaleString()} 行日 K`,
          );
          const rows = await this.db.ingestParquetDailyBars(klineTmp, 'incremental');
          this.emit(
            { completedUnits: 70, totalUnits: 100, percent: 70 },
            `成功增量合并 ${rows.toLocaleString()} 行日 K 线`,
          );
        }
      }

      if (useFull) {
        klineTmp = await downloadParquetToTemp('daily-k', 8, 55);
        this.emit(
          { completedUnits: 66, totalUnits: 100, percent: 66, message: '全量 Parquet 下载完成，正在高速标准化写入 DuckDB...' },
          '开始执行 DuckDB read_parquet() 全量 10 年日 K 覆盖校准入库',
        );
        const rows = await this.db.ingestParquetDailyBars(klineTmp, 'full');
        this.emit(
          { completedUnits: 76, totalUnits: 100, percent: 76 },
          `成功入库 ${rows.toLocaleString()} 行全市场 10 年未复权标准日 K 线`,
        );
      }

      cleanupFile(klineTmp);
      klineTmp = null;

      // Always keep adjustment-factors in sync alongside K-line updates (official marketdb auto_sync design)
      try {
        adjTmp = await downloadParquetToTemp('adjustment-factors', 78, 10);
        const adjRows = await this.db.ingestParquetAdjustmentFactors(adjTmp);
        this.emit(
          { completedUnits: 90, totalUnits: 100, percent: 90, message: `已同步 ${adjRows.toLocaleString()} 条除权除息复权事件` },
          `已同步更新 ${adjRows.toLocaleString()} 条全市场除权除息复权事件`,
        );
      } catch (adjErr) {
        this.emit(
          { completedUnits: 90, totalUnits: 100, percent: 90 },
          `复权事件增量刷新跳过（保留已有复权库）：${adjErr instanceof Error ? adjErr.message : String(adjErr)}`,
        );
      }

      this.emit(
        {
          completedUnits: 93,
          totalUnits: 100,
          percent: 93,
          message: '正在基于前复权序列向量化重算全市场均线、多周期 VWAP、RSI/CMF 与动量因子...',
        },
        '开始基于前复权日 K 重算全市场多周期 VWAP、MA5~250、RSI/MFI/CMF 与风险因子',
      );
      await this.db.recomputeTechnicalFactors();
    } finally {
      cleanupFile(klineTmp);
      cleanupFile(adjTmp);
    }
  }

  private async runAdjustmentFactorsOnlySync(signal: AbortSignal): Promise<void> {
    await this.db.purgeDemoDataIfActive();
    const tmpFile = path.join(this.tempDir, `adjustment-factors-${Date.now()}.parquet`);
    this.emit(
      { completedUnits: 5, totalUnits: 100, percent: 5, message: '正在签发复权事件 Parquet 链接...' },
      '请求 /api/dump/market-dumps/adjustment-factors/download-url',
    );
    try {
      await this.pool.downloadMarketDumpParquet(
        'adjustment-factors',
        tmpFile,
        (downloaded, total) => {
          const pct = total ? Math.min(75, 5 + Math.round((downloaded / total) * 70)) : 50;
          this.emit({
            completedUnits: pct,
            totalUnits: 100,
            percent: pct,
            message: `正在流式下载复权事件 Parquet (${(downloaded / 1048576).toFixed(1)} MB)...`,
          });
        },
        signal,
      );
      const rows = await this.db.ingestParquetAdjustmentFactors(tmpFile);
      this.emit(
        { completedUnits: 90, totalUnits: 100, percent: 90, message: '正在重算前复权技术指标...' },
        `成功入库 ${rows.toLocaleString()} 条除权除息复权事件，开始重算前复权技术因子`,
      );
      await this.db.recomputeTechnicalFactors();
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // ignore
      }
    }
  }

  private async runFinancialsBatchSync(
    scope: 'watchlist' | 'top200' | 'all',
    reportPeriod: string | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    let sql = `SELECT thscode FROM tickers WHERE asset_type = 'a-share'`;
    if (scope === 'watchlist') {
      sql = `SELECT thscode FROM watchlist`;
    } else if (scope === 'top200') {
      sql = `SELECT t.thscode FROM tickers t LEFT JOIN quotes_snapshot q ON t.thscode = q.thscode ORDER BY COALESCE(q.turnover, 0) DESC LIMIT 200`;
    }
    const { rows } = await this.db.queryRows<{ thscode: string }>(sql);
    const codes = rows.map((r) => r.thscode);
    if (codes.length === 0) {
      throw new Error(
        scope === 'watchlist'
          ? '自选股池为空，请先添加自选股或选择「成交额前 200 活跃股」范围。'
          : '本地代码表为空，请先同步代码表。',
      );
    }

    const report = reportPeriod || guessLatestReportPeriod();
    // Batch statements accept up to 10 thscodes per request
    const batches = chunkArray(codes, 10);
    const totalUnits = batches.length * 3 + codes.length;
    let completed = 0;
    const concurrency = this.pool.getRecommendedConcurrency();

    this.emit(
      {
        completedUnits: 0,
        totalUnits,
        message: `并发采集 ${codes.length} 只股票三大财务报表与 ${report} 五维财务指标...`,
      },
      `目标股票 ${codes.length} 只，三表批量请求 ${batches.length * 3} 次 + 指标请求 ${codes.length} 次，并发度=${concurrency}`,
    );

    // 1. Batch Income / Balance / Cashflow statements (10 codes per call)
    await runConcurrentPool(
      batches,
      concurrency,
      async (batchCodes) => {
        const joined = batchCodes.join(',');

        const incData = await this.pool.request<{
          item: Array<{ thscode: string; item: Array<IncomeStatementRow & { report_date_ms?: number }> }>;
        }>('/api/a-share/financials/income-statements-batch', { thscodes: joined, period: 'quarterly', limit: 6 }, { signal });
        const flatInc = (incData?.item ?? []).flatMap((g) =>
          (g.item ?? []).map((r) => ({ ...r, thscode: g.thscode, period: 'quarterly' })),
        );
        if (flatInc.length) await this.db.upsertIncomeStatements(flatInc);
        completed++;
        this.emit({ completedUnits: completed, totalUnits });

        const balData = await this.pool.request<{
          item: Array<{ thscode: string; item: Array<BalanceSheetRow & { report_date_ms?: number }> }>;
        }>('/api/a-share/financials/balance-sheets-batch', { thscodes: joined, period: 'quarterly', limit: 6 }, { signal });
        const flatBal = (balData?.item ?? []).flatMap((g) =>
          (g.item ?? []).map((r) => ({ ...r, thscode: g.thscode, period: 'quarterly' })),
        );
        if (flatBal.length) await this.db.upsertBalanceSheets(flatBal);
        completed++;
        this.emit({ completedUnits: completed, totalUnits });

        const cfData = await this.pool.request<{
          item: Array<{ thscode: string; item: Array<CashFlowRow & { report_date_ms?: number }> }>;
        }>('/api/a-share/financials/cash-flow-statements-batch', { thscodes: joined, period: 'quarterly', limit: 6 }, { signal });
        const flatCf = (cfData?.item ?? []).flatMap((g) =>
          (g.item ?? []).map((r) => ({ ...r, thscode: g.thscode, period: 'quarterly' })),
        );
        if (flatCf.length) await this.db.upsertCashFlows(flatCf);
        completed++;
        this.emit({
          completedUnits: completed,
          totalUnits,
          message: `三表批量拉取中 (${completed}/${totalUnits})...`,
        });
      },
      signal,
    );

    // 2. Five-ability Financial Indicators per stock
    await runConcurrentPool(
      codes,
      concurrency,
      async (code) => {
        try {
          const indData = await this.pool.request<{
            thscode: string;
            report: string;
            abilities: Array<{ ability: string; indicators: Array<{ index_id: string; value: string | null }> }>;
          }>('/api/a-share/financials/indicators', { thscode: code, report }, { signal });
          if (indData?.abilities?.length) {
            await this.db.upsertFinancialIndicators(code, indData.report || report, indData.abilities);
          }
        } catch {
          const [yrStr, qStr] = report.split('-');
          const yr = Number(yrStr);
          const q = Number(qStr);
          const prevReport = q > 1 ? `${yr}-${q - 1}` : `${yr - 1}-4`;
          try {
            const fallbackData = await this.pool.request<{
              thscode: string;
              report: string;
              abilities: Array<{ ability: string; indicators: Array<{ index_id: string; value: string | null }> }>;
            }>('/api/a-share/financials/indicators', { thscode: code, report: prevReport }, { signal });
            if (fallbackData?.abilities?.length) {
              await this.db.upsertFinancialIndicators(
                code,
                fallbackData.report || prevReport,
                fallbackData.abilities,
              );
            }
          } catch {
            // Keep going cleanly for undisclosed stocks
          }
        }
        completed++;
        if (completed % 10 === 0 || completed === totalUnits) {
          this.emit(
            {
              completedUnits: completed,
              totalUnits,
              message: `财务指标采集进度 ${completed}/${totalUnits}`,
            },
            `已完成 ${completed}/${totalUnits} 财务采集单元`,
          );
        } else {
          this.emit({ completedUnits: completed, totalUnits });
        }
      },
      signal,
    );
  }

  /**
   * Instant live deep sync for a single stock across Quote + Valuation + Auction/MarketCap +
   * Full/Incremental Unadjusted Daily K + Corporate Action Adjustment Events +
   * 3 Statements + 24 Indicators + Institution Dragon-Tiger + Anomaly Analysis.
   */
  async syncSingleStockDeep(thscode: string, signal?: AbortSignal): Promise<void> {
    const cleanCode = thscode.trim().toUpperCase();
    const endMs = Date.now();

    // Check existing unadjusted history for this stock:
    // If complete and free of mixed 'forward' rows, fetch incremental tail with 10-day overlap;
    // otherwise fetch full 10-year unadjusted history (3640 days <= 10Y API limit) to repair any missing years!
    const existingRes = await this.db.queryRows<{
      cnt: number;
      max_ms: number | null;
      mixed_cnt: number;
    }>(`
      SELECT
        CAST(COUNT(*) AS DOUBLE) AS cnt,
        CAST(MAX(date_ms) AS DOUBLE) AS max_ms,
        CAST(SUM(CASE WHEN COALESCE(adjusted, 'none') <> 'none' THEN 1 ELSE 0 END) AS DOUBLE) AS mixed_cnt
      FROM daily_bars
      WHERE thscode = '${cleanCode.replace(/'/g, "''")}'
    `);
    const exRow = existingRes.rows[0];
    const hasCleanHistory =
      Number(exRow?.cnt ?? 0) >= 240 &&
      Number(exRow?.mixed_cnt ?? 0) === 0 &&
      exRow?.max_ms !== null &&
      exRow?.max_ms !== undefined &&
      endMs - Number(exRow.max_ms) < 365 * 86_400_000;

    const startMs = hasCleanHistory
      ? Math.max(0, Number(exRow!.max_ms) - 10 * 86_400_000)
      : endMs - 3640 * 86_400_000;
    const report = guessLatestReportPeriod();

    const [quoteRes, valRes, aucRes, klineRes, adjRes, incQ, incA, balQ, cfQ, lhbInstRes, anomRes] =
      await Promise.all([
        this.pool.request<{ timestamp: number | null; item: any[] }>(
          '/api/a-share/prices/snapshot',
          { thscodes: cleanCode },
          { signal },
        ),
        this.pool.request<{ timestamp: number | null; item: any[] }>(
          '/api/a-share/valuations/snapshot',
          { thscodes: cleanCode },
          { signal },
        ),
        this.pool
          .request<{ timestamp: number | null; auction_phase?: string; item: any[] }>(
            '/api/a-share/auction/snapshot',
            { thscodes: cleanCode, stage: 'final' },
            { signal },
          )
          .catch(() => null),
        // Always pull raw unadjusted ('none') bars so daily_bars stays 100% consistent with Market Dumps!
        this.pool.request<{ item: Array<{ thscode: string; item: KlineBar[] }> }>(
          '/api/a-share/prices/historical-batch',
          { thscodes: cleanCode, interval: '1d', start: startMs, end: endMs, adjust: 'none' },
          { signal },
        ),
        this.pool
          .request<{
            item?: Array<{
              ex_date_ms: number;
              dividend_per_share?: number | null;
              per_share_bonus?: number | null;
              allotment_ratio?: number | null;
              allotment_price?: number | null;
            }>;
          }>('/api/a-share/corporate-actions/adjustment-factors', { thscode: cleanCode }, { signal })
          .catch(() => null),
        this.pool.request<{ item: any[] }>(
          '/api/a-share/financials/income-statements',
          { thscode: cleanCode, period: 'quarterly', limit: 8 },
          { signal },
        ),
        this.pool.request<{ item: any[] }>(
          '/api/a-share/financials/income-statements',
          { thscode: cleanCode, period: 'annual', limit: 5 },
          { signal },
        ),
        this.pool.request<{ item: any[] }>(
          '/api/a-share/financials/balance-sheets',
          { thscode: cleanCode, period: 'quarterly', limit: 8 },
          { signal },
        ),
        this.pool.request<{ item: any[] }>(
          '/api/a-share/financials/cash-flow-statements',
          { thscode: cleanCode, period: 'quarterly', limit: 8 },
          { signal },
        ),
        this.pool
          .request<{
            trade_date?: string;
            item?: Array<{
              range_days?: number;
              org_buy_value?: number | null;
              org_sell_value?: number | null;
              org_net_value?: number | null;
              org_buy_num?: number | null;
              org_sell_num?: number | null;
              org_net_rate?: number | null;
            }>;
          }>('/api/a-share/special-data/dragon-tiger-stock-institution', { thscode: cleanCode }, { signal })
          .catch(() => null),
        this.pool
          .request<{
            item?: Array<{ thscode: string; tag_name?: string; analysis_content?: string }>;
          }>('/api/a-share/special-data/anomaly-analysis-stock', { thscodes: cleanCode }, { signal })
          .catch(() => null),
      ]);

    if (quoteRes?.item?.length) await this.db.upsertQuotesSnapshot(quoteRes.item, quoteRes.timestamp);
    if (valRes?.item?.length) await this.db.upsertValuations(valRes.item, valRes.timestamp);
    if (aucRes?.item?.length) {
      await this.db.upsertAuctionSnapshots(
        aucRes.item,
        aucRes.auction_phase ?? 'final',
        aucRes.timestamp,
      );
    }
    if (adjRes?.item) {
      await this.db.upsertStockAdjustmentFactors(cleanCode, adjRes.item);
    }

    const klineGroup = klineRes?.item?.find((g) => g.thscode.toUpperCase() === cleanCode);
    if (klineGroup?.item?.length) {
      if (!hasCleanHistory) {
        await this.db.exec(
          `DELETE FROM daily_bars WHERE thscode = '${cleanCode.replace(/'/g, "''")}';`,
        );
      }
      await this.db.upsertDailyBars(cleanCode, klineGroup.item, 'none');
      await this.db.recomputeTechnicalFactors();
    }

    if (incQ?.item?.length) {
      await this.db.upsertIncomeStatements(incQ.item.map((r) => ({ ...r, thscode: cleanCode, period: 'quarterly' })));
    }
    if (incA?.item?.length) {
      await this.db.upsertIncomeStatements(incA.item.map((r) => ({ ...r, thscode: cleanCode, period: 'annual' })));
    }
    if (balQ?.item?.length) {
      await this.db.upsertBalanceSheets(balQ.item.map((r) => ({ ...r, thscode: cleanCode, period: 'quarterly' })));
    }
    if (cfQ?.item?.length) {
      await this.db.upsertCashFlows(cfQ.item.map((r) => ({ ...r, thscode: cleanCode, period: 'quarterly' })));
    }

    if (lhbInstRes?.item?.length) {
      const preferred =
        lhbInstRes.item.find((x) => x.range_days === 1) ?? lhbInstRes.item[0];
      await this.db.upsertDragonTigerItems(lhbInstRes.trade_date ?? null, [
        {
          thscode: cleanCode,
          org_net_value: preferred.org_net_value ?? null,
          org_net_rate: preferred.org_net_rate ?? null,
          org_buy_num: preferred.org_buy_num ?? null,
          org_sell_num: preferred.org_sell_num ?? null,
          range_days: preferred.range_days ?? 1,
        },
      ]);
    }

    if (anomRes?.item?.length) {
      await this.db.upsertStockAnomalies(
        anomRes.item.map((x) => ({
          thscode: x.thscode || cleanCode,
          anomaly_tag: x.tag_name ?? null,
          anomaly_reason: x.analysis_content ?? null,
        })),
      );
    }

    const [yrStr, qStr] = report.split('-');
    const prevReport = Number(qStr) > 1 ? `${yrStr}-${Number(qStr) - 1}` : `${Number(yrStr) - 1}-4`;
    for (const candidateReport of [report, prevReport]) {
      try {
        const ind = await this.pool.request<{
          report: string;
          abilities: Array<{ ability: string; indicators: Array<{ index_id: string; value: string | null }> }>;
        }>('/api/a-share/financials/indicators', { thscode: cleanCode, report: candidateReport }, { signal });
        if (ind?.abilities?.length) {
          await this.db.upsertFinancialIndicators(cleanCode, ind.report || candidateReport, ind.abilities);
          break;
        }
      } catch {
        // try next fallback quarter
      }
    }
  }
}
