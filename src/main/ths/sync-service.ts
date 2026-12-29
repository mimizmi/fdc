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
import { FdcDuckDB } from '../db/duckdb-engine';
import { ThsAccountPool } from './account-pool';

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
      snapshots: '多账号并发刷新全市场实时行情与估值快照',
      market_dump_10d: '极速增量同步全市场近 10 交易日日 K (Parquet Dump)',
      market_dump_full: '全量构建全市场 10 年日 K 历史库 (Parquet Dump)',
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
        case 'market_dump_10d':
          await this.runMarketDumpSync('daily-k-10d', signal);
          break;
        case 'market_dump_full':
          await this.runMarketDumpSync('daily-k', signal);
          break;
        case 'adjustment_factors':
          await this.runMarketDumpSync('adjustment-factors', signal);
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
        `任务圆满完成，总耗时 ${((Date.now() - initial.startedAt) / 1000).toFixed(1)}s`,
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

  private async runUniverseSync(signal: AbortSignal): Promise<void> {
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
  }

  private async runSnapshotsSync(signal: AbortSignal): Promise<void> {
    // Ensure ticker universe exists first
    const stats = await this.db.getCoverageStats();
    if (stats.tickerCount < 100 || stats.isDemoData) {
      this.emit({ message: '首次同步全市场代码表...' }, '代码表不足或处于演示样本状态，先同步官方全 A 代码表');
      await this.runUniverseSync(signal);
    }

    const { rows } = await this.db.queryRows<{ thscode: string }>(
      `SELECT thscode FROM tickers WHERE asset_type = 'a-share' ORDER BY thscode ASC`,
    );
    const allCodes = rows.map((r) => r.thscode);
    if (allCodes.length === 0) throw new Error('本地代码表为空，请先同步代码表');

    // Chunk by 100 codes (max limit for /api/a-share/valuations/snapshot and batch /prices/snapshot)
    const chunks = chunkArray(allCodes, 100);
    const totalUnits = chunks.length * 2;
    let completed = 0;
    const concurrency = this.pool.getRecommendedConcurrency();

    this.emit(
      {
        completedUnits: 0,
        totalUnits,
        message: `启动 ${concurrency} 并发通道采集 ${allCodes.length} 只股票行情与估值...`,
      },
      `共划分 ${chunks.length} 个分片（行情+估值共 ${totalUnits} 个请求单元），并发度=${concurrency}`,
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
        if (completed % 10 === 0 || completed === totalUnits) {
          this.emit(
            {
              completedUnits: completed,
              totalUnits,
              message: `并发入库进度 ${completed}/${totalUnits}`,
            },
            `已落盘 ${completed}/${totalUnits} 批次行情与估值快照`,
          );
        } else {
          this.emit({ completedUnits: completed, totalUnits });
        }
      },
      signal,
    );
  }

  private async runMarketDumpSync(
    dumpType: 'daily-k' | 'daily-k-10d' | 'adjustment-factors',
    signal: AbortSignal,
  ): Promise<void> {
    const tmpFile = path.join(this.tempDir, `${dumpType}-${Date.now()}.parquet`);
    this.emit(
      { completedUnits: 0, totalUnits: 100, percent: 5, message: `正在签发 ${dumpType} 预签名 Parquet 链接...` },
      `请求 /api/dump/market-dumps/${dumpType}/download-url`,
    );

    try {
      let lastReportMb = -1;
      await this.pool.downloadMarketDumpParquet(
        dumpType,
        tmpFile,
        (downloaded, total) => {
          const mb = Math.floor(downloaded / (1024 * 1024));
          const pct = total ? Math.min(75, 5 + Math.round((downloaded / total) * 70)) : 45;
          if (mb !== lastReportMb) {
            lastReportMb = mb;
            const totalText = total ? ` / ${(total / 1048576).toFixed(1)} MB` : '';
            this.emit({
              completedUnits: pct,
              totalUnits: 100,
              percent: pct,
              message: `正在流式下载 Parquet (${(downloaded / 1048576).toFixed(1)} MB${totalText})...`,
            });
          }
        },
        signal,
      );

      this.emit(
        { completedUnits: 80, totalUnits: 100, percent: 80, message: 'Parquet 下载完毕，正在高速写入本地 DuckDB...' },
        '开始执行 DuckDB read_parquet() 批量去重入库',
      );

      if (dumpType === 'adjustment-factors') {
        const rows = await this.db.ingestParquetAdjustmentFactors(tmpFile);
        this.emit(
          { completedUnits: 100, totalUnits: 100, percent: 100 },
          `成功入库 ${rows.toLocaleString()} 条除权除息复权因子记录`,
        );
      } else {
        const rows = await this.db.ingestParquetDailyBars(tmpFile);
        this.emit(
          { completedUnits: 92, totalUnits: 100, percent: 92, message: '正在向量化重算全市场均线与动量技术因子...' },
          `成功入库 ${rows.toLocaleString()} 行日 K 线，开始重算 MA5/10/20/60、20日动量与波动率`,
        );
        await this.db.recomputeTechnicalFactors();
      }
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // ignore cleanup error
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
          // If current report quarter is not yet disclosed for this stock, fallback one quarter back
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
   * Instant live deep sync for a single stock across Quote + Valuation + 1.5Y Forward Daily K + 3 Statements + Indicators.
   */
  async syncSingleStockDeep(thscode: string, signal?: AbortSignal): Promise<void> {
    const endMs = Date.now();
    const startMs = endMs - 450 * 24 * 3600 * 1000;
    const report = guessLatestReportPeriod();

    const [quoteRes, valRes, klineRes, incQ, incA, balQ, cfQ] = await Promise.all([
      this.pool.request<{ timestamp: number | null; item: any[] }>(
        '/api/a-share/prices/snapshot',
        { thscodes: thscode },
        { signal },
      ),
      this.pool.request<{ timestamp: number | null; item: any[] }>(
        '/api/a-share/valuations/snapshot',
        { thscodes: thscode },
        { signal },
      ),
      this.pool.request<{ item: Array<{ thscode: string; item: KlineBar[] }> }>(
        '/api/a-share/prices/historical-batch',
        { thscodes: thscode, interval: '1d', start: startMs, end: endMs, adjust: 'forward' },
        { signal },
      ),
      this.pool.request<{ item: any[] }>(
        '/api/a-share/financials/income-statements',
        { thscode, period: 'quarterly', limit: 8 },
        { signal },
      ),
      this.pool.request<{ item: any[] }>(
        '/api/a-share/financials/income-statements',
        { thscode, period: 'annual', limit: 5 },
        { signal },
      ),
      this.pool.request<{ item: any[] }>(
        '/api/a-share/financials/balance-sheets',
        { thscode, period: 'quarterly', limit: 8 },
        { signal },
      ),
      this.pool.request<{ item: any[] }>(
        '/api/a-share/financials/cash-flow-statements',
        { thscode, period: 'quarterly', limit: 8 },
        { signal },
      ),
    ]);

    if (quoteRes?.item?.length) await this.db.upsertQuotesSnapshot(quoteRes.item, quoteRes.timestamp);
    if (valRes?.item?.length) await this.db.upsertValuations(valRes.item, valRes.timestamp);

    const klineGroup = klineRes?.item?.find((g) => g.thscode === thscode);
    if (klineGroup?.item?.length) {
      await this.db.upsertDailyBars(thscode, klineGroup.item, 'forward');
      await this.db.recomputeTechnicalFactors();
    }

    if (incQ?.item?.length) {
      await this.db.upsertIncomeStatements(incQ.item.map((r) => ({ ...r, thscode, period: 'quarterly' })));
    }
    if (incA?.item?.length) {
      await this.db.upsertIncomeStatements(incA.item.map((r) => ({ ...r, thscode, period: 'annual' })));
    }
    if (balQ?.item?.length) {
      await this.db.upsertBalanceSheets(balQ.item.map((r) => ({ ...r, thscode, period: 'quarterly' })));
    }
    if (cfQ?.item?.length) {
      await this.db.upsertCashFlows(cfQ.item.map((r) => ({ ...r, thscode, period: 'quarterly' })));
    }

    // Fetch latest disclosed financial indicators (trying latest report, then previous quarter)
    const [yrStr, qStr] = report.split('-');
    const prevReport = Number(qStr) > 1 ? `${yrStr}-${Number(qStr) - 1}` : `${Number(yrStr) - 1}-4`;
    for (const candidateReport of [report, prevReport]) {
      try {
        const ind = await this.pool.request<{
          report: string;
          abilities: Array<{ ability: string; indicators: Array<{ index_id: string; value: string | null }> }>;
        }>('/api/a-share/financials/indicators', { thscode, report: candidateReport }, { signal });
        if (ind?.abilities?.length) {
          await this.db.upsertFinancialIndicators(thscode, ind.report || candidateReport, ind.abilities);
          break;
        }
      } catch {
        // try next fallback quarter
      }
    }
  }
}
