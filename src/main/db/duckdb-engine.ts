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
  KlineBar,
  StockDetailBundle,
  StockFactorRow,
} from '../../shared/types';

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
        bar_close DOUBLE,
        ma5 DOUBLE,
        ma10 DOUBLE,
        ma20 DOUBLE,
        ma60 DOUBLE,
        ret_5d DOUBLE,
        ret_20d DOUBLE,
        ret_60d DOUBLE,
        volatility_20d DOUBLE,
        vol_ratio_5d DOUBLE,
        high_52w_pct DOUBLE
      );
    `);

    await this.createAnalyticalViews();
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
        MAX(CASE WHEN f.index_id = 'current_ratio' THEN f.val_num END) AS current_ratio,
        MAX(CASE WHEN f.index_id = 'quick_ratio' THEN f.val_num END) AS quick_ratio,
        MAX(CASE WHEN f.index_id = 'cash_ratio' THEN f.val_num END) AS cash_ratio,
        MAX(CASE WHEN f.index_id = 'total_assets_turnover_ratio' THEN f.val_num END) AS asset_turnover,
        MAX(CASE WHEN f.index_id = 'inventory_turnover_ratio' THEN f.val_num END) AS inventory_turnover,
        MAX(CASE WHEN f.index_id = 'operating_cash_net_yoy_growth_ratio' THEN f.val_num END) AS ocf_yoy,
        MAX(CASE WHEN f.index_id = 'net_profit_cash_content' THEN f.val_num END) AS net_profit_cash_content,
        MAX(CASE WHEN f.index_id = 'operating_cash_flow_net_divide_income' THEN f.val_num END) AS ocf_to_revenue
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

      CREATE OR REPLACE VIEW v_stock_factors AS
      SELECT
        t.thscode,
        t.ticker,
        t.name,
        t.exchange,
        t.industry,
        t.list_date,
        (w.thscode IS NOT NULL) AS in_watchlist,
        COALESCE(q.last_price, tf.bar_close) AS last_price,
        q.price_change,
        q.price_change_ratio_pct,
        q.open_price,
        q.high_price,
        q.low_price,
        q.prev_price,
        q.volume,
        q.turnover,
        tf.ma5,
        tf.ma10,
        tf.ma20,
        tf.ma60,
        CASE
          WHEN tf.ma20 IS NOT NULL AND tf.ma20 > 0 AND COALESCE(q.last_price, tf.bar_close) IS NOT NULL
          THEN ((COALESCE(q.last_price, tf.bar_close) - tf.ma20) / tf.ma20) * 100.0
          ELSE NULL
        END AS ma20_bias_pct,
        tf.ret_5d,
        tf.ret_20d,
        tf.ret_60d,
        tf.volatility_20d,
        tf.vol_ratio_5d,
        tf.high_52w_pct,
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
        ind.current_ratio,
        ind.quick_ratio,
        ind.cash_ratio,
        ind.asset_turnover,
        ind.inventory_turnover,
        ind.ocf_yoy,
        ind.net_profit_cash_content,
        ind.ocf_to_revenue,
        inc.operating_income,
        inc.parent_holder_net_profit,
        inc.research_and_development_expenses,
        CASE
          WHEN inc.operating_income IS NOT NULL AND inc.operating_income > 0 AND inc.research_and_development_expenses IS NOT NULL
          THEN (inc.research_and_development_expenses / inc.operating_income) * 100.0
          ELSE NULL
        END AS rd_ratio_pct,
        cf.act_cash_flow_net,
        bal.assets_total,
        bal.holder_equity_total,
        inc.basic_eps
      FROM tickers t
      LEFT JOIN watchlist w ON t.thscode = w.thscode
      LEFT JOIN quotes_snapshot q ON t.thscode = q.thscode
      LEFT JOIN technical_factors tf ON t.thscode = tf.thscode
      LEFT JOIN valuations v ON t.thscode = v.thscode
      LEFT JOIN v_latest_indicators ind ON t.thscode = ind.thscode
      LEFT JOIN v_latest_income inc ON t.thscode = inc.thscode
      LEFT JOIN v_latest_balance bal ON t.thscode = bal.thscode
      LEFT JOIN v_latest_cashflow cf ON t.thscode = cf.thscode;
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

        // Also enrich tickers table if missing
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

  async upsertDailyBars(
    thscode: string,
    bars: KlineBar[],
    adjusted = 'forward',
  ): Promise<number> {
    if (bars.length === 0) return 0;
    return this.enqueueWrite(async () => {
      const chunkSize = 600;
      for (let i = 0; i < bars.length; i += chunkSize) {
        const slice = bars.slice(i, i + chunkSize);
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
      return bars.length;
    });
  }

  async ingestParquetDailyBars(parquetFilePath: string): Promise<number> {
    const normalized = parquetFilePath.replace(/\\/g, '/');
    return this.enqueueWrite(async () => {
      await this.exec(`
        INSERT OR REPLACE INTO daily_bars
        (thscode, date_ms, open_price, high_price, low_price, close_price, volume, turnover, adjusted)
        SELECT
          thscode,
          CAST(date_ms AS BIGINT) AS date_ms,
          CAST(open_price AS DOUBLE),
          CAST(high_price AS DOUBLE),
          CAST(low_price AS DOUBLE),
          CAST(close_price AS DOUBLE),
          CAST(volume AS DOUBLE),
          CAST(turnover AS DOUBLE),
          COALESCE(adjusted, 'none')
        FROM read_parquet(${sqlLiteral(normalized)})
        WHERE thscode IS NOT NULL AND date_ms IS NOT NULL;
      `);
      const { rows } = await this.queryRows<{ cnt: number }>(
        `SELECT CAST(COUNT(*) AS DOUBLE) AS cnt FROM read_parquet(${sqlLiteral(normalized)})`,
      );
      return Number(rows[0]?.cnt ?? 0);
    });
  }

  async ingestParquetAdjustmentFactors(parquetFilePath: string): Promise<number> {
    const normalized = parquetFilePath.replace(/\\/g, '/');
    return this.enqueueWrite(async () => {
      await this.exec(`
        INSERT OR REPLACE INTO adjustment_factors
        (thscode, ex_date_ms, dividend_per_share, per_share_bonus, allotment_ratio, allotment_price)
        SELECT
          thscode,
          CAST(ex_date_ms AS BIGINT),
          CAST(dividend_per_share AS DOUBLE),
          CAST(per_share_bonus AS DOUBLE),
          CAST(allotment_ratio AS DOUBLE),
          CAST(allotment_price AS DOUBLE)
        FROM read_parquet(${sqlLiteral(normalized)})
        WHERE thscode IS NOT NULL AND ex_date_ms IS NOT NULL;
      `);
      const { rows } = await this.queryRows<{ cnt: number }>(
        `SELECT CAST(COUNT(*) AS DOUBLE) AS cnt FROM read_parquet(${sqlLiteral(normalized)})`,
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
   * Vectorized window-function computation of all technical indicators across the entire universe in DuckDB.
   */
  async recomputeTechnicalFactors(): Promise<void> {
    await this.enqueueWrite(async () => {
      await this.exec(`
        DELETE FROM technical_factors;
        INSERT INTO technical_factors
        WITH recent_bars AS (
          SELECT
            thscode,
            date_ms,
            close_price,
            high_price,
            volume,
            ROW_NUMBER() OVER (PARTITION BY thscode ORDER BY date_ms DESC) AS rev_rn
          FROM daily_bars
          WHERE close_price IS NOT NULL AND close_price > 0
        ),
        trimmed AS (
          SELECT * FROM recent_bars WHERE rev_rn <= 260
        ),
        calc AS (
          SELECT
            thscode,
            date_ms,
            close_price,
            rev_rn,
            AVG(close_price) OVER w5 AS ma5,
            AVG(close_price) OVER w10 AS ma10,
            AVG(close_price) OVER w20 AS ma20,
            AVG(close_price) OVER w60 AS ma60,
            LAG(close_price, 1) OVER w_ord AS prev1,
            LAG(close_price, 5) OVER w_ord AS prev5,
            LAG(close_price, 20) OVER w_ord AS prev20,
            LAG(close_price, 60) OVER w_ord AS prev60,
            AVG(volume) OVER w5 AS avg_vol5,
            MAX(high_price) OVER w250 AS high_250,
            volume
          FROM trimmed
          WINDOW
            w_ord AS (PARTITION BY thscode ORDER BY date_ms ASC),
            w5 AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 4 PRECEDING AND CURRENT ROW),
            w10 AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 9 PRECEDING AND CURRENT ROW),
            w20 AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 19 PRECEDING AND CURRENT ROW),
            w60 AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 59 PRECEDING AND CURRENT ROW),
            w250 AS (PARTITION BY thscode ORDER BY date_ms ASC ROWS BETWEEN 249 PRECEDING AND CURRENT ROW)
        ),
        vol_calc AS (
          SELECT
            thscode,
            STDDEV_SAMP((close_price - prev1) / NULLIF(prev1, 0)) * SQRT(250.0) * 100.0 AS vol20
          FROM calc
          WHERE rev_rn <= 20 AND prev1 IS NOT NULL
          GROUP BY thscode
        )
        SELECT
          c.thscode,
          c.date_ms AS bar_date_ms,
          c.close_price AS bar_close,
          c.ma5,
          c.ma10,
          c.ma20,
          c.ma60,
          CASE WHEN c.prev5 > 0 THEN ((c.close_price - c.prev5) / c.prev5) * 100.0 ELSE NULL END AS ret_5d,
          CASE WHEN c.prev20 > 0 THEN ((c.close_price - c.prev20) / c.prev20) * 100.0 ELSE NULL END AS ret_20d,
          CASE WHEN c.prev60 > 0 THEN ((c.close_price - c.prev60) / c.prev60) * 100.0 ELSE NULL END AS ret_60d,
          vc.vol20 AS volatility_20d,
          CASE WHEN c.avg_vol5 > 0 THEN c.volume / c.avg_vol5 ELSE NULL END AS vol_ratio_5d,
          CASE WHEN c.high_250 > 0 THEN (c.close_price / c.high_250) * 100.0 ELSE NULL END AS high_52w_pct
        FROM calc c
        LEFT JOIN vol_calc vc ON c.thscode = vc.thscode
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

  async getCoverageStats(): Promise<DbCoverageStats> {
    const isDemo = (await this.getMeta('is_demo_data')) === 'true';
    const { rows } = await this.queryRows<Record<string, unknown>>(`
      SELECT
        CAST((SELECT COUNT(*) FROM tickers) AS DOUBLE) AS ticker_cnt,
        CAST((SELECT COUNT(*) FROM quotes_snapshot) AS DOUBLE) AS quote_cnt,
        CAST((SELECT MAX(snapshot_ts) FROM quotes_snapshot) AS DOUBLE) AS latest_quote_ts,
        CAST((SELECT COUNT(*) FROM daily_bars) AS DOUBLE) AS bar_cnt,
        CAST((SELECT COUNT(DISTINCT thscode) FROM daily_bars) AS DOUBLE) AS bar_stocks,
        CAST((SELECT MAX(date_ms) FROM daily_bars) AS DOUBLE) AS latest_bar_ms,
        CAST((SELECT COUNT(*) FROM valuations) AS DOUBLE) AS val_cnt,
        CAST((SELECT COUNT(*) FROM income_statements) AS DOUBLE) AS inc_cnt,
        CAST((SELECT COUNT(*) FROM balance_sheets) AS DOUBLE) AS bal_cnt,
        CAST((SELECT COUNT(*) FROM cash_flow_statements) AS DOUBLE) AS cf_cnt,
        CAST((SELECT COUNT(DISTINCT thscode) FROM financial_indicators) AS DOUBLE) AS ind_stocks,
        CAST((SELECT COUNT(*) FROM watchlist) AS DOUBLE) AS watch_cnt
    `);
    const r = rows[0] ?? {};
    return {
      dbPath: this.dbPath,
      isDemoData: isDemo,
      tickerCount: Number(r.ticker_cnt ?? 0),
      quoteCount: Number(r.quote_cnt ?? 0),
      latestQuoteTimeMs: toNum(r.latest_quote_ts),
      dailyBarCount: Number(r.bar_cnt ?? 0),
      dailyBarStocks: Number(r.bar_stocks ?? 0),
      latestBarDateMs: toNum(r.latest_bar_ms),
      valuationCount: Number(r.val_cnt ?? 0),
      incomeCount: Number(r.inc_cnt ?? 0),
      balanceCount: Number(r.bal_cnt ?? 0),
      cashflowCount: Number(r.cf_cnt ?? 0),
      indicatorStockCount: Number(r.ind_stocks ?? 0),
      watchlistCount: Number(r.watch_cnt ?? 0),
    };
  }

  static normalizeFactorRow(raw: Record<string, unknown>): StockFactorRow {
    return {
      thscode: String(raw.thscode ?? ''),
      ticker: String(raw.ticker ?? ''),
      name: String(raw.name ?? ''),
      exchange: raw.exchange ? String(raw.exchange) : null,
      industry: raw.industry ? String(raw.industry) : null,
      list_date: raw.list_date ? String(raw.list_date) : null,
      in_watchlist: Boolean(raw.in_watchlist),
      last_price: toNum(raw.last_price),
      price_change: toNum(raw.price_change),
      price_change_ratio_pct: toNum(raw.price_change_ratio_pct),
      open_price: toNum(raw.open_price),
      high_price: toNum(raw.high_price),
      low_price: toNum(raw.low_price),
      prev_price: toNum(raw.prev_price),
      volume: toNum(raw.volume),
      turnover: toNum(raw.turnover),
      ma5: toNum(raw.ma5),
      ma10: toNum(raw.ma10),
      ma20: toNum(raw.ma20),
      ma60: toNum(raw.ma60),
      ma20_bias_pct: toNum(raw.ma20_bias_pct),
      ret_5d: toNum(raw.ret_5d),
      ret_20d: toNum(raw.ret_20d),
      ret_60d: toNum(raw.ret_60d),
      volatility_20d: toNum(raw.volatility_20d),
      vol_ratio_5d: toNum(raw.vol_ratio_5d),
      high_52w_pct: toNum(raw.high_52w_pct),
      pe_ttm: toNum(raw.pe_ttm),
      pe_mrq: toNum(raw.pe_mrq),
      pb_mrq: toNum(raw.pb_mrq),
      ps_ttm: toNum(raw.ps_ttm),
      pcf_ttm: toNum(raw.pcf_ttm),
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
      current_ratio: toNum(raw.current_ratio),
      quick_ratio: toNum(raw.quick_ratio),
      cash_ratio: toNum(raw.cash_ratio),
      asset_turnover: toNum(raw.asset_turnover),
      inventory_turnover: toNum(raw.inventory_turnover),
      ocf_yoy: toNum(raw.ocf_yoy),
      net_profit_cash_content: toNum(raw.net_profit_cash_content),
      ocf_to_revenue: toNum(raw.ocf_to_revenue),
      operating_income: toNum(raw.operating_income),
      parent_holder_net_profit: toNum(raw.parent_holder_net_profit),
      research_and_development_expenses: toNum(raw.research_and_development_expenses),
      rd_ratio_pct: toNum(raw.rd_ratio_pct),
      act_cash_flow_net: toNum(raw.act_cash_flow_net),
      assets_total: toNum(raw.assets_total),
      holder_equity_total: toNum(raw.holder_equity_total),
      basic_eps: toNum(raw.basic_eps),
      model_score: raw.model_score !== undefined ? toNum(raw.model_score) : undefined,
    };
  }

  async getStockDetailBundle(
    thscode: string,
    period: 'annual' | 'quarterly' = 'quarterly',
  ): Promise<StockDetailBundle> {
    const codeLit = sqlLiteral(thscode);
    const periodLit = sqlLiteral(period);

    const [ovRes, barRes, indRepRes, incRes, balRes, cfRes] = await Promise.all([
      this.queryRows<Record<string, unknown>>(
        `SELECT * FROM v_stock_factors WHERE thscode = ${codeLit} LIMIT 1`,
      ),
      this.queryRows<Record<string, unknown>>(`
        SELECT
          CAST(date_ms AS DOUBLE) AS date_ms,
          open_price, high_price, low_price, close_price, volume, turnover
        FROM daily_bars
        WHERE thscode = ${codeLit}
        ORDER BY date_ms ASC
        LIMIT 500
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

    return {
      overview: ovRes.rows[0] ? FdcDuckDB.normalizeFactorRow(ovRes.rows[0]) : null,
      klines: barRes.rows.map((b) => ({
        date_ms: Number(b.date_ms),
        open_price: Number(b.open_price ?? 0),
        high_price: Number(b.high_price ?? 0),
        low_price: Number(b.low_price ?? 0),
        close_price: Number(b.close_price ?? 0),
        volume: Number(b.volume ?? 0),
        turnover: Number(b.turnover ?? 0),
      })),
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
