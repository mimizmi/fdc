import fs from 'node:fs';
import path from 'node:path';
import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';
import { HITHINK_INDICATOR_META } from '../../shared/factors';
import type {
  BalanceSheetRow,
  CashFlowRow,
  DbCoverageStats,
  FinancialIndicatorItem,
  IncomeStatementRow,
  KlineAdjustMode,
  KlineBar,
  PinganAiInsight,
  StockDetailBundle,
  StockFactorRow,
  StockSpecialSnapshot,
} from '../../shared/types';

const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
const MS_PER_DAY = 86_400_000;

export function toShanghaiMidnightMs(ms: number): number {
  return Math.floor((ms + SHANGHAI_OFFSET_MS) / MS_PER_DAY) * MS_PER_DAY - SHANGHAI_OFFSET_MS;
}

function sqlShanghaiMidnightExpr(col: string): string {
  return `(((CAST(${col} AS BIGINT) + 28800000) // 86400000) * 86400000 - 28800000)`;
}

function applyAdjustmentToBars(
  rawBars: Array<KlineBar & { adjusted?: string | null }>,
  events: Array<{
    ex_date_ms: number;
    dividend_per_share: number | null;
    per_share_bonus: number | null;
    allotment_ratio: number | null;
    allotment_price: number | null;
  }>,
  mode: KlineAdjustMode,
): KlineBar[] {
  if (rawBars.length === 0) return [];
  if (mode === 'none' || events.length === 0) {
    return rawBars.map((b) => ({
      date_ms: b.date_ms,
      open_price: b.open_price,
      high_price: b.high_price,
      low_price: b.low_price,
      close_price: b.close_price,
      volume: b.volume,
      turnover: b.turnover,
    }));
  }

  // Official Hithink marketdb adjustment algorithm:
  // ratio = (prev_close * (1 + s + r)) / (prev_close - d + r * p)
  const n = rawBars.length;
  const dayRatios = new Float64Array(n);
  dayRatios.fill(1.0);

  for (const ev of events) {
    const exMs = toShanghaiMidnightMs(ev.ex_date_ms);
    if (exMs <= rawBars[0].date_ms) continue;
    // Binary search first trading bar with date_ms >= exMs
    let lo = 1;
    let hi = n - 1;
    let effIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (rawBars[mid].date_ms >= exMs) {
        effIdx = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    if (effIdx <= 0) continue;
    // Skip if legacy bar was already stored as forward-adjusted
    if (rawBars[effIdx].adjusted === 'forward') continue;

    const prevClose = rawBars[effIdx - 1].close_price;
    const d = ev.dividend_per_share ?? 0;
    const s = ev.per_share_bonus ?? 0;
    const r = ev.allotment_ratio ?? 0;
    const p = ev.allotment_price ?? 0;
    const denom = prevClose - d + r * p;
    if (prevClose > 0 && denom > 0) {
      const ratio = (prevClose * (1 + s + r)) / denom;
      if (Number.isFinite(ratio) && ratio > 0) {
        dayRatios[effIdx] *= ratio;
      }
    }
  }

  const backward = new Float64Array(n);
  backward[0] = 1.0;
  for (let i = 1; i < n; i++) {
    backward[i] = backward[i - 1] * dayRatios[i];
  }
  const lastBackward = backward[n - 1] > 0 ? backward[n - 1] : 1.0;

  return rawBars.map((b, i) => {
    if (b.adjusted === 'forward' && mode === 'forward') {
      return {
        date_ms: b.date_ms,
        open_price: b.open_price,
        high_price: b.high_price,
        low_price: b.low_price,
        close_price: b.close_price,
        volume: b.volume,
        turnover: b.turnover,
      };
    }
    const factor = mode === 'forward' ? backward[i] / lastBackward : backward[i];
    const scale = (px: number) => Number((px * factor).toFixed(px < 5 ? 3 : 2));
    return {
      date_ms: b.date_ms,
      open_price: scale(b.open_price),
      high_price: scale(b.high_price),
      low_price: scale(b.low_price),
      close_price: scale(b.close_price),
      volume: b.volume,
      turnover: b.turnover,
    };
  });
}

function toNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

function sqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : 'NULL';
  }
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  const str = String(val).replace(/'/g, "''");
  return `'${str}'`;
}

export class FdcDuckDB {
  readonly dbPath: string;
  private instance!: DuckDBInstance;
  private conn!: DuckDBConnection;
  private writeChain: Promise<unknown> = Promise.resolve();

  private constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  static async open(dataDir: string, dbFileName = 'fdc-market.duckdb'): Promise<FdcDuckDB> {
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = dbFileName === ':memory:' ? ':memory:' : path.join(dataDir, dbFileName);
    const engine = new FdcDuckDB(dbPath);
    engine.instance = await DuckDBInstance.create(dbPath);
    engine.conn = await engine.instance.connect();
    await engine.initSchema();
    await engine.ensureTechnicalFactorsUpgraded();
    return engine;
  }

