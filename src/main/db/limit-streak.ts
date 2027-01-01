import type { LimitStreakBoard, LimitStreakItem } from '../../shared/types';
import { FdcDuckDB, toShanghaiMidnightMs } from './duckdb-engine';

const MS_PER_DAY = 86_400_000;
const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
const LOOKBACK_DAYS = 130;
const MAX_DAYS_AGO = 3;

/** Main-board ST / *ST price limit was widened from 5% to 10% on 2026-07-06 (SSE/SZSE 2026 trading rules). */
const ST_LIMIT_WIDENED_MS = Date.UTC(2026, 6, 6) - SHANGHAI_OFFSET_MS;

/**
 * Maps a snapshot timestamp to the trading session it describes: snapshots taken before the
 * 09:15 call auction or on a weekend still carry the previous session's prices.
 */
export function resolveQuoteSessionMs(tsMs: number): number {
  const sh = new Date(tsMs + SHANGHAI_OFFSET_MS);
  const minutes = sh.getUTCHours() * 60 + sh.getUTCMinutes();
  let day = toShanghaiMidnightMs(tsMs);
  if (minutes < 9 * 60 + 15) day -= MS_PER_DAY;
  for (;;) {
    const dow = new Date(day + SHANGHAI_OFFSET_MS).getUTCDay();
    if (dow !== 0 && dow !== 6) return day;
    day -= MS_PER_DAY;
  }
}

/** Weekdays strictly between two session days. Public holidays are not known here, so this is an upper bound. */
function weekdaysBetween(fromMs: number, toMs: number): number {
  let count = 0;
  for (let d = fromMs + MS_PER_DAY; d < toMs; d += MS_PER_DAY) {
    const dow = new Date(d + SHANGHAI_OFFSET_MS).getUTCDay();
    if (dow !== 0 && dow !== 6) count++;
  }
  return count;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** SQL twin of resolveQuoteSessionMs. */
function quoteSessionSql(col: string): string {
  const shiftedDay = `((${col} + 28800000 - 33300000) // 86400000)`;
  // 1970-01-01 was a Thursday: (day + 4) % 7 => 0 = Sunday, 6 = Saturday
  const dow = `((${shiftedDay} + 4) % 7)`;
  return `((${shiftedDay} - CASE ${dow} WHEN 0 THEN 2 WHEN 6 THEN 1 ELSE 0 END) * 86400000 - 28800000)`;
}

/**
 * Ranks stocks currently on consecutive limit-up / limit-down closes.
 *
 * The HiThink pools only expose a streak length for limit-ups, and only for the latest day, so the
 * streak is rebuilt from unadjusted daily bars plus the live quote, using each board's own limit
 * rule. The official pool then enriches (reason, seal money) or overrides limit-up days when fresh.
 *
 * `daysAgo` (0-3) rebuilds the board as it stood that many trading sessions earlier.
 */
export async function queryLimitStreakBoard(
  db: FdcDuckDB,
  daysAgo = 0,
): Promise<LimitStreakBoard> {
  if (!Number.isInteger(daysAgo) || daysAgo < 0 || daysAgo > MAX_DAYS_AGO) {
    throw new Error(`仅支持查看最近 ${MAX_DAYS_AGO} 个交易日内的榜单`);
  }
  const { rows: metaRows } = await db.queryRows<Record<string, unknown>>(`
    WITH mx AS (SELECT MAX(date_ms) AS m FROM daily_bars),
    recent AS (
      SELECT date_ms, COUNT(*) AS n
      FROM daily_bars, mx
      WHERE date_ms >= mx.m - 20 * 86400000::BIGINT
      GROUP BY date_ms
    )
    SELECT
      CAST((SELECT MAX(date_ms) FROM recent WHERE n >= 0.3 * (SELECT MAX(n) FROM recent)) AS DOUBLE) AS bar_ms,
      CAST((SELECT MAX(updated_ts) FROM limit_pool_daily) AS DOUBLE) AS pool_ts,
      CAST((SELECT quantile_cont(snapshot_ts, 0.5) FROM quotes_snapshot) AS DOUBLE) AS quote_ts
  `);
  const latestBarMs = num(metaRows[0]?.bar_ms);
  const poolTs = num(metaRows[0]?.pool_ts);
  const quoteTs = num(metaRows[0]?.quote_ts);

  const empty: LimitStreakBoard = {
    asOfMs: null,
    sessions: [],
    latestBarMs,
    poolUpdatedMs: poolTs,
    missingSessions: 0,
    up: [],
    down: [],
  };
  if (latestBarMs === null && poolTs === null) return empty;

  const baseBarMs = latestBarMs ?? 0;
  const quoteSessionMs = quoteTs !== null ? resolveQuoteSessionMs(quoteTs) : null;
  const poolSessionMs = poolTs !== null ? resolveQuoteSessionMs(poolTs) : null;
  const windowStart = baseBarMs - LOOKBACK_DAYS * MS_PER_DAY;

  const sourcesSql = `
    bars AS (
      SELECT thscode, date_ms, open_price, high_price, low_price, close_price, turnover,
             COALESCE(adjusted, 'none') AS adjusted,
             NULL::DOUBLE AS quote_prev
      FROM daily_bars
      WHERE date_ms >= ${windowStart} AND close_price > 0
    ),
    last_bar AS (
      SELECT thscode, MAX(date_ms) AS last_ms,
             arg_max(open_price, date_ms) AS o, arg_max(high_price, date_ms) AS h,
             arg_max(low_price, date_ms) AS l, arg_max(close_price, date_ms) AS c
      FROM bars GROUP BY thscode
    ),
    live AS (
      SELECT q.thscode, ${quoteSessionSql('q.snapshot_ts')} AS date_ms,
             q.open_price, q.high_price, q.low_price, q.last_price AS close_price, q.turnover,
             'none' AS adjusted, q.prev_price AS quote_prev
      FROM quotes_snapshot q
      JOIN last_bar b USING (thscode)
      WHERE q.open_price > 0 AND q.high_price > 0 AND q.low_price > 0 AND q.last_price > 0
        AND q.prev_price > 0
        AND ${quoteSessionSql('q.snapshot_ts')} > b.last_ms
        -- On a public holiday the snapshot repeats the last session: identical OHLC is not a new day.
        AND NOT (ABS(q.last_price - b.c) < 0.0005 AND ABS(q.open_price - b.o) < 0.0005
                 AND ABS(q.high_price - b.h) < 0.0005 AND ABS(q.low_price - b.l) < 0.0005)
    )`;

  // A day counts as a session only with broad coverage, so one refreshed stock cannot shift the calendar.
  const { rows: sessionRows } = await db.queryRows<{ date_ms: number }>(`
    WITH ${sourcesSql},
    days AS (
      SELECT date_ms, COUNT(*) AS n
      FROM (SELECT thscode, date_ms FROM bars UNION ALL SELECT thscode, date_ms FROM live)
      WHERE date_ms >= ${baseBarMs - 30 * MS_PER_DAY}
      GROUP BY date_ms
    )
    SELECT CAST(date_ms AS DOUBLE) AS date_ms
    FROM days WHERE n >= 0.3 * (SELECT MAX(n) FROM days)
    ORDER BY date_ms DESC LIMIT ${MAX_DAYS_AGO + 1}
  `);
  const sessions = sessionRows.map((r) => Number(r.date_ms));
  const historyMs = daysAgo > 0 ? sessions[daysAgo] : null;
  if (historyMs === undefined) return { ...empty, sessions };
  const untilSql = historyMs === null ? 'TRUE' : `date_ms <= ${historyMs}`;

  const { rows } = await db.queryRows<Record<string, unknown>>(`
    WITH ${sourcesSql},
    seq AS (
      SELECT *,
        LAG(close_price) OVER w AS prev_close,
        LAG(date_ms) OVER w AS prev_ms,
        ROW_NUMBER() OVER w AS rn,
        FIRST_VALUE(date_ms) OVER w AS first_ms
      FROM (SELECT * FROM bars UNION ALL SELECT * FROM live)
      WINDOW w AS (PARTITION BY thscode ORDER BY date_ms)
    ),
    events AS (
      SELECT s.thscode, s.date_ms,
             SUM(COALESCE(e.dividend_per_share, 0)) AS d,
             SUM(COALESCE(e.per_share_bonus, 0)) AS s,
             SUM(COALESCE(e.allotment_ratio, 0)) AS r,
             SUM(COALESCE(e.allotment_ratio, 0) * COALESCE(e.allotment_price, 0)) AS rp
      FROM seq s
      JOIN adjustment_factors e
        ON e.thscode = s.thscode AND e.ex_date_ms > s.prev_ms AND e.ex_date_ms <= s.date_ms
      WHERE e.ex_date_ms >= ${windowStart} AND s.adjusted <> 'forward'
      GROUP BY s.thscode, s.date_ms
    ),
    ref AS (
      SELECT q.*, t.name, t.exchange,
        ROUND(COALESCE(
          q.quote_prev,
          CASE WHEN ev.thscode IS NULL THEN q.prev_close
               ELSE (q.prev_close - ev.d + ev.rp) / (1 + ev.s + ev.r) END
        ) + 1e-7, 2) AS ref_price,
        CASE
          WHEN t.exchange = 'BJ' THEN 0.30
          WHEN LEFT(q.thscode, 2) IN ('30', '68') THEN 0.20
          WHEN t.name ILIKE '%ST%' AND q.date_ms < ${ST_LIMIT_WIDENED_MS} THEN 0.05
          ELSE 0.10
        END AS pct,
        -- No price limit during an IPO's first 5 sessions (first session only on BSE).
        (q.first_ms > (SELECT MIN(date_ms) FROM bars) + 7 * 86400000::BIGINT
          AND q.rn <= CASE WHEN t.exchange = 'BJ' THEN 1 ELSE 5 END
          AND (t.list_date IS NULL OR REPLACE(t.list_date, '-', '') >=
               strftime(make_timestamp(${windowStart + SHANGHAI_OFFSET_MS} * 1000::BIGINT), '%Y%m%d'))
        ) AS no_limit,
        -- Live quote whose previous close is not our last bar: sessions are missing in between.
        (q.quote_prev IS NOT NULL AND ev.thscode IS NULL
          AND q.date_ms - q.prev_ms > 86400000::BIGINT
          AND ABS(q.quote_prev - q.prev_close) > 0.0051) AS gap
      FROM seq q
      JOIN tickers t USING (thscode)
      LEFT JOIN events ev ON ev.thscode = q.thscode AND ev.date_ms = q.date_ms
    ),
    priced AS (
      SELECT *,
        -- BSE truncates the limit price to the cent, SSE/SZSE round half up.
        CASE WHEN exchange = 'BJ' THEN FLOOR(ref_price * (1 + pct) * 100 + 1e-4) / 100
             ELSE ROUND(ref_price * (1 + pct) + 1e-7, 2) END AS up_limit,
        CASE WHEN exchange = 'BJ' THEN CEIL(ref_price * (1 - pct) * 100 - 1e-4) / 100
             ELSE ROUND(ref_price * (1 - pct) + 1e-7, 2) END AS down_limit
      FROM ref
    ),
    flagged AS (
      SELECT *,
        CASE
          WHEN ref_price IS NULL OR no_limit THEN 0
          WHEN up_limit > ref_price AND close_price >= up_limit - 0.0049 AND close_price >= high_price - 0.0005 THEN 1
          WHEN down_limit < ref_price AND close_price <= down_limit + 0.0049 AND close_price <= low_price + 0.0005 THEN -1
          ELSE 0
        END AS flag
      FROM priced
    ),
    runs AS (
      SELECT *,
        FIRST_VALUE(flag) OVER (PARTITION BY thscode ORDER BY date_ms DESC) AS cur_flag,
        FIRST_VALUE(date_ms) OVER (PARTITION BY thscode ORDER BY date_ms DESC) AS cur_ms,
        ROW_NUMBER() OVER (PARTITION BY thscode ORDER BY date_ms DESC) AS rev
      FROM flagged
      WHERE ${untilSql}
    ),
    later AS (
      SELECT thscode, (EXP(SUM(LN(close_price / ref_price))) - 1) * 100 AS since_gain
      FROM flagged
      WHERE NOT (${untilSql}) AND ref_price > 0
      GROUP BY thscode
    ),
    breaks AS (
      SELECT *,
        SUM(CASE WHEN flag <> cur_flag THEN 1 ELSE 0 END)
          OVER (PARTITION BY thscode ORDER BY date_ms DESC) AS broken,
        COALESCE(SUM(CASE WHEN gap THEN 1 ELSE 0 END)
          OVER (PARTITION BY thscode ORDER BY date_ms DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS gaps
      FROM runs
      WHERE cur_flag <> 0 AND cur_ms >= ${historyMs ?? baseBarMs}
    ),
    streaks AS (
      SELECT thscode,
        ANY_VALUE(cur_flag) AS dir,
        MAX(cur_ms) AS cur_ms,
        COUNT(*) FILTER (WHERE broken = 0 AND gaps = 0) AS days,
        MIN(date_ms) FILTER (WHERE broken = 0 AND gaps = 0) AS start_ms,
        (EXP(SUM(LN(close_price / ref_price)) FILTER (WHERE broken = 0 AND gaps = 0)) - 1) * 100 AS gain,
        COUNT(*) FILTER (WHERE rev <= 10 AND flag = cur_flag) AS hits10,
        MAX(pct) FILTER (WHERE rev = 1) * 100 AS pct,
        BOOL_OR(high_price - low_price < 0.0005) FILTER (WHERE rev = 1) AS one_price,
        MAX(close_price) FILTER (WHERE rev = 1) AS day_close,
        MAX((close_price / ref_price - 1) * 100) FILTER (WHERE rev = 1) AS day_change,
        MAX(turnover) FILTER (WHERE rev = 1) AS day_turnover
      FROM breaks GROUP BY thscode
    ),
    pool AS (
      SELECT * FROM limit_pool_daily WHERE pool_status IN ('limit_up', 'limit_down')
    ),
    merged AS (
      SELECT
        COALESCE(s.thscode, p.thscode) AS thscode,
        COALESCE(s.dir, CASE WHEN p.pool_status = 'limit_up' THEN 1 ELSE -1 END) AS dir,
        s.days, s.start_ms, s.cur_ms, s.gain, s.hits10, s.pct, s.one_price,
        s.day_close, s.day_change, s.day_turnover,
        p.pool_status, p.continue_day_cnt, p.continue_day_text, p.limit_reason, p.limit_time, p.seal_money
      FROM streaks s
      FULL JOIN pool p ON p.thscode = s.thscode
    )
    SELECT
      m.thscode, m.dir, m.hits10, m.pct, m.one_price, m.gain,
      m.day_close, m.day_change, m.day_turnover, l.since_gain,
      CAST(m.days AS DOUBLE) AS days,
      CAST(m.start_ms AS DOUBLE) AS start_ms,
      CAST(m.cur_ms AS DOUBLE) AS cur_ms,
      m.pool_status, m.continue_day_cnt, m.continue_day_text, m.limit_reason, m.limit_time, m.seal_money,
      v.name, v.industry, v.in_watchlist, v.last_price, v.price_change_ratio_pct,
      v.turnover, v.turnover_rate_pct, v.float_market_cap
    FROM merged m
    JOIN v_stock_factors v ON v.thscode = m.thscode
    LEFT JOIN later l ON l.thscode = m.thscode
  `);

  const up: LimitStreakItem[] = [];
  const down: LimitStreakItem[] = [];
  let asOfMs = historyMs ?? latestBarMs;

  for (const r of rows) {
    const direction = Number(r.dir) > 0 ? 'up' : 'down';
    const computedDays = num(r.days);
    const curMs = num(r.cur_ms);
    const poolMatches = r.pool_status === (direction === 'up' ? 'limit_up' : 'limit_down');
    // Only the latest pool is stored, so a past board may use it only if it describes that very session.
    const poolFresh =
      poolMatches &&
      poolSessionMs !== null &&
      (historyMs === null ? poolSessionMs >= (curMs ?? baseBarMs) : poolSessionMs === historyMs);
    // Pool-only rows are trusted only when the pool is newer than every local price source.
    const poolIsNewest =
      historyMs === null && poolFresh && poolSessionMs! > Math.max(baseBarMs, quoteSessionMs ?? 0);
    if (computedDays === null && !poolIsNewest) continue;

    const sinceGainPct = historyMs === null ? null : num(r.since_gain);
    let market = {
      lastPrice: num(r.last_price),
      changePct: num(r.price_change_ratio_pct),
      turnover: num(r.turnover),
      turnoverRatePct: num(r.turnover_rate_pct),
      floatMarketCap: num(r.float_market_cap),
    };
    if (historyMs !== null) {
      // Roll today's float cap back by the return since then; share counts barely move in 3 sessions.
      const cap =
        market.floatMarketCap !== null ? market.floatMarketCap / (1 + (sinceGainPct ?? 0) / 100) : null;
      const turnover = num(r.day_turnover);
      market = {
        lastPrice: num(r.day_close),
        changePct: num(r.day_change),
        turnover,
        turnoverRatePct: cap !== null && cap > 0 && turnover !== null ? (turnover / cap) * 100 : null,
        floatMarketCap: cap,
      };
    }

    const officialDays = poolFresh && direction === 'up' ? num(r.continue_day_cnt) : null;
    const useOfficial = officialDays !== null && officialDays >= 1;
    if (curMs !== null && (asOfMs === null || curMs > asOfMs)) asOfMs = curMs;

    const item: LimitStreakItem = {
      thscode: String(r.thscode),
      name: String(r.name ?? r.thscode),
      industry: r.industry ? String(r.industry) : null,
      inWatchlist: Boolean(r.in_watchlist),
      direction,
      streakDays: useOfficial ? officialDays : (computedDays ?? 1),
      computedDays,
      daysSource: useOfficial ? 'official' : 'computed',
      streakStartMs: num(r.start_ms),
      streakGainPct: num(r.gain),
      hitsIn10Days: num(r.hits10),
      limitPct: num(r.pct),
      isOnePrice: Boolean(r.one_price),
      ...market,
      sinceGainPct,
      sealMoney: poolFresh ? num(r.seal_money) : null,
      limitReason: poolFresh && r.limit_reason ? String(r.limit_reason) : null,
      limitTime: poolFresh && r.limit_time ? String(r.limit_time) : null,
    };
    (direction === 'up' ? up : down).push(item);
  }

  const rank = (a: LimitStreakItem, b: LimitStreakItem) =>
    b.streakDays - a.streakDays ||
    (b.sealMoney ?? -1) - (a.sealMoney ?? -1) ||
    Math.abs(b.streakGainPct ?? 0) - Math.abs(a.streakGainPct ?? 0) ||
    a.thscode.localeCompare(b.thscode);
  up.sort(rank);
  down.sort(rank);

  return {
    asOfMs,
    sessions,
    latestBarMs,
    poolUpdatedMs: poolTs,
    missingSessions:
      latestBarMs !== null ? weekdaysBetween(latestBarMs, resolveQuoteSessionMs(Date.now())) : 0,
    up,
    down,
  };
}