  private enqueueWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(fn, fn);
    this.writeChain = next.catch(() => undefined);
    return next;
  }

  async exec(sql: string): Promise<void> {
    await this.conn.run(sql);
  }

  async queryRows<T = Record<string, unknown>>(
    sql: string,
  ): Promise<{ columns: string[]; rows: T[] }> {
    const reader = await this.conn.runAndReadAll(sql);
    const columns = reader.deduplicatedColumnNames();
    const raw = reader.getRowObjectsJson() as unknown as T[];
    return { columns, rows: raw };
  }

  private async initSchema(): Promise<void> {
    await this.exec(`
      CREATE TABLE IF NOT EXISTS meta_kv (
        k VARCHAR PRIMARY KEY,
        v VARCHAR
      );

      CREATE TABLE IF NOT EXISTS tickers (
        thscode VARCHAR PRIMARY KEY,
        ticker VARCHAR NOT NULL,
        name VARCHAR NOT NULL,
        exchange VARCHAR,
        industry VARCHAR,
        asset_type VARCHAR DEFAULT 'a-share',
        currency VARCHAR DEFAULT 'CNY',
        list_date VARCHAR,
        updated_at BIGINT
      );

      CREATE TABLE IF NOT EXISTS watchlist (
        thscode VARCHAR PRIMARY KEY,
        note VARCHAR,
        added_at BIGINT
      );

      CREATE TABLE IF NOT EXISTS quotes_snapshot (
        thscode VARCHAR PRIMARY KEY,
        ticker VARCHAR,
        last_price DOUBLE,
        price_change DOUBLE,
        price_change_ratio_pct DOUBLE,
        open_price DOUBLE,
        high_price DOUBLE,
        low_price DOUBLE,
        prev_price DOUBLE,
        volume DOUBLE,
        turnover DOUBLE,
        snapshot_ts BIGINT
      );

      CREATE TABLE IF NOT EXISTS daily_bars (
        thscode VARCHAR NOT NULL,
        date_ms BIGINT NOT NULL,
        open_price DOUBLE,
        high_price DOUBLE,
        low_price DOUBLE,
        close_price DOUBLE,
        volume DOUBLE,
        turnover DOUBLE,
        adjusted VARCHAR DEFAULT 'none',
        PRIMARY KEY (thscode, date_ms)
      );

      CREATE TABLE IF NOT EXISTS adjustment_factors (
        thscode VARCHAR NOT NULL,
        ex_date_ms BIGINT NOT NULL,
        dividend_per_share DOUBLE,
        per_share_bonus DOUBLE,
        allotment_ratio DOUBLE,
        allotment_price DOUBLE,
        PRIMARY KEY (thscode, ex_date_ms)
      );

      CREATE TABLE IF NOT EXISTS valuations (
        thscode VARCHAR PRIMARY KEY,
        pe_ttm DOUBLE,
        pe_mrq DOUBLE,
        pb_mrq DOUBLE,
        ps_ttm DOUBLE,
        pcf_ttm DOUBLE,
        snapshot_ts BIGINT
      );

      CREATE TABLE IF NOT EXISTS income_statements (
        thscode VARCHAR NOT NULL,
        period VARCHAR NOT NULL,
        fiscal_year INTEGER NOT NULL,
        fiscal_period VARCHAR NOT NULL,
        period_end_ms BIGINT NOT NULL,
        report_date_ms BIGINT,
        operating_income DOUBLE,
        operating_costs DOUBLE,
        operating_expenses DOUBLE,
        sales_fee DOUBLE,
        manage_fee DOUBLE,
        research_and_development_expenses DOUBLE,
        operating_profit DOUBLE,
        interest_expenses DOUBLE,
        profit_total DOUBLE,
        income_tax_expense DOUBLE,
        net_profit DOUBLE,
        parent_holder_net_profit DOUBLE,
        basic_eps DOUBLE,
        PRIMARY KEY (thscode, period, period_end_ms)
      );

      CREATE TABLE IF NOT EXISTS balance_sheets (
        thscode VARCHAR NOT NULL,
        period VARCHAR NOT NULL,
        fiscal_year INTEGER NOT NULL,
        fiscal_period VARCHAR NOT NULL,
        period_end_ms BIGINT NOT NULL,
        report_date_ms BIGINT,
        assets_total DOUBLE,
        total_current_assets DOUBLE,
        non_current_nets_total DOUBLE,
        cash DOUBLE,
        accounts_receivable DOUBLE,
        total_debt DOUBLE,
        holder_equity_total DOUBLE,
        PRIMARY KEY (thscode, period, period_end_ms)
      );

      CREATE TABLE IF NOT EXISTS cash_flow_statements (
        thscode VARCHAR NOT NULL,
        period VARCHAR NOT NULL,
        fiscal_year INTEGER NOT NULL,
        fiscal_period VARCHAR NOT NULL,
        period_end_ms BIGINT NOT NULL,
        report_date_ms BIGINT,
        act_cash_flow_net DOUBLE,
        invest_cash_flow_net DOUBLE,
        financing_cash_flow_net DOUBLE,
        pay_fixed_assets_etc_cash DOUBLE,
        pay_dividends_profits_interest_cash DOUBLE,
        cash_equivalents_net_addition DOUBLE,
        PRIMARY KEY (thscode, period, period_end_ms)
      );

      CREATE TABLE IF NOT EXISTS financial_indicators (
        thscode VARCHAR NOT NULL,
        report VARCHAR NOT NULL,
        ability VARCHAR NOT NULL,
        index_id VARCHAR NOT NULL,
        val_num DOUBLE,
        raw_val VARCHAR,
        PRIMARY KEY (thscode, report, index_id)
      );

      CREATE TABLE IF NOT EXISTS technical_factors (
        thscode VARCHAR PRIMARY KEY,
        bar_date_ms BIGINT,
        bar_open DOUBLE,
        bar_high DOUBLE,
        bar_low DOUBLE,
        bar_close DOUBLE,
        bar_prev_close DOUBLE,
        bar_volume DOUBLE,
        bar_turnover DOUBLE,
        vwap_1d DOUBLE,
        vwap_5d DOUBLE,
        vwap_20d DOUBLE,
        vwap_60d DOUBLE,
        ma5 DOUBLE,
        ma10 DOUBLE,
        ma20 DOUBLE,
        ma60 DOUBLE,
        ma120 DOUBLE,
        ma250 DOUBLE,
        ret_5d DOUBLE,
        ret_10d DOUBLE,
        ret_20d DOUBLE,
        ret_60d DOUBLE,
        ret_120d DOUBLE,
        ret_250d DOUBLE,
        volatility_20d DOUBLE,
        volatility_60d DOUBLE,
        atr_14 DOUBLE,
        rsi_14 DOUBLE,
        mfi_14 DOUBLE,
        cmf_20d DOUBLE,
        bb_width_pct DOUBLE,
        bb_pct_b DOUBLE,
        max_drawdown_60d_pct DOUBLE,
        sharpe_60d DOUBLE,
        vol_ratio_5d DOUBLE,
        turnover_ma20 DOUBLE,
        high_52w_pct DOUBLE,
        low_52w_rebound_pct DOUBLE
      );

      -- Public Call Auction & Float Market Cap (/api/a-share/auction/snapshot)
      CREATE TABLE IF NOT EXISTS auction_snapshots (
        thscode VARCHAR PRIMARY KEY,
        auction_price DOUBLE,
        auction_pct DOUBLE,
        auction_volume DOUBLE,
        auction_amount DOUBLE,
        auction_unmatched DOUBLE,
        auction_turnover_pct DOUBLE,
        auction_yesterday_ratio_pct DOUBLE,
        auction_volume_ratio DOUBLE,
        pre_close_price DOUBLE,
        float_market_cap DOUBLE,
        auction_phase VARCHAR,
        snapshot_ts BIGINT
      );

      -- Public Limit-Up / Limit-Down / Limit-Break Pools (/api/a-share/special-data/limit-*-pool)
      CREATE TABLE IF NOT EXISTS limit_pool_daily (
        thscode VARCHAR PRIMARY KEY,
        pool_status VARCHAR,
        is_limit_up INTEGER DEFAULT 0,
        is_limit_down INTEGER DEFAULT 0,
        is_limit_break INTEGER DEFAULT 0,
        continue_day_cnt INTEGER DEFAULT 0,
        continue_day_text VARCHAR,
        seal_money DOUBLE,
        max_seal_money DOUBLE,
        open_times INTEGER,
        limit_time VARCHAR,
        limit_reason VARCHAR,
        turnover_ratio_pct DOUBLE,
        updated_ts BIGINT
      );

      -- Public Dragon-Tiger List (/api/a-share/special-data/dragon-tiger-list & dragon-tiger-stock-institution)
      CREATE TABLE IF NOT EXISTS dragon_tiger_latest (
        thscode VARCHAR PRIMARY KEY,
        trade_date VARCHAR,
        lhb_net_value DOUBLE,
        lhb_net_rate_pct DOUBLE,
        lhb_buy_value DOUBLE,
        lhb_sell_value DOUBLE,
        org_net_value DOUBLE,
        org_net_rate_pct DOUBLE,
        org_buy_num INTEGER,
        org_sell_num INTEGER,
        hot_money_net_value DOUBLE,
        hot_money_net_rate_pct DOUBLE,
        limit_reason VARCHAR,
        range_days INTEGER,
        updated_ts BIGINT
      );

      -- Public Hot Stock List & Skyrocket List (/api/a-share/special-data/hot-stock-list & skyrocket-list)
      CREATE TABLE IF NOT EXISTS hot_rank_latest (
        thscode VARCHAR PRIMARY KEY,
        hot_rank INTEGER,
        hot_heat DOUBLE,
        hot_rank_change INTEGER,
        hot_rank_trend VARCHAR,
        skyrocket_rank INTEGER,
        updated_ts BIGINT
      );

      -- Public Abnormal Monitor, Anomaly Analysis & Auction Opportunities
      CREATE TABLE IF NOT EXISTS stock_anomalies_latest (
        thscode VARCHAR PRIMARY KEY,
        abnormal_monitor_type INTEGER,
        abnormal_monitor_label VARCHAR,
        anomaly_tag VARCHAR,
        anomaly_reason VARCHAR,
        auction_warn_name VARCHAR,
        auction_bid_change_pct DOUBLE,
        updated_ts BIGINT
      );

      -- Public Tonghuashun Industry / Concept / Region Indices & Constituents (/api/a-share-index/*)
      CREATE TABLE IF NOT EXISTS ths_indices (
        index_code VARCHAR PRIMARY KEY,
        name VARCHAR NOT NULL,
        tag VARCHAR NOT NULL,
        last_price DOUBLE,
        price_change DOUBLE,
        price_change_ratio_pct DOUBLE,
        volume DOUBLE,
        turnover DOUBLE,
        updated_ts BIGINT
      );

      CREATE TABLE IF NOT EXISTS ths_index_constituents (
        index_code VARCHAR NOT NULL,
        thscode VARCHAR NOT NULL,
        tag VARCHAR NOT NULL,
        PRIMARY KEY (index_code, thscode)
      );

      -- Ping An Securities per-stock AI analysis, fetched only on explicit user request
      CREATE TABLE IF NOT EXISTS pingan_ai_insights (
        thscode VARCHAR PRIMARY KEY,
        payload VARCHAR NOT NULL,
        fetched_ts BIGINT
      );
    `);

    // Seamless additive migration for pre-existing local technical_factors tables
    const newTechCols: Array<[string, string]> = [
      ['bar_open', 'DOUBLE'],
      ['bar_high', 'DOUBLE'],
      ['bar_low', 'DOUBLE'],
      ['bar_prev_close', 'DOUBLE'],
      ['bar_volume', 'DOUBLE'],
      ['bar_turnover', 'DOUBLE'],
      ['vwap_1d', 'DOUBLE'],
      ['vwap_5d', 'DOUBLE'],
      ['vwap_20d', 'DOUBLE'],
      ['vwap_60d', 'DOUBLE'],
      ['ma120', 'DOUBLE'],
      ['ma250', 'DOUBLE'],
      ['ret_10d', 'DOUBLE'],
      ['ret_120d', 'DOUBLE'],
      ['ret_250d', 'DOUBLE'],
      ['volatility_60d', 'DOUBLE'],
      ['atr_14', 'DOUBLE'],
      ['rsi_14', 'DOUBLE'],
      ['mfi_14', 'DOUBLE'],
      ['cmf_20d', 'DOUBLE'],
      ['bb_width_pct', 'DOUBLE'],
      ['bb_pct_b', 'DOUBLE'],
      ['max_drawdown_60d_pct', 'DOUBLE'],
      ['sharpe_60d', 'DOUBLE'],
      ['turnover_ma20', 'DOUBLE'],
      ['low_52w_rebound_pct', 'DOUBLE'],
    ];
    for (const [col, typ] of newTechCols) {
      await this.exec(`ALTER TABLE technical_factors ADD COLUMN IF NOT EXISTS ${col} ${typ};`);
    }

    await this.createAnalyticalViews();
  }

  private async ensureTechnicalFactorsUpgraded(): Promise<void> {
    const { rows } = await this.queryRows<{ bar_cnt: number; missing_vwap_cnt: number }>(`
      SELECT
        CAST((SELECT COUNT(*) FROM daily_bars) AS DOUBLE) AS bar_cnt,
        CAST((SELECT COUNT(*) FROM technical_factors WHERE vwap_20d IS NULL) AS DOUBLE) AS missing_vwap_cnt
    `);
    const barCnt = Number(rows[0]?.bar_cnt ?? 0);
    const missingCnt = Number(rows[0]?.missing_vwap_cnt ?? 0);
    if (barCnt > 0 && missingCnt > 0) {
      await this.recomputeTechnicalFactors();
    }
  }

  private async createAnalyticalViews(): Promise<void> {
    await this.exec(`
      CREATE OR REPLACE VIEW v_latest_indicators AS
      WITH latest_rep AS (
        SELECT thscode, MAX(report) AS latest_report
        FROM financial_indicators
        GROUP BY thscode
      )
      SELECT
        f.thscode,
        lr.latest_report,
        MAX(CASE WHEN f.index_id = 'index_weighted_avg_roe' THEN f.val_num END) AS roe,
        MAX(CASE WHEN f.index_id = 'index_deduct_weighted_avg_roe' THEN f.val_num END) AS deduct_roe,
        MAX(CASE WHEN f.index_id = 'total_assets_net_ratio' THEN f.val_num END) AS roa,
        MAX(CASE WHEN f.index_id = 'sale_gross_margin' THEN f.val_num END) AS gross_margin,
        MAX(CASE WHEN f.index_id = 'sale_net_interest_ratio' THEN f.val_num END) AS net_margin,
        MAX(CASE WHEN f.index_id = 'operating_income_yoy_growth_ratio' THEN f.val_num END) AS revenue_yoy,
        MAX(CASE WHEN f.index_id = 'net_profit_yoy_growth_ratio' THEN f.val_num END) AS net_profit_yoy,
        MAX(CASE WHEN f.index_id = 'operating_profit_yoy_growth_ratio' THEN f.val_num END) AS operating_profit_yoy,
        MAX(CASE WHEN f.index_id = 'total_assets_growth_ratio' THEN f.val_num END) AS assets_growth_yoy,
        MAX(CASE WHEN f.index_id = 'assets_debt_ratio' THEN f.val_num END) AS debt_to_assets,
        MAX(CASE WHEN f.index_id = 'long_term_debt_equity_ratio' THEN f.val_num END) AS long_term_debt_equity_ratio,
        MAX(CASE WHEN f.index_id = 'current_ratio' THEN f.val_num END) AS current_ratio,
        MAX(CASE WHEN f.index_id = 'quick_ratio' THEN f.val_num END) AS quick_ratio,
        MAX(CASE WHEN f.index_id = 'cash_ratio' THEN f.val_num END) AS cash_ratio,
        MAX(CASE WHEN f.index_id = 'earned_interest_multiple' THEN f.val_num END) AS earned_interest_multiple,
        MAX(CASE WHEN f.index_id = 'total_assets_turnover_ratio' THEN f.val_num END) AS asset_turnover,
        MAX(CASE WHEN f.index_id = 'inventory_turnover_ratio' THEN f.val_num END) AS inventory_turnover,
        MAX(CASE WHEN f.index_id = 'current_assets_turnover_ratio' THEN f.val_num END) AS current_asset_turnover,
        MAX(CASE WHEN f.index_id = 'receive_account_turnover_ratio' THEN f.val_num END) AS ar_turnover,
        MAX(CASE WHEN f.index_id = 'operating_cash_net_yoy_growth_ratio' THEN f.val_num END) AS ocf_yoy,
        MAX(CASE WHEN f.index_id = 'net_profit_cash_content' THEN f.val_num END) AS net_profit_cash_content,
        MAX(CASE WHEN f.index_id = 'operating_cash_flow_net_divide_income' THEN f.val_num END) AS ocf_to_revenue,
        MAX(CASE WHEN f.index_id = 'cash_operating_index' THEN f.val_num END) AS cash_operating_index,
        MAX(CASE WHEN f.index_id = 'cash_meet_invest_ratio' THEN f.val_num END) AS cash_meet_invest_ratio
      FROM financial_indicators f
      JOIN latest_rep lr ON f.thscode = lr.thscode AND f.report = lr.latest_report
      GROUP BY f.thscode, lr.latest_report;

      CREATE OR REPLACE VIEW v_latest_income AS
      SELECT * EXCLUDE (rn) FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY thscode ORDER BY period_end_ms DESC) AS rn
        FROM income_statements
      ) WHERE rn = 1;

      CREATE OR REPLACE VIEW v_latest_balance AS
      SELECT * EXCLUDE (rn) FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY thscode ORDER BY period_end_ms DESC) AS rn
        FROM balance_sheets
      ) WHERE rn = 1;

      CREATE OR REPLACE VIEW v_latest_cashflow AS
      SELECT * EXCLUDE (rn) FROM (
        SELECT *, ROW_NUMBER() OVER (PARTITION BY thscode ORDER BY period_end_ms DESC) AS rn
        FROM cash_flow_statements
      ) WHERE rn = 1;

      CREATE OR REPLACE VIEW v_stock_industry_quote AS
      WITH mapped AS (
        SELECT
          c.thscode,
          idx.name AS industry_name,
          idx.price_change_ratio_pct AS industry_change_pct,
          ROW_NUMBER() OVER (
            PARTITION BY c.thscode
            ORDER BY idx.turnover DESC NULLS LAST, idx.index_code ASC
          ) AS rn
        FROM ths_index_constituents c
        JOIN ths_indices idx ON c.index_code = idx.index_code
        WHERE c.tag = 'industry'
      )
      SELECT thscode, industry_name, industry_change_pct
      FROM mapped
      WHERE rn = 1;

      CREATE OR REPLACE VIEW v_stock_factors AS
      WITH base AS (
        SELECT
          t.thscode,
          t.ticker,
          t.name,
          t.exchange,
          COALESCE(NULLIF(t.industry, ''), ind_q.industry_name) AS industry,
          t.list_date,
          (w.thscode IS NOT NULL) AS in_watchlist,
          COALESCE(q.last_price, tf.bar_close) AS eff_close,
          tf.bar_close,
          COALESCE(q.open_price, tf.bar_open) AS eff_open,
          COALESCE(q.high_price, tf.bar_high) AS eff_high,
          COALESCE(q.low_price, tf.bar_low) AS eff_low,
          COALESCE(q.prev_price, auc.pre_close_price, tf.bar_prev_close) AS eff_prev,
          COALESCE(q.volume, tf.bar_volume) AS eff_volume,
          COALESCE(q.turnover, tf.bar_turnover) AS eff_turnover,
          COALESCE(
            q.price_change,
            CASE
              WHEN tf.bar_close IS NOT NULL AND tf.bar_prev_close IS NOT NULL
              THEN tf.bar_close - tf.bar_prev_close
              ELSE NULL
            END
          ) AS eff_price_change,
          COALESCE(
            q.price_change_ratio_pct,
            CASE
              WHEN tf.bar_prev_close > 0 AND tf.bar_close IS NOT NULL
              THEN ((tf.bar_close - tf.bar_prev_close) / tf.bar_prev_close) * 100.0
              ELSE NULL
            END
          ) AS eff_change_pct,
          CASE
            WHEN COALESCE(q.volume, 0) > 0 AND q.turnover IS NOT NULL THEN q.turnover / q.volume
            ELSE tf.vwap_1d
          END AS eff_vwap,
          auc.float_market_cap,
          COALESCE(
            CASE
              WHEN v.pb_mrq > 0 AND bal.holder_equity_total > 0 THEN v.pb_mrq * bal.holder_equity_total
              WHEN v.ps_ttm > 0 AND inc.operating_income > 0 THEN v.ps_ttm * inc.operating_income
              ELSE NULL
            END,
            auc.float_market_cap
          ) AS implied_market_cap,
          lim.turnover_ratio_pct AS lim_turnover_rate_pct,
          tf.ma5,
          tf.ma10,
          tf.ma20,
          tf.ma60,
          tf.ma120,
          tf.ma250,
          tf.vwap_5d,
          tf.vwap_20d,
          tf.vwap_60d,
          tf.ret_5d,
          tf.ret_10d,
          tf.ret_20d,
          tf.ret_60d,
          tf.ret_120d,
          tf.ret_250d,
          tf.volatility_20d,
          tf.volatility_60d,
          tf.atr_14,
          tf.rsi_14,
          tf.mfi_14,
          tf.cmf_20d,
          tf.bb_width_pct,
          tf.bb_pct_b,
          tf.max_drawdown_60d_pct,
          tf.sharpe_60d,
          tf.vol_ratio_5d,
          tf.turnover_ma20,
          tf.high_52w_pct,
          tf.low_52w_rebound_pct,
          ind_q.industry_change_pct AS official_ind_chg,
          v.pe_ttm,
          v.pe_mrq,
          v.pb_mrq,
          v.ps_ttm,
          v.pcf_ttm,
          ind.latest_report,
          ind.roe,
          ind.deduct_roe,
          ind.roa,
          ind.gross_margin,
          ind.net_margin,
          ind.revenue_yoy,
          ind.net_profit_yoy,
          ind.operating_profit_yoy,
          ind.assets_growth_yoy,
          ind.debt_to_assets,
          ind.long_term_debt_equity_ratio,
          ind.current_ratio,
          ind.quick_ratio,
          ind.cash_ratio,
          ind.earned_interest_multiple,
          ind.asset_turnover,
          ind.inventory_turnover,
          ind.current_asset_turnover,
          ind.ar_turnover,
          ind.ocf_yoy,
          ind.net_profit_cash_content,
          ind.ocf_to_revenue,
          ind.cash_operating_index,
          ind.cash_meet_invest_ratio,
          inc.operating_income,
          inc.operating_profit,
          inc.sales_fee,
          inc.manage_fee,
          inc.parent_holder_net_profit,
          inc.research_and_development_expenses,
          inc.basic_eps,
          cf.act_cash_flow_net,
          cf.pay_fixed_assets_etc_cash,
          cf.pay_dividends_profits_interest_cash,
          bal.assets_total,
          bal.total_debt,
          bal.cash,
          bal.accounts_receivable,
          bal.holder_equity_total,
          auc.auction_price,
          auc.auction_pct,
          auc.auction_volume,
          auc.auction_amount,
          auc.auction_unmatched,
          auc.auction_turnover_pct,
          auc.auction_yesterday_ratio_pct,
          auc.auction_volume_ratio,
          COALESCE(lim.is_limit_up, 0) AS is_limit_up,
          COALESCE(lim.is_limit_down, 0) AS is_limit_down,
          COALESCE(lim.is_limit_break, 0) AS is_limit_break,
          COALESCE(lim.continue_day_cnt, 0) AS limit_up_days,
          lim.seal_money,
          lim.max_seal_money,
          lim.open_times AS limit_open_times,
          lhb.lhb_net_value,
          lhb.lhb_net_rate_pct,
          lhb.org_net_value,
          lhb.org_net_rate_pct,
          lhb.hot_money_net_value,
          hr.hot_rank,
          hr.hot_heat,
          hr.hot_rank_change,
          hr.skyrocket_rank,
          anom.abnormal_monitor_type
        FROM tickers t
        LEFT JOIN watchlist w ON t.thscode = w.thscode
        LEFT JOIN quotes_snapshot q ON t.thscode = q.thscode
        LEFT JOIN technical_factors tf ON t.thscode = tf.thscode
        LEFT JOIN valuations v ON t.thscode = v.thscode
        LEFT JOIN v_latest_indicators ind ON t.thscode = ind.thscode
        LEFT JOIN v_latest_income inc ON t.thscode = inc.thscode
        LEFT JOIN v_latest_balance bal ON t.thscode = bal.thscode
        LEFT JOIN v_latest_cashflow cf ON t.thscode = cf.thscode
        LEFT JOIN auction_snapshots auc ON t.thscode = auc.thscode
        LEFT JOIN limit_pool_daily lim ON t.thscode = lim.thscode
        LEFT JOIN dragon_tiger_latest lhb ON t.thscode = lhb.thscode
        LEFT JOIN hot_rank_latest hr ON t.thscode = hr.thscode
        LEFT JOIN stock_anomalies_latest anom ON t.thscode = anom.thscode
        LEFT JOIN v_stock_industry_quote ind_q ON t.thscode = ind_q.thscode
      ),
      enriched AS (
        SELECT
          b.*,
          COALESCE(
            b.official_ind_chg,
            CASE
              WHEN b.industry IS NOT NULL
              THEN AVG(b.eff_change_pct) OVER (PARTITION BY b.industry)
              ELSE NULL
            END
          ) AS resolved_industry_chg,
          CASE
            WHEN b.act_cash_flow_net IS NOT NULL
            THEN b.act_cash_flow_net - COALESCE(b.pay_fixed_assets_etc_cash, 0.0)
            ELSE NULL
          END AS computed_fcf
        FROM base b
      )
      SELECT
        e.thscode,
        e.ticker,
        e.name,
        e.exchange,
        e.industry,
        e.list_date,
        e.in_watchlist,
        e.eff_close AS last_price,
        e.eff_close AS close,
        e.bar_close,
        e.eff_price_change AS price_change,
        e.eff_change_pct AS price_change_ratio_pct,
        e.eff_open AS open_price,
        e.eff_high AS high_price,
        e.eff_low AS low_price,
        e.eff_prev AS prev_price,
        e.eff_vwap AS vwap,
        CASE
          WHEN e.eff_vwap > 0 AND e.eff_close IS NOT NULL
          THEN ((e.eff_close - e.eff_vwap) / e.eff_vwap) * 100.0
          ELSE NULL
        END AS vwap_bias_pct,
        CASE
          WHEN e.eff_prev > 0 AND e.eff_high IS NOT NULL AND e.eff_low IS NOT NULL
          THEN ((e.eff_high - e.eff_low) / e.eff_prev) * 100.0
          ELSE NULL
        END AS amplitude_pct,
        CASE
          WHEN e.eff_prev > 0 AND e.eff_open IS NOT NULL
          THEN ((e.eff_open - e.eff_prev) / e.eff_prev) * 100.0
          ELSE NULL
        END AS gap_pct,
        CASE
          WHEN e.eff_open > 0 AND e.eff_close IS NOT NULL
          THEN ((e.eff_close - e.eff_open) / e.eff_open) * 100.0
          ELSE NULL
        END AS intraday_ret_pct,
        CASE
          WHEN e.eff_high IS NOT NULL AND e.eff_low IS NOT NULL AND e.eff_high > e.eff_low AND e.eff_close IS NOT NULL
          THEN ((e.eff_close - e.eff_low) / (e.eff_high - e.eff_low)) * 100.0
          ELSE NULL
        END AS close_position_pct,
        e.eff_volume AS volume,
        e.eff_turnover AS turnover,
        e.float_market_cap,
        e.implied_market_cap,
        COALESCE(
          e.lim_turnover_rate_pct,
          CASE
            WHEN e.float_market_cap > 0 AND e.eff_turnover IS NOT NULL
            THEN (e.eff_turnover / e.float_market_cap) * 100.0
            WHEN e.implied_market_cap > 0 AND e.eff_turnover IS NOT NULL
            THEN (e.eff_turnover / e.implied_market_cap) * 100.0
            ELSE NULL
          END
        ) AS turnover_rate_pct,
        e.ma5,
        e.ma10,
        e.ma20,
        e.ma60,
        e.ma120,
        e.ma250,
        e.vwap_5d,
        e.vwap_20d,
        e.vwap_60d,
        CASE
          WHEN e.vwap_20d > 0 AND e.eff_close IS NOT NULL
          THEN ((e.eff_close - e.vwap_20d) / e.vwap_20d) * 100.0
          ELSE NULL
        END AS vwap20_bias_pct,
        CASE
          WHEN e.ma20 > 0 AND e.eff_close IS NOT NULL
          THEN ((e.eff_close - e.ma20) / e.ma20) * 100.0
          ELSE NULL
        END AS ma20_bias_pct,
        CASE
          WHEN e.ma60 > 0 AND e.eff_close IS NOT NULL
          THEN ((e.eff_close - e.ma60) / e.ma60) * 100.0
          ELSE NULL
        END AS ma60_bias_pct,
        e.ret_5d,
        e.ret_10d,
        e.ret_20d,
        e.ret_60d,
        e.ret_120d,
        e.ret_250d,
        e.volatility_20d,
        e.volatility_60d,
        e.atr_14,
        CASE
          WHEN e.eff_close > 0 AND e.atr_14 IS NOT NULL
          THEN (e.atr_14 / e.eff_close) * 100.0
          ELSE NULL
        END AS atr_pct,
        e.rsi_14,
        e.mfi_14,
        e.cmf_20d,
        e.bb_width_pct,
        e.bb_pct_b,
        e.max_drawdown_60d_pct,
        e.sharpe_60d,
        e.vol_ratio_5d,
        e.turnover_ma20,
        e.high_52w_pct,
        e.low_52w_rebound_pct,
        e.resolved_industry_chg AS industry_change_pct,
        CASE
          WHEN e.eff_change_pct IS NOT NULL AND e.resolved_industry_chg IS NOT NULL
          THEN e.eff_change_pct - e.resolved_industry_chg
          ELSE NULL
        END AS alpha_vs_industry_pct,
        e.pe_ttm,
        e.pe_mrq,
        e.pb_mrq,
        e.ps_ttm,
        e.pcf_ttm,
        CASE WHEN e.pe_ttm > 0 THEN 100.0 / e.pe_ttm ELSE NULL END AS ep_yield_pct,
        CASE WHEN e.pb_mrq > 0 THEN 100.0 / e.pb_mrq ELSE NULL END AS bp_yield_pct,
        CASE
          WHEN e.pe_ttm > 0 AND e.net_profit_yoy > 0
          THEN e.pe_ttm / e.net_profit_yoy
          ELSE NULL
        END AS peg_ratio,
        CASE
          WHEN e.implied_market_cap > 0 AND e.computed_fcf IS NOT NULL
          THEN (e.computed_fcf / e.implied_market_cap) * 100.0
          ELSE NULL
        END AS fcf_yield_pct,
        CASE
          WHEN e.implied_market_cap > 0 AND e.pay_dividends_profits_interest_cash IS NOT NULL
          THEN (e.pay_dividends_profits_interest_cash / e.implied_market_cap) * 100.0
          ELSE NULL
        END AS dividend_payout_yield_pct,
        e.latest_report,
        e.roe,
        e.deduct_roe,
        e.roa,
        e.gross_margin,
        e.net_margin,
        e.revenue_yoy,
        e.net_profit_yoy,
        e.operating_profit_yoy,
        e.assets_growth_yoy,
        e.debt_to_assets,
        e.long_term_debt_equity_ratio,
        e.current_ratio,
        e.quick_ratio,
        e.cash_ratio,
        e.earned_interest_multiple,
        e.asset_turnover,
        e.inventory_turnover,
        e.current_asset_turnover,
        e.ar_turnover,
        e.ocf_yoy,
        e.net_profit_cash_content,
        e.ocf_to_revenue,
        e.cash_operating_index,
        e.cash_meet_invest_ratio,
        e.operating_income,
        e.operating_profit,
        e.parent_holder_net_profit,
        e.research_and_development_expenses,
        CASE
          WHEN e.operating_income > 0 AND e.research_and_development_expenses IS NOT NULL
          THEN (e.research_and_development_expenses / e.operating_income) * 100.0
          ELSE NULL
        END AS rd_ratio_pct,
        CASE
          WHEN e.operating_income > 0
          THEN (
            (COALESCE(e.sales_fee, 0.0) + COALESCE(e.manage_fee, 0.0) + COALESCE(e.research_and_development_expenses, 0.0))
            / e.operating_income
          ) * 100.0
          ELSE NULL
        END AS expense_ratio_pct,
        e.act_cash_flow_net,
        e.computed_fcf AS fcf,
        e.cash,
        e.accounts_receivable,
        CASE
          WHEN e.assets_total > 0 AND e.cash IS NOT NULL
          THEN (e.cash / e.assets_total) * 100.0
          ELSE NULL
        END AS cash_to_assets_pct,
        CASE
          WHEN e.operating_income > 0 AND e.accounts_receivable IS NOT NULL
          THEN (e.accounts_receivable / e.operating_income) * 100.0
          ELSE NULL
        END AS ar_to_revenue_pct,
        e.assets_total,
        e.total_debt,
        e.holder_equity_total,
        e.basic_eps,
        e.auction_price,
        e.auction_pct,
        e.auction_volume,
        e.auction_amount,
        e.auction_unmatched,
        e.auction_turnover_pct,
        e.auction_yesterday_ratio_pct,
        e.auction_volume_ratio,
        e.is_limit_up,
        e.is_limit_down,
        e.is_limit_break,
        e.limit_up_days,
        e.seal_money,
        e.max_seal_money,
        e.limit_open_times,
        e.lhb_net_value,
        e.lhb_net_rate_pct,
        e.org_net_value,
        e.org_net_rate_pct,
        e.hot_money_net_value,
        e.hot_rank,
        e.hot_heat,
        e.hot_rank_change,
        e.skyrocket_rank,
        e.abnormal_monitor_type
      FROM enriched e;
    `);
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.enqueueWrite(async () => {
      await this.exec(
        `INSERT OR REPLACE INTO meta_kv (k, v) VALUES (${sqlLiteral(key)}, ${sqlLiteral(value)})`,
      );
    });
  }

  async getMeta(key: string): Promise<string | null> {
    const { rows } = await this.queryRows<{ v: string }>(
      `SELECT v FROM meta_kv WHERE k = ${sqlLiteral(key)} LIMIT 1`,
    );
    return rows[0]?.v ?? null;
  }

  async upsertTickers(
    items: Array<{
      thscode: string;
      ticker: string;
      name: string;
      exchange?: string | null;
      industry?: string | null;
      asset_type?: string | null;
      currency?: string | null;
      list_date?: string | null;
    }>,
  ): Promise<number> {
    if (items.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const now = Date.now();
      const chunkSize = 500;
      for (let i = 0; i < items.length; i += chunkSize) {
        const slice = items.slice(i, i + chunkSize);
        const values = slice
          .map(
            (r) =>
              `(${sqlLiteral(r.thscode)}, ${sqlLiteral(r.ticker)}, ${sqlLiteral(r.name)}, ${sqlLiteral(
                r.exchange ?? r.thscode.split('.')[1] ?? null,
              )}, ${sqlLiteral(r.industry ?? null)}, ${sqlLiteral(r.asset_type ?? 'a-share')}, ${sqlLiteral(
                r.currency ?? 'CNY',
              )}, ${sqlLiteral(r.list_date ?? null)}, ${now})`,
          )
          .join(',');
        await this.exec(`
          INSERT INTO tickers (thscode, ticker, name, exchange, industry, asset_type, currency, list_date, updated_at)
          VALUES ${values}
          ON CONFLICT (thscode) DO UPDATE SET
            name = EXCLUDED.name,
            exchange = COALESCE(EXCLUDED.exchange, tickers.exchange),
            industry = COALESCE(EXCLUDED.industry, tickers.industry),
            list_date = COALESCE(EXCLUDED.list_date, tickers.list_date),
            updated_at = EXCLUDED.updated_at;
        `);
      }
      return items.length;
    });
  }

  async upsertQuotesSnapshot(
    items: Array<{
      thscode: string;
      ticker?: string | null;
      last_price?: number | null;
      price_change?: number | null;
      price_change_ratio_pct?: number | null;
      open_price?: number | null;
      high_price?: number | null;
      low_price?: number | null;
      prev_price?: number | null;
      volume?: number | null;
      turnover?: number | null;
    }>,
    timestampMs: number | null,
  ): Promise<number> {
    if (items.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const ts = timestampMs ?? Date.now();
      const chunkSize = 500;
      for (let i = 0; i < items.length; i += chunkSize) {
        const slice = items.slice(i, i + chunkSize);
        const values = slice
          .map(
            (r) =>
              `(${sqlLiteral(r.thscode)}, ${sqlLiteral(
                r.ticker ?? r.thscode.split('.')[0],
              )}, ${sqlLiteral(r.last_price)}, ${sqlLiteral(r.price_change)}, ${sqlLiteral(
                r.price_change_ratio_pct,
              )}, ${sqlLiteral(r.open_price)}, ${sqlLiteral(r.high_price)}, ${sqlLiteral(
                r.low_price,
              )}, ${sqlLiteral(r.prev_price)}, ${sqlLiteral(r.volume)}, ${sqlLiteral(
                r.turnover,
              )}, ${ts})`,
          )
          .join(',');
        await this.exec(`
          INSERT OR REPLACE INTO quotes_snapshot
          (thscode, ticker, last_price, price_change, price_change_ratio_pct, open_price, high_price, low_price, prev_price, volume, turnover, snapshot_ts)
          VALUES ${values};
        `);
      }
      return items.length;
    });
  }

  async upsertValuations(
    items: Array<{
      thscode: string;
      ticker?: string | null;
      name?: string | null;
      pe_ttm?: number | null;
      pe_mrq?: number | null;
      pb_mrq?: number | null;
      ps_ttm?: number | null;
      pcf_ttm?: number | null;
    }>,
    timestampMs: number | null,
  ): Promise<number> {
    if (items.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const ts = timestampMs ?? Date.now();
      const chunkSize = 400;
      for (let i = 0; i < items.length; i += chunkSize) {
        const slice = items.slice(i, i + chunkSize);
        const values = slice
          .map(
            (r) =>
              `(${sqlLiteral(r.thscode)}, ${sqlLiteral(r.pe_ttm)}, ${sqlLiteral(
                r.pe_mrq,
              )}, ${sqlLiteral(r.pb_mrq)}, ${sqlLiteral(r.ps_ttm)}, ${sqlLiteral(r.pcf_ttm)}, ${ts})`,
          )
          .join(',');
        await this.exec(`
          INSERT OR REPLACE INTO valuations
          (thscode, pe_ttm, pe_mrq, pb_mrq, ps_ttm, pcf_ttm, snapshot_ts)
          VALUES ${values};
        `);

        const named = slice.filter((r) => r.name);
        if (named.length > 0) {
          const tickerVals = named
            .map(
              (r) =>
                `(${sqlLiteral(r.thscode)}, ${sqlLiteral(
                  r.ticker ?? r.thscode.split('.')[0],
                )}, ${sqlLiteral(r.name!)}, ${sqlLiteral(r.thscode.split('.')[1] ?? null)}, ${ts})`,
            )
            .join(',');
          await this.exec(`
            INSERT INTO tickers (thscode, ticker, name, exchange, updated_at)
            VALUES ${tickerVals}
            ON CONFLICT (thscode) DO UPDATE SET
              name = COALESCE(tickers.name, EXCLUDED.name);
          `);
        }
      }
      return items.length;
    });
  }

  async upsertAuctionSnapshots(
    items: Array<{
      thscode: string;
      auction_price?: number | null;
      auction_pct?: number | null;
      auction_volume?: number | null;
      auction_amount?: number | null;
      auction_unmatched?: number | null;
      auction_turnover_pct?: number | null;
      auction_yesterday_ratio_pct?: number | null;
      auction_volume_ratio?: number | null;
      pre_close_price?: number | null;
      float_market_cap?: number | null;
    }>,
    auctionPhase: string | null,
    timestampMs: number | null,
  ): Promise<number> {
    if (items.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const ts = timestampMs ?? Date.now();
      const chunkSize = 400;
      for (let i = 0; i < items.length; i += chunkSize) {
        const slice = items.slice(i, i + chunkSize);
        const values = slice
          .map(
            (r) =>
              `(${sqlLiteral(r.thscode)}, ${sqlLiteral(toNum(r.auction_price))}, ${sqlLiteral(
                toNum(r.auction_pct),
              )}, ${sqlLiteral(toNum(r.auction_volume))}, ${sqlLiteral(
                toNum(r.auction_amount),
              )}, ${sqlLiteral(toNum(r.auction_unmatched))}, ${sqlLiteral(
                toNum(r.auction_turnover_pct),
              )}, ${sqlLiteral(toNum(r.auction_yesterday_ratio_pct))}, ${sqlLiteral(
                toNum(r.auction_volume_ratio),
              )}, ${sqlLiteral(toNum(r.pre_close_price))}, ${sqlLiteral(
                toNum(r.float_market_cap),
              )}, ${sqlLiteral(auctionPhase ?? 'final')}, ${ts})`,
          )
          .join(',');
        await this.exec(`
          INSERT INTO auction_snapshots
          (thscode, auction_price, auction_pct, auction_volume, auction_amount, auction_unmatched,
           auction_turnover_pct, auction_yesterday_ratio_pct, auction_volume_ratio, pre_close_price,
           float_market_cap, auction_phase, snapshot_ts)
          VALUES ${values}
          ON CONFLICT (thscode) DO UPDATE SET
            auction_price = COALESCE(EXCLUDED.auction_price, auction_snapshots.auction_price),
            auction_pct = COALESCE(EXCLUDED.auction_pct, auction_snapshots.auction_pct),
            auction_volume = COALESCE(EXCLUDED.auction_volume, auction_snapshots.auction_volume),
            auction_amount = COALESCE(EXCLUDED.auction_amount, auction_snapshots.auction_amount),
            auction_unmatched = COALESCE(EXCLUDED.auction_unmatched, auction_snapshots.auction_unmatched),
            auction_turnover_pct = COALESCE(EXCLUDED.auction_turnover_pct, auction_snapshots.auction_turnover_pct),
            auction_yesterday_ratio_pct = COALESCE(EXCLUDED.auction_yesterday_ratio_pct, auction_snapshots.auction_yesterday_ratio_pct),
            auction_volume_ratio = COALESCE(EXCLUDED.auction_volume_ratio, auction_snapshots.auction_volume_ratio),
            pre_close_price = COALESCE(EXCLUDED.pre_close_price, auction_snapshots.pre_close_price),
            float_market_cap = COALESCE(EXCLUDED.float_market_cap, auction_snapshots.float_market_cap),
            auction_phase = EXCLUDED.auction_phase,
            snapshot_ts = EXCLUDED.snapshot_ts;
        `);
      }
      return items.length;
    });
  }

  async replaceLimitPoolSnapshot(
    items: Array<{
      thscode: string;
      pool_status: 'limit_up' | 'limit_down' | 'limit_break';
      continue_day_cnt?: number | null;
      continue_day_text?: string | null;
      seal_money?: number | null;
      max_seal_money?: number | null;
      open_times?: number | null;
      limit_time?: string | null;
      limit_reason?: string | null;
      turnover_ratio_pct?: number | null;
    }>,
    timestampMs: number | null,
  ): Promise<number> {
    return this.enqueueWrite(async () => {
      await this.exec(`DELETE FROM limit_pool_daily;`);
      if (items.length === 0) return 0;
      const ts = timestampMs ?? Date.now();
      const byCode = new Map<string, (typeof items)[number]>();
      for (const item of items) {
        if (item.thscode) byCode.set(item.thscode.toUpperCase(), item);
      }
      const deduped = Array.from(byCode.values());
      const chunkSize = 300;
      for (let i = 0; i < deduped.length; i += chunkSize) {
        const slice = deduped.slice(i, i + chunkSize);
        const values = slice
          .map((r) => {
            const isUp = r.pool_status === 'limit_up' ? 1 : 0;
            const isDown = r.pool_status === 'limit_down' ? 1 : 0;
            const isBreak = r.pool_status === 'limit_break' ? 1 : 0;
            return `(${sqlLiteral(r.thscode.toUpperCase())}, ${sqlLiteral(
              r.pool_status,
            )}, ${isUp}, ${isDown}, ${isBreak}, ${sqlLiteral(
              toNum(r.continue_day_cnt) ?? (isUp ? 1 : 0),
            )}, ${sqlLiteral(r.continue_day_text ?? null)}, ${sqlLiteral(
              toNum(r.seal_money),
            )}, ${sqlLiteral(toNum(r.max_seal_money))}, ${sqlLiteral(
              toNum(r.open_times),
            )}, ${sqlLiteral(r.limit_time ?? null)}, ${sqlLiteral(
              r.limit_reason ?? null,
            )}, ${sqlLiteral(toNum(r.turnover_ratio_pct))}, ${ts})`;
          })
          .join(',');
        await this.exec(`
          INSERT OR REPLACE INTO limit_pool_daily
          (thscode, pool_status, is_limit_up, is_limit_down, is_limit_break,
           continue_day_cnt, continue_day_text, seal_money, max_seal_money,
           open_times, limit_time, limit_reason, turnover_ratio_pct, updated_ts)
          VALUES ${values};
        `);
      }
      return deduped.length;
    });
  }

  async upsertDragonTigerItems(
    tradeDate: string | null,
    items: Array<{
      thscode: string;
      net_value?: number | null;
      net_rate?: number | null;
      buy_value?: number | null;
      sell_value?: number | null;
      org_net_value?: number | null;
      org_net_rate?: number | null;
      org_buy_num?: number | null;
      org_sell_num?: number | null;
      hot_money_net_value?: number | null;
      hot_money_net_rate?: number | null;
      limit_reason?: string | null;
      range_days?: number | null;
    }>,
    timestampMs?: number | null,
    clearBeforeInsert = false,
  ): Promise<number> {
    return this.enqueueWrite(async () => {
      if (clearBeforeInsert) {
        await this.exec(`DELETE FROM dragon_tiger_latest;`);
      }
      if (items.length === 0) return 0;
      const ts = timestampMs ?? Date.now();
      // Prefer range_days = 1 when duplicate entries exist for the same stock
      const byCode = new Map<string, (typeof items)[number]>();
      for (const item of items) {
        if (!item.thscode) continue;
        const code = item.thscode.toUpperCase();
        const prev = byCode.get(code);
        if (!prev || (prev.range_days === 3 && item.range_days === 1)) {
          byCode.set(code, {
            ...prev,
            ...item,
            org_net_value: item.org_net_value ?? prev?.org_net_value ?? null,
            org_net_rate: item.org_net_rate ?? prev?.org_net_rate ?? null,
          });
        } else if (item.org_net_value !== undefined && item.org_net_value !== null && prev.org_net_value == null) {
          byCode.set(code, {
            ...prev,
            org_net_value: item.org_net_value,
            org_net_rate: item.org_net_rate ?? prev.org_net_rate,
            org_buy_num: item.org_buy_num ?? prev.org_buy_num,
            org_sell_num: item.org_sell_num ?? prev.org_sell_num,
          });
        }
      }
      const deduped = Array.from(byCode.values());
      const chunkSize = 300;
      for (let i = 0; i < deduped.length; i += chunkSize) {
        const slice = deduped.slice(i, i + chunkSize);
        const values = slice
          .map((r) => {
            const netRate = toNum(r.net_rate);
            const orgRate = toNum(r.org_net_rate);
            const hmRate = toNum(r.hot_money_net_rate);
            return `(${sqlLiteral(r.thscode.toUpperCase())}, ${sqlLiteral(
              tradeDate,
            )}, ${sqlLiteral(toNum(r.net_value))}, ${sqlLiteral(
              netRate !== null ? netRate * 100.0 : null,
            )}, ${sqlLiteral(toNum(r.buy_value))}, ${sqlLiteral(
              toNum(r.sell_value),
            )}, ${sqlLiteral(toNum(r.org_net_value))}, ${sqlLiteral(
              orgRate !== null ? orgRate * 100.0 : null,
            )}, ${sqlLiteral(toNum(r.org_buy_num))}, ${sqlLiteral(
              toNum(r.org_sell_num),
            )}, ${sqlLiteral(toNum(r.hot_money_net_value))}, ${sqlLiteral(
              hmRate !== null ? hmRate * 100.0 : null,
            )}, ${sqlLiteral(r.limit_reason ?? null)}, ${sqlLiteral(
              toNum(r.range_days) ?? 1,
            )}, ${ts})`;
          })
          .join(',');
        await this.exec(`
          INSERT INTO dragon_tiger_latest
          (thscode, trade_date, lhb_net_value, lhb_net_rate_pct, lhb_buy_value, lhb_sell_value,
           org_net_value, org_net_rate_pct, org_buy_num, org_sell_num,
           hot_money_net_value, hot_money_net_rate_pct, limit_reason, range_days, updated_ts)
          VALUES ${values}
          ON CONFLICT (thscode) DO UPDATE SET
            trade_date = COALESCE(EXCLUDED.trade_date, dragon_tiger_latest.trade_date),
            lhb_net_value = COALESCE(EXCLUDED.lhb_net_value, dragon_tiger_latest.lhb_net_value),
            lhb_net_rate_pct = COALESCE(EXCLUDED.lhb_net_rate_pct, dragon_tiger_latest.lhb_net_rate_pct),
            lhb_buy_value = COALESCE(EXCLUDED.lhb_buy_value, dragon_tiger_latest.lhb_buy_value),
            lhb_sell_value = COALESCE(EXCLUDED.lhb_sell_value, dragon_tiger_latest.lhb_sell_value),
            org_net_value = COALESCE(EXCLUDED.org_net_value, dragon_tiger_latest.org_net_value),
            org_net_rate_pct = COALESCE(EXCLUDED.org_net_rate_pct, dragon_tiger_latest.org_net_rate_pct),
            org_buy_num = COALESCE(EXCLUDED.org_buy_num, dragon_tiger_latest.org_buy_num),
            org_sell_num = COALESCE(EXCLUDED.org_sell_num, dragon_tiger_latest.org_sell_num),
            hot_money_net_value = COALESCE(EXCLUDED.hot_money_net_value, dragon_tiger_latest.hot_money_net_value),
            hot_money_net_rate_pct = COALESCE(EXCLUDED.hot_money_net_rate_pct, dragon_tiger_latest.hot_money_net_rate_pct),
            limit_reason = COALESCE(EXCLUDED.limit_reason, dragon_tiger_latest.limit_reason),
            range_days = EXCLUDED.range_days,
            updated_ts = EXCLUDED.updated_ts;
        `);
      }
      return deduped.length;
    });
  }

  async replaceHotRankSnapshot(
    hotItems: Array<{
      thscode: string;
      rank: number;
      heat?: string | number | null;
      rank_change?: number | null;
      rank_trend?: string | null;
    }>,
    skyrocketItems: Array<{
      thscode: string;
      rank: number;
      heat?: string | number | null;
      rank_change?: number | null;
      rank_trend?: string | null;
    }>,
    timestampMs?: number | null,
  ): Promise<number> {
    return this.enqueueWrite(async () => {
      await this.exec(`DELETE FROM hot_rank_latest;`);
      const ts = timestampMs ?? Date.now();
      const merged = new Map<
        string,
        {
          thscode: string;
          hot_rank: number | null;
          hot_heat: number | null;
          hot_rank_change: number | null;
          hot_rank_trend: string | null;
          skyrocket_rank: number | null;
        }
      >();

      for (const h of hotItems) {
        if (!h.thscode) continue;
        const code = h.thscode.toUpperCase();
        merged.set(code, {
          thscode: code,
          hot_rank: toNum(h.rank),
          hot_heat: toNum(h.heat),
          hot_rank_change: toNum(h.rank_change),
          hot_rank_trend: h.rank_trend ?? null,
          skyrocket_rank: null,
        });
      }

      for (const s of skyrocketItems) {
        if (!s.thscode) continue;
        const code = s.thscode.toUpperCase();
        const prev = merged.get(code);
        merged.set(code, {
          thscode: code,
          hot_rank: prev?.hot_rank ?? null,
          hot_heat: prev?.hot_heat ?? toNum(s.heat),
          hot_rank_change: prev?.hot_rank_change ?? toNum(s.rank_change),
          hot_rank_trend: prev?.hot_rank_trend ?? s.rank_trend ?? null,
          skyrocket_rank: toNum(s.rank),
        });
      }

      const list = Array.from(merged.values());
      if (list.length === 0) return 0;
      const values = list
        .map(
          (r) =>
            `(${sqlLiteral(r.thscode)}, ${sqlLiteral(r.hot_rank)}, ${sqlLiteral(
              r.hot_heat,
            )}, ${sqlLiteral(r.hot_rank_change)}, ${sqlLiteral(
              r.hot_rank_trend,
            )}, ${sqlLiteral(r.skyrocket_rank)}, ${ts})`,
        )
        .join(',');
      await this.exec(`
        INSERT OR REPLACE INTO hot_rank_latest
        (thscode, hot_rank, hot_heat, hot_rank_change, hot_rank_trend, skyrocket_rank, updated_ts)
        VALUES ${values};
      `);
      return list.length;
    });
  }

  async upsertStockAnomalies(
    items: Array<{
      thscode: string;
      abnormal_monitor_type?: number | null;
      abnormal_monitor_label?: string | null;
      anomaly_tag?: string | null;
      anomaly_reason?: string | null;
      auction_warn_name?: string | null;
      auction_bid_change_pct?: number | null;
    }>,
    timestampMs?: number | null,
    clearBeforeInsert = false,
  ): Promise<number> {
    return this.enqueueWrite(async () => {
      if (clearBeforeInsert) {
        await this.exec(`DELETE FROM stock_anomalies_latest;`);
      }
      const valid = items.filter((r) => Boolean(r.thscode && r.thscode.trim()));
      if (valid.length === 0) return 0;
      const ts = timestampMs ?? Date.now();
      const byCode = new Map<string, (typeof valid)[number]>();
      for (const item of valid) {
        const code = item.thscode.trim().toUpperCase();
        const prev = byCode.get(code);
        byCode.set(code, {
          thscode: code,
          abnormal_monitor_type: item.abnormal_monitor_type ?? prev?.abnormal_monitor_type ?? null,
          abnormal_monitor_label: item.abnormal_monitor_label ?? prev?.abnormal_monitor_label ?? null,
          anomaly_tag: item.anomaly_tag ?? prev?.anomaly_tag ?? null,
          anomaly_reason: item.anomaly_reason ?? prev?.anomaly_reason ?? null,
          auction_warn_name: item.auction_warn_name ?? prev?.auction_warn_name ?? null,
          auction_bid_change_pct: item.auction_bid_change_pct ?? prev?.auction_bid_change_pct ?? null,
        });
      }
      const deduped = Array.from(byCode.values());
      const values = deduped
        .map(
          (r) =>
            `(${sqlLiteral(r.thscode)}, ${sqlLiteral(
              toNum(r.abnormal_monitor_type),
            )}, ${sqlLiteral(r.abnormal_monitor_label ?? null)}, ${sqlLiteral(
              r.anomaly_tag ?? null,
            )}, ${sqlLiteral(r.anomaly_reason ?? null)}, ${sqlLiteral(
              r.auction_warn_name ?? null,
            )}, ${sqlLiteral(toNum(r.auction_bid_change_pct))}, ${ts})`,
        )
        .join(',');
      await this.exec(`
        INSERT INTO stock_anomalies_latest
        (thscode, abnormal_monitor_type, abnormal_monitor_label, anomaly_tag, anomaly_reason,
         auction_warn_name, auction_bid_change_pct, updated_ts)
        VALUES ${values}
        ON CONFLICT (thscode) DO UPDATE SET
          abnormal_monitor_type = COALESCE(EXCLUDED.abnormal_monitor_type, stock_anomalies_latest.abnormal_monitor_type),
          abnormal_monitor_label = COALESCE(EXCLUDED.abnormal_monitor_label, stock_anomalies_latest.abnormal_monitor_label),
          anomaly_tag = COALESCE(EXCLUDED.anomaly_tag, stock_anomalies_latest.anomaly_tag),
          anomaly_reason = COALESCE(EXCLUDED.anomaly_reason, stock_anomalies_latest.anomaly_reason),
          auction_warn_name = COALESCE(EXCLUDED.auction_warn_name, stock_anomalies_latest.auction_warn_name),
          auction_bid_change_pct = COALESCE(EXCLUDED.auction_bid_change_pct, stock_anomalies_latest.auction_bid_change_pct),
          updated_ts = EXCLUDED.updated_ts;
      `);
      return deduped.length;
    });
  }

  async upsertThsIndices(
    items: Array<{ thscode: string; name: string }>,
    tag: string,
    timestampMs?: number | null,
  ): Promise<number> {
    if (items.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const ts = timestampMs ?? Date.now();
      const chunkSize = 400;
      for (let i = 0; i < items.length; i += chunkSize) {
        const slice = items.slice(i, i + chunkSize);
        const values = slice
          .map(
            (r) =>
              `(${sqlLiteral(r.thscode.toUpperCase())}, ${sqlLiteral(r.name)}, ${sqlLiteral(
                tag,
              )}, ${ts})`,
          )
          .join(',');
        await this.exec(`
          INSERT INTO ths_indices (index_code, name, tag, updated_ts)
          VALUES ${values}
          ON CONFLICT (index_code) DO UPDATE SET
            name = EXCLUDED.name,
            tag = EXCLUDED.tag,
            updated_ts = EXCLUDED.updated_ts;
        `);
      }
      return items.length;
    });
  }

  async upsertThsIndexQuotes(
    items: Array<{
      thscode: string;
      last_price?: number | null;
      price_change?: number | null;
      price_change_ratio_pct?: number | null;
      volume?: number | null;
      turnover?: number | null;
    }>,
    timestampMs?: number | null,
  ): Promise<number> {
    if (items.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const ts = timestampMs ?? Date.now();
      const chunkSize = 300;
      for (let i = 0; i < items.length; i += chunkSize) {
        const slice = items.slice(i, i + chunkSize);
        for (const item of slice) {
          await this.exec(`
            UPDATE ths_indices
            SET
              last_price = ${sqlLiteral(toNum(item.last_price))},
              price_change = ${sqlLiteral(toNum(item.price_change))},
              price_change_ratio_pct = ${sqlLiteral(toNum(item.price_change_ratio_pct))},
              volume = ${sqlLiteral(toNum(item.volume))},
              turnover = ${sqlLiteral(toNum(item.turnover))},
              updated_ts = ${ts}
            WHERE index_code = ${sqlLiteral(item.thscode.toUpperCase())};
          `);
        }
      }
      return items.length;
    });
  }

  async replaceThsIndexConstituents(
    indexCode: string,
    indexName: string,
    tag: string,
    members: Array<{ thscode: string; name?: string | null }>,
  ): Promise<number> {
    const cleanCode = indexCode.toUpperCase();
    return this.enqueueWrite(async () => {
      await this.exec(
        `DELETE FROM ths_index_constituents WHERE index_code = ${sqlLiteral(cleanCode)};`,
      );
      if (members.length === 0) return 0;
      const chunkSize = 500;
      for (let i = 0; i < members.length; i += chunkSize) {
        const slice = members.slice(i, i + chunkSize);
        const values = slice
          .map(
            (m) =>
              `(${sqlLiteral(cleanCode)}, ${sqlLiteral(m.thscode.toUpperCase())}, ${sqlLiteral(
                tag,
              )})`,
          )
          .join(',');
        await this.exec(`
          INSERT OR REPLACE INTO ths_index_constituents (index_code, thscode, tag)
          VALUES ${values};
        `);

        if (tag === 'industry') {
          const codeList = slice.map((m) => sqlLiteral(m.thscode.toUpperCase())).join(',');
          await this.exec(`
            UPDATE tickers
            SET industry = ${sqlLiteral(indexName)}
            WHERE thscode IN (${codeList}) AND (industry IS NULL OR industry = '');
          `);
        }
      }
      return members.length;
    });
  }

  /**
   * Purges synthetic seed-demo rows before the first live HiThink sync so random-walk
   * demo candles or statements never mix with real market records.
   */
  async purgeDemoDataIfActive(): Promise<boolean> {
    const isDemo = (await this.getMeta('is_demo_data')) === 'true';
    if (!isDemo) return false;
    return this.enqueueWrite(async () => {
      await this.exec(`
        DELETE FROM daily_bars;
        DELETE FROM adjustment_factors;
        DELETE FROM quotes_snapshot;
        DELETE FROM valuations;
        DELETE FROM auction_snapshots;
        DELETE FROM limit_pool_daily;
        DELETE FROM dragon_tiger_latest;
        DELETE FROM hot_rank_latest;
        DELETE FROM stock_anomalies_latest;
        DELETE FROM income_statements;
        DELETE FROM balance_sheets;
        DELETE FROM cash_flow_statements;
        DELETE FROM financial_indicators;
        DELETE FROM technical_factors;
        DELETE FROM tickers;
        INSERT OR REPLACE INTO meta_kv (k, v) VALUES ('is_demo_data', 'false');
      `);
      return true;
    });
  }

  async upsertDailyBars(
    thscode: string,
    bars: KlineBar[],
    adjusted = 'none',
  ): Promise<number> {
    if (bars.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const byDay = new Map<number, KlineBar>();
      for (const b of bars) {
        if (!Number.isFinite(b.date_ms)) continue;
        byDay.set(toShanghaiMidnightMs(b.date_ms), b);
      }
      const normalizedBars = Array.from(byDay.entries()).map(([dayMs, b]) => ({
        ...b,
        date_ms: dayMs,
      }));
      const chunkSize = 600;
      for (let i = 0; i < normalizedBars.length; i += chunkSize) {
        const slice = normalizedBars.slice(i, i + chunkSize);
        const values = slice
          .map(
            (b) =>
              `(${sqlLiteral(thscode)}, ${sqlLiteral(b.date_ms)}, ${sqlLiteral(
                b.open_price,
              )}, ${sqlLiteral(b.high_price)}, ${sqlLiteral(b.low_price)}, ${sqlLiteral(
                b.close_price,
              )}, ${sqlLiteral(b.volume)}, ${sqlLiteral(b.turnover)}, ${sqlLiteral(adjusted)})`,
          )
          .join(',');
        await this.exec(`
          INSERT OR REPLACE INTO daily_bars
          (thscode, date_ms, open_price, high_price, low_price, close_price, volume, turnover, adjusted)
          VALUES ${values};
        `);
      }
      return normalizedBars.length;
    });
  }

  async upsertStockAdjustmentFactors(
    thscode: string,
    items: Array<{
      ex_date_ms: number;
      dividend_per_share?: number | null;
      per_share_bonus?: number | null;
      allotment_ratio?: number | null;
      allotment_price?: number | null;
    }>,
  ): Promise<number> {
    const cleanCode = thscode.toUpperCase();
    return this.enqueueWrite(async () => {
      await this.exec(`DELETE FROM adjustment_factors WHERE thscode = ${sqlLiteral(cleanCode)};`);
      if (items.length === 0) return 0;
      const byDay = new Map<number, (typeof items)[number]>();
      for (const it of items) {
        if (Number.isFinite(it.ex_date_ms)) {
          byDay.set(toShanghaiMidnightMs(it.ex_date_ms), it);
        }
      }
      const deduped = Array.from(byDay.entries());
      if (deduped.length === 0) return 0;
      const values = deduped
        .map(
          ([dayMs, r]) =>
            `(${sqlLiteral(cleanCode)}, ${dayMs}, ${sqlLiteral(
              toNum(r.dividend_per_share) ?? 0,
            )}, ${sqlLiteral(toNum(r.per_share_bonus) ?? 0)}, ${sqlLiteral(
              toNum(r.allotment_ratio) ?? 0,
            )}, ${sqlLiteral(toNum(r.allotment_price) ?? 0)})`,
        )
        .join(',');
      await this.exec(`
        INSERT OR REPLACE INTO adjustment_factors
        (thscode, ex_date_ms, dividend_per_share, per_share_bonus, allotment_ratio, allotment_price)
        VALUES ${values};
      `);
      return deduped.length;
    });
  }

  async inspectParquetDailyWindow(parquetFilePath: string): Promise<{
    rowCount: number;
    minDateMs: number | null;
    maxDateMs: number | null;
  }> {
    const normalized = parquetFilePath.replace(/\\/g, '/');
    const dayExpr = sqlShanghaiMidnightExpr('date_ms');
    const { rows } = await this.queryRows<{
      cnt: number;
      min_ms: number | null;
      max_ms: number | null;
    }>(`
      SELECT
        CAST(COUNT(*) AS DOUBLE) AS cnt,
        CAST(MIN(${dayExpr}) AS DOUBLE) AS min_ms,
        CAST(MAX(${dayExpr}) AS DOUBLE) AS max_ms
      FROM read_parquet(${sqlLiteral(normalized)})
      WHERE thscode IS NOT NULL AND date_ms IS NOT NULL
    `);
    const r = rows[0];
    return {
      rowCount: Number(r?.cnt ?? 0),
      minDateMs: toNum(r?.min_ms),
      maxDateMs: toNum(r?.max_ms),
    };
  }

  async ingestParquetDailyBars(
    parquetFilePath: string,
    mode: 'full' | 'incremental' = 'full',
  ): Promise<number> {
    const normalized = parquetFilePath.replace(/\\/g, '/');
    const dayExpr = sqlShanghaiMidnightExpr('date_ms');
    const win = await this.inspectParquetDailyWindow(parquetFilePath);

    return this.enqueueWrite(async () => {
      if (win.minDateMs !== null && win.maxDateMs !== null) {
        if (mode === 'full') {
          // Full 10Y snapshot: wipe the entire daily_bars table first so zero leftover demo bars
          // (even on today's date after is_demo_data flipped false) or mixed-adjusted rows can survive.
          await this.exec(`DELETE FROM daily_bars;`);
        } else {
          // Incremental 10d window: mirror official marketdb parquet importer by replacing the exact date window cleanly.
          await this.exec(`
            DELETE FROM daily_bars
            WHERE date_ms BETWEEN ${win.minDateMs} AND ${win.maxDateMs};
          `);
        }
      }

      await this.exec(`
        INSERT OR REPLACE INTO daily_bars
        (thscode, date_ms, open_price, high_price, low_price, close_price, volume, turnover, adjusted)
        SELECT
          UPPER(TRIM(thscode)) AS thscode,
          ${dayExpr} AS date_ms,
          CAST(open_price AS DOUBLE),
          CAST(high_price AS DOUBLE),
          CAST(low_price AS DOUBLE),
          CAST(close_price AS DOUBLE),
          CAST(volume AS DOUBLE),
          CAST(turnover AS DOUBLE),
          'none' AS adjusted
        FROM read_parquet(${sqlLiteral(normalized)})
        WHERE thscode IS NOT NULL AND date_ms IS NOT NULL;
      `);
      return win.rowCount;
    });
  }

  async ingestParquetAdjustmentFactors(parquetFilePath: string): Promise<number> {
    const normalized = parquetFilePath.replace(/\\/g, '/');
    const exDayExpr = sqlShanghaiMidnightExpr('ex_date_ms');
    return this.enqueueWrite(async () => {
      // Official marketdb contract: adjustment-factors dump is always a full snapshot;
      // wipe previous events before inserting so upstream corrections stay deterministic.
      await this.exec(`DELETE FROM adjustment_factors;`);
      await this.exec(`
        INSERT OR REPLACE INTO adjustment_factors
        (thscode, ex_date_ms, dividend_per_share, per_share_bonus, allotment_ratio, allotment_price)
        SELECT
          UPPER(TRIM(thscode)) AS thscode,
          ${exDayExpr} AS ex_date_ms,
          CAST(COALESCE(dividend_per_share, 0) AS DOUBLE),
          CAST(COALESCE(per_share_bonus, 0) AS DOUBLE),
          CAST(COALESCE(allotment_ratio, 0) AS DOUBLE),
          CAST(COALESCE(allotment_price, 0) AS DOUBLE)
        FROM read_parquet(${sqlLiteral(normalized)})
        WHERE thscode IS NOT NULL AND ex_date_ms IS NOT NULL;
      `);
      const { rows } = await this.queryRows<{ cnt: number }>(
        `SELECT CAST(COUNT(*) AS DOUBLE) AS cnt FROM adjustment_factors`,
      );
      return Number(rows[0]?.cnt ?? 0);
    });
  }

  async upsertIncomeStatements(
    rows: Array<
      IncomeStatementRow & {
        thscode: string;
        period: string;
        report_date_ms?: number | null;
        operating_expenses?: number | null;
        interest_expenses?: number | null;
        income_tax_expense?: number | null;
      }
    >,
  ): Promise<number> {
    if (rows.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const chunkSize = 300;
      for (let i = 0; i < rows.length; i += chunkSize) {
        const slice = rows.slice(i, i + chunkSize);
        const values = slice
          .map(
            (r) =>
              `(${sqlLiteral(r.thscode)}, ${sqlLiteral(r.period)}, ${sqlLiteral(
                r.fiscal_year,
              )}, ${sqlLiteral(r.fiscal_period)}, ${sqlLiteral(r.period_end_ms)}, ${sqlLiteral(
                r.report_date_ms ?? r.period_end_ms,
              )}, ${sqlLiteral(r.operating_income)}, ${sqlLiteral(
                r.operating_costs,
              )}, ${sqlLiteral(r.operating_expenses ?? null)}, ${sqlLiteral(
                r.sales_fee,
              )}, ${sqlLiteral(r.manage_fee)}, ${sqlLiteral(
                r.research_and_development_expenses,
              )}, ${sqlLiteral(r.operating_profit)}, ${sqlLiteral(
                r.interest_expenses ?? null,
              )}, ${sqlLiteral(r.profit_total)}, ${sqlLiteral(
                r.income_tax_expense ?? null,
              )}, ${sqlLiteral(r.net_profit)}, ${sqlLiteral(
                r.parent_holder_net_profit,
              )}, ${sqlLiteral(r.basic_eps)})`,
          )
          .join(',');
        await this.exec(`
          INSERT OR REPLACE INTO income_statements
          (thscode, period, fiscal_year, fiscal_period, period_end_ms, report_date_ms,
           operating_income, operating_costs, operating_expenses, sales_fee, manage_fee,
           research_and_development_expenses, operating_profit, interest_expenses,
           profit_total, income_tax_expense, net_profit, parent_holder_net_profit, basic_eps)
          VALUES ${values};
        `);
      }
      return rows.length;
    });
  }

  async upsertBalanceSheets(
    rows: Array<
      BalanceSheetRow & {
        thscode: string;
        period: string;
        report_date_ms?: number | null;
      }
    >,
  ): Promise<number> {
    if (rows.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const chunkSize = 300;
      for (let i = 0; i < rows.length; i += chunkSize) {
        const slice = rows.slice(i, i + chunkSize);
        const values = slice
          .map(
            (r) =>
              `(${sqlLiteral(r.thscode)}, ${sqlLiteral(r.period)}, ${sqlLiteral(
                r.fiscal_year,
              )}, ${sqlLiteral(r.fiscal_period)}, ${sqlLiteral(r.period_end_ms)}, ${sqlLiteral(
                r.report_date_ms ?? r.period_end_ms,
              )}, ${sqlLiteral(r.assets_total)}, ${sqlLiteral(
                r.total_current_assets,
              )}, ${sqlLiteral(r.non_current_nets_total)}, ${sqlLiteral(r.cash)}, ${sqlLiteral(
                r.accounts_receivable,
              )}, ${sqlLiteral(r.total_debt)}, ${sqlLiteral(r.holder_equity_total)})`,
          )
          .join(',');
        await this.exec(`
          INSERT OR REPLACE INTO balance_sheets
          (thscode, period, fiscal_year, fiscal_period, period_end_ms, report_date_ms,
           assets_total, total_current_assets, non_current_nets_total, cash,
           accounts_receivable, total_debt, holder_equity_total)
          VALUES ${values};
        `);
      }
      return rows.length;
    });
  }

  async upsertCashFlows(
    rows: Array<
      CashFlowRow & {
        thscode: string;
        period: string;
        report_date_ms?: number | null;
      }
    >,
  ): Promise<number> {
    if (rows.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const chunkSize = 300;
      for (let i = 0; i < rows.length; i += chunkSize) {
        const slice = rows.slice(i, i + chunkSize);
        const values = slice
          .map(
            (r) =>
              `(${sqlLiteral(r.thscode)}, ${sqlLiteral(r.period)}, ${sqlLiteral(
                r.fiscal_year,
              )}, ${sqlLiteral(r.fiscal_period)}, ${sqlLiteral(r.period_end_ms)}, ${sqlLiteral(
                r.report_date_ms ?? r.period_end_ms,
              )}, ${sqlLiteral(r.act_cash_flow_net)}, ${sqlLiteral(
                r.invest_cash_flow_net,
              )}, ${sqlLiteral(r.financing_cash_flow_net)}, ${sqlLiteral(
                r.pay_fixed_assets_etc_cash,
              )}, ${sqlLiteral(r.pay_dividends_profits_interest_cash)}, ${sqlLiteral(
                r.cash_equivalents_net_addition,
              )})`,
          )
          .join(',');
        await this.exec(`
          INSERT OR REPLACE INTO cash_flow_statements
          (thscode, period, fiscal_year, fiscal_period, period_end_ms, report_date_ms,
           act_cash_flow_net, invest_cash_flow_net, financing_cash_flow_net,
           pay_fixed_assets_etc_cash, pay_dividends_profits_interest_cash,
           cash_equivalents_net_addition)
          VALUES ${values};
        `);
      }
      return rows.length;
    });
  }

  async upsertFinancialIndicators(
    thscode: string,
    report: string,
    abilities: Array<{
      ability: string;
      indicators: Array<{ index_id: string; value: string | number | null }>;
    }>,
  ): Promise<number> {
    const flat: Array<{ ability: string; index_id: string; val_num: number | null; raw_val: string | null }> = [];
    for (const block of abilities) {
      for (const ind of block.indicators ?? []) {
        const raw = ind.value === null || ind.value === undefined ? null : String(ind.value);
        const num = raw !== null ? Number(raw) : null;
        flat.push({
          ability: block.ability,
          index_id: ind.index_id,
          val_num: num !== null && Number.isFinite(num) ? num : null,
          raw_val: raw,
        });
      }
    }
    if (flat.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const values = flat
        .map(
          (item) =>
            `(${sqlLiteral(thscode)}, ${sqlLiteral(report)}, ${sqlLiteral(item.ability)}, ${sqlLiteral(
              item.index_id,
            )}, ${sqlLiteral(item.val_num)}, ${sqlLiteral(item.raw_val)})`,
        )
        .join(',');
      await this.exec(`
        INSERT OR REPLACE INTO financial_indicators
        (thscode, report, ability, index_id, val_num, raw_val)
        VALUES ${values};
      `);
      return flat.length;
    });
  }

  /**
   * Vectorized window-function computation of all technical, VWAP, oscillator, risk & money-flow factors in DuckDB.
   */
  async recomputeTechnicalFactors(): Promise<void> {
    await this.enqueueWrite(async () => {
      await this.exec(`
        DELETE FROM technical_factors;
        INSERT INTO technical_factors (
          thscode,
          bar_date_ms,
          bar_open,
          bar_high,
          bar_low,
          bar_close,
          bar_prev_close,
          bar_volume,
          bar_turnover,
          vwap_1d,
          vwap_5d,
          vwap_20d,
          vwap_60d,
          ma5,
          ma10,
          ma20,
          ma60,
          ma120,
          ma250,
          ret_5d,
          ret_10d,
          ret_20d,
          ret_60d,
          ret_120d,
          ret_250d,
          volatility_20d,
          volatility_60d,
          atr_14,
          rsi_14,
          mfi_14,
          cmf_20d,
          bb_width_pct,
          bb_pct_b,
          max_drawdown_60d_pct,
          sharpe_60d,
          vol_ratio_5d,
          turnover_ma20,
          high_52w_pct,
          low_52w_rebound_pct
        )
        WITH recent_bars AS (
          SELECT
            thscode,
            date_ms,
            open_price,
            high_price,
            low_price,
            close_price,
            volume,
            turnover,
            COALESCE(adjusted, 'none') AS adjusted,
            ROW_NUMBER() OVER (PARTITION BY thscode ORDER BY date_ms DESC) AS rev_rn
          FROM daily_bars
          WHERE close_price IS NOT NULL AND close_price > 0
        ),
        raw_trimmed AS (
          SELECT * FROM recent_bars WHERE rev_rn <= 265
        ),
        raw_with_prev AS (
          SELECT
            *,
            LAG(close_price, 1) OVER (PARTITION BY thscode ORDER BY date_ms ASC) AS raw_prev_close,
            LAG(date_ms, 1) OVER (PARTITION BY thscode ORDER BY date_ms ASC) AS prev_date_ms
          FROM raw_trimmed
        ),
        bar_event_ratios AS (
          SELECT
            k.thscode,
            k.date_ms,
            EXP(SUM(LN(
              (k.raw_prev_close * (1.0 + COALESCE(e.per_share_bonus, 0.0) + COALESCE(e.allotment_ratio, 0.0)))
              / NULLIF(
                  k.raw_prev_close - COALESCE(e.dividend_per_share, 0.0) + COALESCE(e.allotment_ratio, 0.0) * COALESCE(e.allotment_price, 0.0),
                  0.0
                )
            ))) AS day_ratio
          FROM raw_with_prev k
          JOIN adjustment_factors e
            ON e.thscode = k.thscode
           AND e.ex_date_ms <= k.date_ms
           AND k.prev_date_ms IS NOT NULL
           AND e.ex_date_ms > k.prev_date_ms
          WHERE k.adjusted <> 'forward'
            AND k.raw_prev_close > 0
            AND (k.raw_prev_close - COALESCE(e.dividend_per_share, 0.0) + COALESCE(e.allotment_ratio, 0.0) * COALESCE(e.allotment_price, 0.0)) > 0
          GROUP BY k.thscode, k.date_ms
        ),
        backward_calc AS (
          SELECT
            k.*,
            EXP(SUM(LN(COALESCE(r.day_ratio, 1.0))) OVER (
              PARTITION BY k.thscode
              ORDER BY k.date_ms ASC
              ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            )) AS bwd_factor
          FROM raw_with_prev k
          LEFT JOIN bar_event_ratios r ON r.thscode = k.thscode AND r.date_ms = k.date_ms
        ),
        qfq_norm AS (
          SELECT
            b.*,
            b.bwd_factor / NULLIF(
              LAST_VALUE(b.bwd_factor) OVER (
                PARTITION BY b.thscode
                ORDER BY b.date_ms ASC
                ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
              ),
              0.0
            ) AS qfq_factor
          FROM backward_calc b
        ),
        trimmed AS (
          SELECT
            thscode,
            date_ms,
            open_price * COALESCE(qfq_factor, 1.0) AS open_price,
            high_price * COALESCE(qfq_factor, 1.0) AS high_price,
            low_price * COALESCE(qfq_factor, 1.0) AS low_price,
            close_price * COALESCE(qfq_factor, 1.0) AS close_price,
            CASE
              WHEN COALESCE(qfq_factor, 1.0) > 0
              THEN volume / COALESCE(qfq_factor, 1.0)
              ELSE volume
            END AS volume,
            turnover,
            rev_rn
          FROM qfq_norm
        ),
        step1 AS (
          SELECT
            thscode,
            date_ms,
            open_price,
            high_price,
            low_price,
            close_price,
            volume,
            turnover,
            rev_rn,
            (COALESCE(high_price, close_price) + COALESCE(low_price, close_price) + close_price) / 3.0 AS typical_price,
            LAG(close_price, 1) OVER w_ord AS prev1,
            LAG(close_price, 5) OVER w_ord AS prev5,
            LAG(close_price, 10) OVER w_ord AS prev10,
            LAG(close_price, 20) OVER w_ord AS prev20,
            LAG(close_price, 60) OVER w_ord AS prev60,
            LAG(close_price, 120) OVER w_ord AS prev120,
            LAG(close_price, 250) OVER w_ord AS prev250,
            LAG((COALESCE(high_price, close_price) + COALESCE(low_price, close_price) + close_price) / 3.0, 1) OVER w_ord AS prev_tp
          FROM trimmed
          WINDOW w_ord AS (PARTITION BY thscode ORDER BY date_ms ASC)
        ),
        step2 AS (
          SELECT
            *,
            CASE WHEN prev1 > 0 THEN (close_price - prev1) / prev1 ELSE NULL END AS daily_ret,
            GREATEST(close_price - COALESCE(prev1, close_price), 0.0) AS gain_1d,
            GREATEST(COALESCE(prev1, close_price) - close_price, 0.0) AS loss_1d,
            GREATEST(
              COALESCE(high_price - low_price, 0.0),
              ABS(COALESCE(high_price, close_price) - COALESCE(prev1, close_price)),
              ABS(COALESCE(low_price, close_price) - COALESCE(prev1, close_price))
            ) AS true_range,
            CASE
              WHEN high_price IS NOT NULL AND low_price IS NOT NULL AND high_price > low_price
              THEN (((close_price - low_price) - (high_price - close_price)) / (high_price - low_price)) * COALESCE(volume, 0.0)
              ELSE 0.0
            END AS cmf_mfv,
            CASE
              WHEN prev_tp IS NOT NULL AND typical_price > prev_tp
              THEN typical_price * COALESCE(volume, 0.0)
              ELSE 0.0
            END AS pos_mf,
            CASE
              WHEN prev_tp IS NOT NULL AND typical_price < prev_tp
              THEN typical_price * COALESCE(volume, 0.0)
              ELSE 0.0
            END AS neg_mf,
            MAX(close_price) OVER (
              PARTITION BY thscode
              ORDER BY date_ms ASC
              ROWS BETWEEN 59 PRECEDING AND CURRENT ROW
            ) AS rolling_peak_60
          FROM step1
        ),
        calc AS (
          SELECT
            thscode,
            date_ms,
            open_price,
            high_price,
            low_price,
            close_price,
            volume,
            turnover,
            rev_rn,
            prev1,
            prev5,
            prev10,
            prev20,
            prev60,
            prev120,
            prev250,
            AVG(close_price) OVER w5 AS ma5,
            AVG(close_price) OVER w10 AS ma10,
            AVG(close_price) OVER w20 AS ma20,
            AVG(close_price) OVER w60 AS ma60,
            AVG(close_price) OVER w120 AS ma120,
            AVG(close_price) OVER w250 AS ma250,
            STDDEV_SAMP(close_price) OVER w20 AS std_close20,
            SUM(turnover) OVER w5 / NULLIF(SUM(volume) OVER w5, 0.0) AS vwap_5d,
            SUM(turnover) OVER w20 / NULLIF(SUM(volume) OVER w20, 0.0) AS vwap_20d,
            SUM(turnover) OVER w60 / NULLIF(SUM(volume) OVER w60, 0.0) AS vwap_60d,
            AVG(volume) OVER w5 AS avg_vol5,
            AVG(turnover) OVER w20 AS turnover_ma20,
            AVG(true_range) OVER w14 AS atr_14,
            AVG(gain_1d) OVER w14 AS avg_gain14,
            AVG(loss_1d) OVER w14 AS avg_loss14,
            SUM(cmf_mfv) OVER w20 / NULLIF(SUM(volume) OVER w20, 0.0) AS cmf_20d,
            SUM(pos_mf) OVER w14 AS sum_pos_mf14,
            SUM(neg_mf) OVER w14 AS sum_neg_mf14,
            MAX(high_price) OVER w250 AS high_250,
            MIN(low_price) OVER w250 AS low_250,
            MAX(
              CASE
                WHEN rolling_peak_60 > 0
                THEN ((rolling_peak_60 - close_price) / rolling_peak_60) * 100.0
                ELSE 0.0
              END
            ) OVER w60 AS max_drawdown_60d_pct,
            STDDEV_SAMP(daily_ret) OVER w20 * SQRT(250.0) * 100.0 AS volatility_20d,
            STDDEV_SAMP(daily_ret) OVER w60 * SQRT(250.0) * 100.0 AS volatility_60d,
            (AVG(daily_ret) OVER w60 / NULLIF(STDDEV_SAMP(daily_ret) OVER w60, 0.0)) * SQRT(250.0) AS sharpe_60d
          FROM step2
          WINDOW
            w5   AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 4 PRECEDING AND CURRENT ROW),
            w10  AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 9 PRECEDING AND CURRENT ROW),
            w14  AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 13 PRECEDING AND CURRENT ROW),
            w20  AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 19 PRECEDING AND CURRENT ROW),
            w60  AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 59 PRECEDING AND CURRENT ROW),
            w120 AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 119 PRECEDING AND CURRENT ROW),
            w250 AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 249 PRECEDING AND CURRENT ROW)
        )
        SELECT
          c.thscode,
          c.date_ms AS bar_date_ms,
          c.open_price AS bar_open,
          c.high_price AS bar_high,
          c.low_price AS bar_low,
          c.close_price AS bar_close,
          c.prev1 AS bar_prev_close,
          c.volume AS bar_volume,
          c.turnover AS bar_turnover,
          CASE WHEN c.volume > 0 AND c.turnover IS NOT NULL THEN c.turnover / c.volume ELSE c.close_price END AS vwap_1d,
          c.vwap_5d,
          c.vwap_20d,
          c.vwap_60d,
          c.ma5,
          c.ma10,
          c.ma20,
          c.ma60,
          c.ma120,
          c.ma250,
          CASE WHEN c.prev5 > 0 THEN ((c.close_price - c.prev5) / c.prev5) * 100.0 ELSE NULL END AS ret_5d,
          CASE WHEN c.prev10 > 0 THEN ((c.close_price - c.prev10) / c.prev10) * 100.0 ELSE NULL END AS ret_10d,
          CASE WHEN c.prev20 > 0 THEN ((c.close_price - c.prev20) / c.prev20) * 100.0 ELSE NULL END AS ret_20d,
          CASE WHEN c.prev60 > 0 THEN ((c.close_price - c.prev60) / c.prev60) * 100.0 ELSE NULL END AS ret_60d,
          CASE WHEN c.prev120 > 0 THEN ((c.close_price - c.prev120) / c.prev120) * 100.0 ELSE NULL END AS ret_120d,
          CASE WHEN c.prev250 > 0 THEN ((c.close_price - c.prev250) / c.prev250) * 100.0 ELSE NULL END AS ret_250d,
          c.volatility_20d,
          c.volatility_60d,
          c.atr_14,
          (100.0 * c.avg_gain14) / NULLIF(c.avg_gain14 + c.avg_loss14, 0.0) AS rsi_14,
          (100.0 * c.sum_pos_mf14) / NULLIF(c.sum_pos_mf14 + c.sum_neg_mf14, 0.0) AS mfi_14,
          c.cmf_20d,
          CASE
            WHEN c.ma20 > 0 AND c.std_close20 IS NOT NULL
            THEN (4.0 * c.std_close20 / c.ma20) * 100.0
            ELSE NULL
          END AS bb_width_pct,
          CASE
            WHEN c.std_close20 > 0 AND c.ma20 IS NOT NULL
            THEN ((c.close_price - (c.ma20 - 2.0 * c.std_close20)) / (4.0 * c.std_close20)) * 100.0
            ELSE NULL
          END AS bb_pct_b,
          c.max_drawdown_60d_pct,
          c.sharpe_60d,
          CASE WHEN c.avg_vol5 > 0 THEN c.volume / c.avg_vol5 ELSE NULL END AS vol_ratio_5d,
          c.turnover_ma20,
          CASE WHEN c.high_250 > 0 THEN (c.close_price / c.high_250) * 100.0 ELSE NULL END AS high_52w_pct,
          CASE WHEN c.low_250 > 0 THEN ((c.close_price - c.low_250) / c.low_250) * 100.0 ELSE NULL END AS low_52w_rebound_pct
        FROM calc c
        WHERE c.rev_rn = 1;
      `);
    });
  }

  async toggleWatchlist(thscode: string, forceState?: boolean): Promise<boolean> {
    return this.enqueueWrite(async () => {
      const { rows } = await this.queryRows<{ cnt: number }>(
        `SELECT CAST(COUNT(*) AS DOUBLE) AS cnt FROM watchlist WHERE thscode = ${sqlLiteral(thscode)}`,
      );
      const exists = Number(rows[0]?.cnt ?? 0) > 0;
      const target = forceState !== undefined ? forceState : !exists;
      if (target) {
        await this.exec(
          `INSERT OR REPLACE INTO watchlist (thscode, added_at) VALUES (${sqlLiteral(thscode)}, ${Date.now()})`,
        );
      } else {
        await this.exec(`DELETE FROM watchlist WHERE thscode = ${sqlLiteral(thscode)}`);
      }
      return target;
    });
  }

  async addBatchToWatchlist(thscodes: string[]): Promise<number> {
    if (thscodes.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const now = Date.now();
      const values = thscodes.map((c) => `(${sqlLiteral(c)}, ${now})`).join(',');
      await this.exec(`INSERT OR REPLACE INTO watchlist (thscode, added_at) VALUES ${values}`);
      return thscodes.length;
    });
  }

  async getPinganInsights(thscodes: string[]): Promise<PinganAiInsight[]> {
    if (thscodes.length === 0) return [];
    const { rows } = await this.queryRows<{ payload: string }>(
      `SELECT payload FROM pingan_ai_insights WHERE thscode IN (${thscodes.map(sqlLiteral).join(',')})`,
    );
    return rows.map((r) => JSON.parse(r.payload) as PinganAiInsight);
  }

  async upsertPinganInsights(insights: PinganAiInsight[]): Promise<void> {
    if (insights.length === 0) return;
    await this.enqueueWrite(() =>
      this.exec(`
        INSERT OR REPLACE INTO pingan_ai_insights (thscode, payload, fetched_ts)
        VALUES ${insights
          .map((i) => `(${sqlLiteral(i.thscode)}, ${sqlLiteral(JSON.stringify(i))}, ${i.fetchedAtMs})`)
          .join(',')};
      `),
    );
  }

  async deletePinganInsights(thscodes: string[]): Promise<void> {
    if (thscodes.length === 0) return;
    await this.enqueueWrite(() =>
      this.exec(
        `DELETE FROM pingan_ai_insights WHERE thscode IN (${thscodes.map(sqlLiteral).join(',')})`,
      ),
    );
  }

  async getCoverageStats(): Promise<DbCoverageStats> {
    const isDemo = (await this.getMeta('is_demo_data')) === 'true';
    const { rows } = await this.queryRows<Record<string, unknown>>(`
      WITH bar_agg AS (
        SELECT
          COUNT(*) AS bar_cnt,
          COUNT(DISTINCT thscode) AS bar_stocks,
          MIN(date_ms) AS earliest_bar_ms,
          MAX(date_ms) AS latest_bar_ms,
          SUM(CASE WHEN COALESCE(adjusted, 'none') <> 'none' THEN 1 ELSE 0 END) AS mixed_adj_cnt
        FROM daily_bars
      ),
      per_stock_max AS (
        SELECT thscode, MAX(date_ms) AS max_ms
        FROM daily_bars
        GROUP BY thscode
      )
      SELECT
        CAST((SELECT COUNT(*) FROM tickers) AS DOUBLE) AS ticker_cnt,
        CAST((SELECT COUNT(*) FROM quotes_snapshot) AS DOUBLE) AS quote_cnt,
        CAST((SELECT MAX(snapshot_ts) FROM quotes_snapshot) AS DOUBLE) AS latest_quote_ts,
        CAST((SELECT bar_cnt FROM bar_agg) AS DOUBLE) AS bar_cnt,
        CAST((SELECT bar_stocks FROM bar_agg) AS DOUBLE) AS bar_stocks,
        CAST((SELECT earliest_bar_ms FROM bar_agg) AS DOUBLE) AS earliest_bar_ms,
        CAST((SELECT latest_bar_ms FROM bar_agg) AS DOUBLE) AS latest_bar_ms,
        CAST((SELECT mixed_adj_cnt FROM bar_agg) AS DOUBLE) AS mixed_adj_cnt,
        CAST((
          SELECT COUNT(*)
          FROM per_stock_max p, bar_agg b
          WHERE b.latest_bar_ms IS NOT NULL AND p.max_ms >= (b.latest_bar_ms - 5 * 86400000)
        ) AS DOUBLE) AS uptodate_stocks,
        CAST((SELECT COUNT(*) FROM adjustment_factors) AS DOUBLE) AS adj_event_cnt,
        CAST((SELECT COUNT(*) FROM valuations) AS DOUBLE) AS val_cnt,
        CAST((SELECT COUNT(*) FROM income_statements) AS DOUBLE) AS inc_cnt,
        CAST((SELECT COUNT(*) FROM balance_sheets) AS DOUBLE) AS bal_cnt,
        CAST((SELECT COUNT(*) FROM cash_flow_statements) AS DOUBLE) AS cf_cnt,
        CAST((SELECT COUNT(DISTINCT thscode) FROM financial_indicators) AS DOUBLE) AS ind_stocks,
        CAST((SELECT COUNT(*) FROM watchlist) AS DOUBLE) AS watch_cnt,
        CAST((SELECT COUNT(*) FROM auction_snapshots) AS DOUBLE) AS auc_cnt,
        CAST((SELECT COUNT(*) FROM limit_pool_daily) AS DOUBLE) AS lim_cnt,
        CAST((SELECT COUNT(*) FROM dragon_tiger_latest) AS DOUBLE) AS lhb_cnt,
        CAST((SELECT COUNT(*) FROM hot_rank_latest) AS DOUBLE) AS hot_cnt,
        CAST((SELECT COUNT(*) FROM ths_indices) AS DOUBLE) AS idx_cnt
    `);
    const r = rows[0] ?? {};
    const dailyBarStocks = Number(r.bar_stocks ?? 0);
    const upToDateBarStocks = Number(r.uptodate_stocks ?? 0);
    return {
      dbPath: this.dbPath,
      isDemoData: isDemo,
      tickerCount: Number(r.ticker_cnt ?? 0),
      quoteCount: Number(r.quote_cnt ?? 0),
      latestQuoteTimeMs: toNum(r.latest_quote_ts),
      dailyBarCount: Number(r.bar_cnt ?? 0),
      dailyBarStocks,
      earliestBarDateMs: toNum(r.earliest_bar_ms),
      latestBarDateMs: toNum(r.latest_bar_ms),
      upToDateBarStocks,
      laggingBarStocks: Math.max(0, dailyBarStocks - upToDateBarStocks),
      mixedAdjustBarCount: Number(r.mixed_adj_cnt ?? 0),
      adjustmentEventCount: Number(r.adj_event_cnt ?? 0),
      valuationCount: Number(r.val_cnt ?? 0),
      incomeCount: Number(r.inc_cnt ?? 0),
      balanceCount: Number(r.bal_cnt ?? 0),
      cashflowCount: Number(r.cf_cnt ?? 0),
      indicatorStockCount: Number(r.ind_stocks ?? 0),
      watchlistCount: Number(r.watch_cnt ?? 0),
      auctionCount: Number(r.auc_cnt ?? 0),
      limitPoolCount: Number(r.lim_cnt ?? 0),
      dragonTigerCount: Number(r.lhb_cnt ?? 0),
      hotStockCount: Number(r.hot_cnt ?? 0),
      sectorIndexCount: Number(r.idx_cnt ?? 0),
    };
  }

  static normalizeFactorRow(raw: Record<string, unknown>): StockFactorRow {
    const closeVal = toNum(raw.close) ?? toNum(raw.last_price);
    return {
      thscode: String(raw.thscode ?? ''),
      ticker: String(raw.ticker ?? ''),
      name: String(raw.name ?? ''),
      exchange: raw.exchange ? String(raw.exchange) : null,
      industry: raw.industry ? String(raw.industry) : null,
      list_date: raw.list_date ? String(raw.list_date) : null,
      in_watchlist: Boolean(raw.in_watchlist),
      last_price: toNum(raw.last_price) ?? closeVal,
      close: closeVal,
      bar_close: toNum(raw.bar_close),
      price_change: toNum(raw.price_change),
      price_change_ratio_pct: toNum(raw.price_change_ratio_pct),
      open_price: toNum(raw.open_price),
      high_price: toNum(raw.high_price),
      low_price: toNum(raw.low_price),
      prev_price: toNum(raw.prev_price),
      vwap: toNum(raw.vwap),
      vwap_bias_pct: toNum(raw.vwap_bias_pct),
      amplitude_pct: toNum(raw.amplitude_pct),
      gap_pct: toNum(raw.gap_pct),
      intraday_ret_pct: toNum(raw.intraday_ret_pct),
      close_position_pct: toNum(raw.close_position_pct),
      volume: toNum(raw.volume),
      turnover: toNum(raw.turnover),
      float_market_cap: toNum(raw.float_market_cap),
      implied_market_cap: toNum(raw.implied_market_cap),
      turnover_rate_pct: toNum(raw.turnover_rate_pct),
      ma5: toNum(raw.ma5),
      ma10: toNum(raw.ma10),
      ma20: toNum(raw.ma20),
      ma60: toNum(raw.ma60),
      ma120: toNum(raw.ma120),
      ma250: toNum(raw.ma250),
      vwap_5d: toNum(raw.vwap_5d),
      vwap_20d: toNum(raw.vwap_20d),
      vwap_60d: toNum(raw.vwap_60d),
      vwap20_bias_pct: toNum(raw.vwap20_bias_pct),
      ma20_bias_pct: toNum(raw.ma20_bias_pct),
      ma60_bias_pct: toNum(raw.ma60_bias_pct),
      ret_5d: toNum(raw.ret_5d),
      ret_10d: toNum(raw.ret_10d),
      ret_20d: toNum(raw.ret_20d),
      ret_60d: toNum(raw.ret_60d),
      ret_120d: toNum(raw.ret_120d),
      ret_250d: toNum(raw.ret_250d),
      volatility_20d: toNum(raw.volatility_20d),
      volatility_60d: toNum(raw.volatility_60d),
      atr_14: toNum(raw.atr_14),
      atr_pct: toNum(raw.atr_pct),
      rsi_14: toNum(raw.rsi_14),
      mfi_14: toNum(raw.mfi_14),
      cmf_20d: toNum(raw.cmf_20d),
      bb_width_pct: toNum(raw.bb_width_pct),
      bb_pct_b: toNum(raw.bb_pct_b),
      max_drawdown_60d_pct: toNum(raw.max_drawdown_60d_pct),
      sharpe_60d: toNum(raw.sharpe_60d),
      vol_ratio_5d: toNum(raw.vol_ratio_5d),
      turnover_ma20: toNum(raw.turnover_ma20),
      high_52w_pct: toNum(raw.high_52w_pct),
      low_52w_rebound_pct: toNum(raw.low_52w_rebound_pct),
      industry_change_pct: toNum(raw.industry_change_pct),
      alpha_vs_industry_pct: toNum(raw.alpha_vs_industry_pct),
      pe_ttm: toNum(raw.pe_ttm),
      pe_mrq: toNum(raw.pe_mrq),
      pb_mrq: toNum(raw.pb_mrq),
      ps_ttm: toNum(raw.ps_ttm),
      pcf_ttm: toNum(raw.pcf_ttm),
      ep_yield_pct: toNum(raw.ep_yield_pct),
      bp_yield_pct: toNum(raw.bp_yield_pct),
      peg_ratio: toNum(raw.peg_ratio),
      fcf_yield_pct: toNum(raw.fcf_yield_pct),
      dividend_payout_yield_pct: toNum(raw.dividend_payout_yield_pct),
      latest_report: raw.latest_report ? String(raw.latest_report) : null,
      roe: toNum(raw.roe),
      deduct_roe: toNum(raw.deduct_roe),
      roa: toNum(raw.roa),
      gross_margin: toNum(raw.gross_margin),
      net_margin: toNum(raw.net_margin),
      revenue_yoy: toNum(raw.revenue_yoy),
      net_profit_yoy: toNum(raw.net_profit_yoy),
      operating_profit_yoy: toNum(raw.operating_profit_yoy),
      assets_growth_yoy: toNum(raw.assets_growth_yoy),
      debt_to_assets: toNum(raw.debt_to_assets),
      long_term_debt_equity_ratio: toNum(raw.long_term_debt_equity_ratio),
      current_ratio: toNum(raw.current_ratio),
      quick_ratio: toNum(raw.quick_ratio),
      cash_ratio: toNum(raw.cash_ratio),
      earned_interest_multiple: toNum(raw.earned_interest_multiple),
      asset_turnover: toNum(raw.asset_turnover),
      inventory_turnover: toNum(raw.inventory_turnover),
      current_asset_turnover: toNum(raw.current_asset_turnover),
      ar_turnover: toNum(raw.ar_turnover),
      ocf_yoy: toNum(raw.ocf_yoy),
      net_profit_cash_content: toNum(raw.net_profit_cash_content),
      ocf_to_revenue: toNum(raw.ocf_to_revenue),
      cash_operating_index: toNum(raw.cash_operating_index),
      cash_meet_invest_ratio: toNum(raw.cash_meet_invest_ratio),
      operating_income: toNum(raw.operating_income),
      operating_profit: toNum(raw.operating_profit),
      parent_holder_net_profit: toNum(raw.parent_holder_net_profit),
      research_and_development_expenses: toNum(raw.research_and_development_expenses),
      rd_ratio_pct: toNum(raw.rd_ratio_pct),
      expense_ratio_pct: toNum(raw.expense_ratio_pct),
      act_cash_flow_net: toNum(raw.act_cash_flow_net),
      fcf: toNum(raw.fcf),
      cash: toNum(raw.cash),
      accounts_receivable: toNum(raw.accounts_receivable),
      cash_to_assets_pct: toNum(raw.cash_to_assets_pct),
      ar_to_revenue_pct: toNum(raw.ar_to_revenue_pct),
      assets_total: toNum(raw.assets_total),
      total_debt: toNum(raw.total_debt),
      holder_equity_total: toNum(raw.holder_equity_total),
      basic_eps: toNum(raw.basic_eps),
      auction_price: toNum(raw.auction_price),
      auction_pct: toNum(raw.auction_pct),
      auction_volume: toNum(raw.auction_volume),
      auction_amount: toNum(raw.auction_amount),
      auction_unmatched: toNum(raw.auction_unmatched),
      auction_turnover_pct: toNum(raw.auction_turnover_pct),
      auction_yesterday_ratio_pct: toNum(raw.auction_yesterday_ratio_pct),
      auction_volume_ratio: toNum(raw.auction_volume_ratio),
      is_limit_up: toNum(raw.is_limit_up),
      is_limit_down: toNum(raw.is_limit_down),
      is_limit_break: toNum(raw.is_limit_break),
      limit_up_days: toNum(raw.limit_up_days),
      seal_money: toNum(raw.seal_money),
      max_seal_money: toNum(raw.max_seal_money),
      limit_open_times: toNum(raw.limit_open_times),
      lhb_net_value: toNum(raw.lhb_net_value),
      lhb_net_rate_pct: toNum(raw.lhb_net_rate_pct),
      org_net_value: toNum(raw.org_net_value),
      org_net_rate_pct: toNum(raw.org_net_rate_pct),
      hot_money_net_value: toNum(raw.hot_money_net_value),
      hot_rank: toNum(raw.hot_rank),
      hot_heat: toNum(raw.hot_heat),
      hot_rank_change: toNum(raw.hot_rank_change),
      skyrocket_rank: toNum(raw.skyrocket_rank),
      abnormal_monitor_type: toNum(raw.abnormal_monitor_type),
      model_score: raw.model_score !== undefined ? toNum(raw.model_score) : undefined,
    };
  }

  async getStockDetailBundle(
    thscode: string,
    period: 'annual' | 'quarterly' = 'quarterly',
    adjust: KlineAdjustMode = 'forward',
    maxBars = 3000,
  ): Promise<StockDetailBundle> {
    const codeLit = sqlLiteral(thscode);
    const periodLit = sqlLiteral(period);
    const safeLimit = Math.max(60, Math.min(6000, Math.floor(Number(maxBars) || 3000)));

    const [ovRes, barRes, barMetaRes, adjEventsRes, liveQuoteRes, indRepRes, incRes, balRes, cfRes, specRes] =
      await Promise.all([
        this.queryRows<Record<string, unknown>>(
          `SELECT * FROM v_stock_factors WHERE thscode = ${codeLit} LIMIT 1`,
        ),
        // CRITICAL FIX: Select the MOST RECENT safeLimit bars (ORDER BY date_ms DESC LIMIT safeLimit)
        // and then sort ascending for chart rendering, never truncating away recent years!
        this.queryRows<Record<string, unknown>>(`
          SELECT
            CAST(date_ms AS DOUBLE) AS date_ms,
            open_price, high_price, low_price, close_price, volume, turnover, adjusted
          FROM (
            SELECT
              date_ms, open_price, high_price, low_price, close_price, volume, turnover, adjusted
            FROM daily_bars
            WHERE thscode = ${codeLit} AND close_price IS NOT NULL AND close_price > 0
            ORDER BY date_ms DESC
            LIMIT ${safeLimit}
          ) recent_k
          ORDER BY date_ms ASC
        `),
        this.queryRows<Record<string, unknown>>(`
          SELECT
            CAST(COUNT(*) AS DOUBLE) AS total_cnt,
            CAST(MIN(date_ms) AS DOUBLE) AS min_ms,
            CAST(MAX(date_ms) AS DOUBLE) AS max_ms
          FROM daily_bars
          WHERE thscode = ${codeLit} AND close_price IS NOT NULL AND close_price > 0
        `),
        this.queryRows<Record<string, unknown>>(`
          SELECT
            CAST(ex_date_ms AS DOUBLE) AS ex_date_ms,
            dividend_per_share,
            per_share_bonus,
            allotment_ratio,
            allotment_price
          FROM adjustment_factors
          WHERE thscode = ${codeLit}
          ORDER BY ex_date_ms ASC
        `),
        this.queryRows<Record<string, unknown>>(`
          SELECT
            last_price, open_price, high_price, low_price, volume, turnover,
            CAST(snapshot_ts AS DOUBLE) AS snapshot_ts
          FROM quotes_snapshot
          WHERE thscode = ${codeLit}
          LIMIT 1
        `),
        this.queryRows<{ report: string }>(
          `SELECT MAX(report) AS report FROM financial_indicators WHERE thscode = ${codeLit}`,
        ),
      this.queryRows<Record<string, unknown>>(`
        SELECT
          fiscal_year, fiscal_period, CAST(period_end_ms AS DOUBLE) AS period_end_ms,
          operating_income, operating_costs, sales_fee, manage_fee,
          research_and_development_expenses, operating_profit, profit_total,
          net_profit, parent_holder_net_profit, basic_eps
        FROM income_statements
        WHERE thscode = ${codeLit} AND (period = ${periodLit} OR (SELECT COUNT(*) FROM income_statements WHERE thscode = ${codeLit} AND period = ${periodLit}) = 0)
        ORDER BY period_end_ms DESC
        LIMIT 8
      `),
      this.queryRows<Record<string, unknown>>(`
        SELECT
          fiscal_year, fiscal_period, CAST(period_end_ms AS DOUBLE) AS period_end_ms,
          assets_total, total_current_assets, non_current_nets_total,
          cash, accounts_receivable, total_debt, holder_equity_total
        FROM balance_sheets
        WHERE thscode = ${codeLit} AND (period = ${periodLit} OR (SELECT COUNT(*) FROM balance_sheets WHERE thscode = ${codeLit} AND period = ${periodLit}) = 0)
        ORDER BY period_end_ms DESC
        LIMIT 8
      `),
      this.queryRows<Record<string, unknown>>(`
        SELECT
          fiscal_year, fiscal_period, CAST(period_end_ms AS DOUBLE) AS period_end_ms,
          act_cash_flow_net, invest_cash_flow_net, financing_cash_flow_net,
          pay_fixed_assets_etc_cash, pay_dividends_profits_interest_cash,
          cash_equivalents_net_addition
        FROM cash_flow_statements
        WHERE thscode = ${codeLit} AND (period = ${periodLit} OR (SELECT COUNT(*) FROM cash_flow_statements WHERE thscode = ${codeLit} AND period = ${periodLit}) = 0)
        ORDER BY period_end_ms DESC
        LIMIT 8
      `),
      this.queryRows<Record<string, unknown>>(`
        SELECT
          lim.pool_status,
          lim.limit_time,
          COALESCE(lim.limit_reason, lhb.limit_reason) AS limit_reason,
          lim.continue_day_cnt,
          lim.seal_money,
          lim.open_times,
          lhb.trade_date AS lhb_trade_date,
          lhb.lhb_net_value,
          lhb.org_net_value,
          lhb.hot_money_net_value,
          hr.hot_rank,
          hr.hot_rank_change,
          hr.skyrocket_rank,
          anom.abnormal_monitor_label,
          anom.anomaly_tag,
          anom.anomaly_reason,
          anom.auction_warn_name
        FROM tickers t
        LEFT JOIN limit_pool_daily lim ON t.thscode = lim.thscode
        LEFT JOIN dragon_tiger_latest lhb ON t.thscode = lhb.thscode
        LEFT JOIN hot_rank_latest hr ON t.thscode = hr.thscode
        LEFT JOIN stock_anomalies_latest anom ON t.thscode = anom.thscode
        WHERE t.thscode = ${codeLit}
        LIMIT 1
      `),
    ]);

    const latestReport = indRepRes.rows[0]?.report ?? null;
    let indicatorItems: FinancialIndicatorItem[] = [];
    if (latestReport) {
      const indRows = await this.queryRows<{
        ability: string;
        index_id: string;
        val_num: number | null;
        raw_val: string | null;
      }>(`
        SELECT ability, index_id, val_num, raw_val
        FROM financial_indicators
        WHERE thscode = ${codeLit} AND report = ${sqlLiteral(latestReport)}
      `);
      indicatorItems = indRows.rows.map((r) => {
        const meta = HITHINK_INDICATOR_META[r.index_id];
        return {
          ability: (meta?.ability ?? r.ability) as FinancialIndicatorItem['ability'],
          index_id: r.index_id,
          label: meta?.label ?? r.index_id,
          unit: meta?.unit ?? '',
          value: toNum(r.val_num),
          raw_value: r.raw_val,
        };
      });
    }

    const spRaw = specRes.rows[0];
    const special: StockSpecialSnapshot | null = spRaw
      ? {
          poolStatus: spRaw.pool_status ? String(spRaw.pool_status) : null,
          limitTime: spRaw.limit_time ? String(spRaw.limit_time) : null,
          limitReason: spRaw.limit_reason ? String(spRaw.limit_reason) : null,
          continueDays: toNum(spRaw.continue_day_cnt),
          sealMoney: toNum(spRaw.seal_money),
          openTimes: toNum(spRaw.open_times),
          lhbTradeDate: spRaw.lhb_trade_date ? String(spRaw.lhb_trade_date) : null,
          lhbNetValue: toNum(spRaw.lhb_net_value),
          orgNetValue: toNum(spRaw.org_net_value),
          hotMoneyNetValue: toNum(spRaw.hot_money_net_value),
          hotRank: toNum(spRaw.hot_rank),
          hotRankChange: toNum(spRaw.hot_rank_change),
          skyrocketRank: toNum(spRaw.skyrocket_rank),
          abnormalLabel: spRaw.abnormal_monitor_label ? String(spRaw.abnormal_monitor_label) : null,
          anomalyTag: spRaw.anomaly_tag ? String(spRaw.anomaly_tag) : null,
          anomalyReason: spRaw.anomaly_reason ? String(spRaw.anomaly_reason) : null,
          auctionWarnName: spRaw.auction_warn_name ? String(spRaw.auction_warn_name) : null,
        }
      : null;

    const rawBars: Array<KlineBar & { adjusted?: string | null }> = barRes.rows.map((b) => ({
      date_ms: Number(b.date_ms),
      open_price: Number(b.open_price ?? 0),
      high_price: Number(b.high_price ?? 0),
      low_price: Number(b.low_price ?? 0),
      close_price: Number(b.close_price ?? 0),
      volume: Number(b.volume ?? 0),
      turnover: Number(b.turnover ?? 0),
      adjusted: b.adjusted ? String(b.adjusted) : 'none',
    }));

    // If live quotes_snapshot has today's newer trading session candle not yet in nightly Parquet,
    // append today's intraday/post-close bar seamlessly when local bars are within 12 calendar days.
    let appendedLiveQuoteBar = false;
    const lq = liveQuoteRes.rows[0];
    if (lq && rawBars.length > 0) {
      const snapTs = toNum(lq.snapshot_ts);
      const qOpen = toNum(lq.open_price);
      const qHigh = toNum(lq.high_price);
      const qLow = toNum(lq.low_price);
      const qClose = toNum(lq.last_price);
      if (snapTs && qOpen && qOpen > 0 && qHigh && qHigh > 0 && qLow && qLow > 0 && qClose && qClose > 0) {
        const quoteDayMs = toShanghaiMidnightMs(snapTs);
        const lastBarMs = rawBars[rawBars.length - 1].date_ms;
        const quoteDow = new Date(quoteDayMs + SHANGHAI_OFFSET_MS).getUTCDay();
        if (
          quoteDayMs > lastBarMs &&
          quoteDayMs - lastBarMs <= 12 * MS_PER_DAY &&
          quoteDow !== 0 &&
          quoteDow !== 6
        ) {
          rawBars.push({
            date_ms: quoteDayMs,
            open_price: qOpen,
            high_price: Math.max(qHigh, qOpen, qClose),
            low_price: Math.min(qLow, qOpen, qClose),
            close_price: qClose,
            volume: toNum(lq.volume) ?? 0,
            turnover: toNum(lq.turnover) ?? 0,
            adjusted: 'none',
          });
          appendedLiveQuoteBar = true;
        }
      }
    }

    const adjEvents = adjEventsRes.rows.map((e) => ({
      ex_date_ms: Number(e.ex_date_ms),
      dividend_per_share: toNum(e.dividend_per_share),
      per_share_bonus: toNum(e.per_share_bonus),
      allotment_ratio: toNum(e.allotment_ratio),
      allotment_price: toNum(e.allotment_price),
    }));

    const adjustedKlines = applyAdjustmentToBars(rawBars, adjEvents, adjust);
    const metaRow = barMetaRes.rows[0] ?? {};
    const earliestDateMs = toNum(metaRow.min_ms) ?? (adjustedKlines[0]?.date_ms ?? null);
    const latestDateMs =
      adjustedKlines.length > 0
        ? adjustedKlines[adjustedKlines.length - 1].date_ms
        : toNum(metaRow.max_ms);

    return {
      overview: ovRes.rows[0] ? FdcDuckDB.normalizeFactorRow(ovRes.rows[0]) : null,
      klines: adjustedKlines,
      klineMeta: {
        totalBarsInDb: Number(metaRow.total_cnt ?? 0),
        earliestDateMs,
        latestDateMs,
        adjustApplied: adjust,
        adjustmentEventsCount: adjEvents.length,
        appendedLiveQuoteBar,
      },
      indicators: {
        report: latestReport,
        items: indicatorItems,
      },
      incomeStatements: incRes.rows.map((r) => ({
        fiscal_year: Number(r.fiscal_year),
        fiscal_period: String(r.fiscal_period),
        period_end_ms: Number(r.period_end_ms),
        operating_income: toNum(r.operating_income),
        operating_costs: toNum(r.operating_costs),
        sales_fee: toNum(r.sales_fee),
        manage_fee: toNum(r.manage_fee),
        research_and_development_expenses: toNum(r.research_and_development_expenses),
        operating_profit: toNum(r.operating_profit),
        profit_total: toNum(r.profit_total),
        net_profit: toNum(r.net_profit),
        parent_holder_net_profit: toNum(r.parent_holder_net_profit),
        basic_eps: toNum(r.basic_eps),
      })),
      balanceSheets: balRes.rows.map((r) => ({
        fiscal_year: Number(r.fiscal_year),
        fiscal_period: String(r.fiscal_period),
        period_end_ms: Number(r.period_end_ms),
        assets_total: toNum(r.assets_total),
        total_current_assets: toNum(r.total_current_assets),
        non_current_nets_total: toNum(r.non_current_nets_total),
        cash: toNum(r.cash),
        accounts_receivable: toNum(r.accounts_receivable),
        total_debt: toNum(r.total_debt),
        holder_equity_total: toNum(r.holder_equity_total),
      })),
      cashFlows: cfRes.rows.map((r) => ({
        fiscal_year: Number(r.fiscal_year),
        fiscal_period: String(r.fiscal_period),
        period_end_ms: Number(r.period_end_ms),
        act_cash_flow_net: toNum(r.act_cash_flow_net),
        invest_cash_flow_net: toNum(r.invest_cash_flow_net),
        financing_cash_flow_net: toNum(r.financing_cash_flow_net),
        pay_fixed_assets_etc_cash: toNum(r.pay_fixed_assets_etc_cash),
        pay_dividends_profits_interest_cash: toNum(r.pay_dividends_profits_interest_cash),
        cash_equivalents_net_addition: toNum(r.cash_equivalents_net_addition),
      })),
      special,
    };
  }

  close(): void {
    try {
      this.conn.closeSync();
      this.instance.closeSync();
    } catch {
      // ignore close errors
    }
  }
}
