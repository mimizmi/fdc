import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Compass, RefreshCw, Star } from 'lucide-react';
import type { LimitStreakBoard, LimitStreakItem } from '../../shared/types';
import { usePinganInsights } from '../state/pingan-insights';
import { fmtCnyAmount, fmtDateTime, fmtNum, fmtSignedPct, priceColorClass } from '../utils/format';
import { PinganBulkAddButton, PinganInsightRow, PinganInsightToggle } from './PinganInsight';

interface Props {
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  hasThsAccount: boolean;
  onConfigureAccounts: () => void;
  onRefreshGlobalStats: () => Promise<void>;
  onShowInExplorer: (codes: string[], label: string) => void;
  refreshTrigger: number;
}

const fmtDay = (ms: number | null) =>
  ms === null ? '--' : new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);

export const LimitStreakPanel: React.FC<Props> = ({
  selectedStock,
  onSelectStock,
  hasThsAccount,
  onConfigureAccounts,
  onRefreshGlobalStats,
  onShowInExplorer,
  refreshTrigger,
}) => {
  const [board, setBoard] = useState<LimitStreakBoard | null>(null);
  const [direction, setDirection] = useState<'up' | 'down'>('up');
  const [daysAgo, setDaysAgo] = useState(0);
  const loadSeq = useRef(0);
  const [minDays, setMinDays] = useState(2);
  const [exactDays, setExactDays] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const next = await window.fdc.getLimitStreakBoard(daysAgo);
      // Switching dates quickly must not let an older reply replace the selected day.
      if (seq !== loadSeq.current) return;
      setBoard(next);
      setError(null);
    } catch (err) {
      if (seq === loadSeq.current) setError(err instanceof Error ? err.message : String(err));
    }
  }, [daysAgo]);

  useEffect(() => {
    void load();
  }, [load, refreshTrigger]);

  const list = board?.[direction] ?? [];
  const rows = useMemo(
    () => list.filter((i) => (exactDays !== null ? i.streakDays === exactDays : i.streakDays >= minDays)),
    [list, minDays, exactDays],
  );
  const ladder = useMemo(() => {
    const counts = new Map<number, number>();
    for (const i of list) counts.set(i.streakDays, (counts.get(i.streakDays) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[0] - a[0]);
  }, [list]);
  const codes = useMemo(() => rows.map((r) => r.thscode), [rows]);
  const { insights } = usePinganInsights(codes);

  const isHistory = daysAgo > 0;
  // Seal money and reasons are only stored for the latest pool, so most past boards have none.
  const showPool = direction === 'up' && (!isHistory || list.some((i) => i.sealMoney !== null || i.limitReason));
  const colCount = 11 + (showPool ? 2 : 0) + (isHistory ? 1 : 0);

  const unit = direction === 'up' ? '连板' : '连跌停';

  const handleSync = async () => {
    if (!hasThsAccount) {
      onConfigureAccounts();
      return;
    }
    setSyncing(true);
    setError(null);
    try {
      // Streaks need an unbroken bar history, so close any gap before taking today's quotes.
      if ((board?.missingSessions ?? 0) > 0) await window.fdc.startSyncTask('auto_kline_sync');
      await window.fdc.startSyncTask('snapshots');
      await window.fdc.startSyncTask('special_market_data');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleToggleStar = async (e: React.MouseEvent, item: LimitStreakItem) => {
    e.stopPropagation();
    await window.fdc.toggleWatchlist(item.thscode);
    await load();
    await onRefreshGlobalStats();
  };

  const switchDirection = (next: 'up' | 'down') => {
    setDirection(next);
    setExactDays(null);
    setExpanded(null);
  };

  const segCls = (active: boolean) =>
    `px-2.5 py-1 rounded-md cursor-pointer transition ${
      active ? 'bg-[var(--dsw-bg-elevated)] font-semibold shadow-xs' : 'text-[var(--dsw-label-secondary)]'
    }`;

  return (
    <div className="flex-1 dsh-card overflow-hidden flex flex-col min-h-0">
      <div className="px-4 py-2.5 border-b border-[var(--dsw-border)] flex items-center justify-between gap-3 flex-wrap text-xs">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] p-0.5">
            <button className={segCls(direction === 'up')} onClick={() => switchDirection('up')}>
              <span className="text-rise">连续涨停</span>
            </button>
            <button className={segCls(direction === 'down')} onClick={() => switchDirection('down')}>
              <span className="text-fall">连续跌停</span>
            </button>
          </div>

          <select
            value={daysAgo}
            aria-label="榜单日期"
            onChange={(e) => {
              setDaysAgo(Number(e.target.value));
              setExactDays(null);
              setExpanded(null);
            }}
            className="dsh-input !h-7 !px-1.5 !text-xs tabular-nums"
          >
            {[0, 1, 2, 3].map((n) => {
              const day = board?.sessions[n];
              return (
                <option key={n} value={n} disabled={n > 0 && board !== null && day === undefined}>
                  {n === 0 ? '最新' : `${n} 个交易日前`}
                  {day !== undefined ? ` (${fmtDay(day).slice(5)})` : ''}
                </option>
              );
            })}
          </select>

          <label className="flex items-center gap-1.5 text-[var(--dsw-label-secondary)]">
            <span>至少</span>
            <select
              value={minDays}
              onChange={(e) => {
                setMinDays(Number(e.target.value));
                setExactDays(null);
              }}
              className="dsh-input !h-7 !px-1.5 !text-xs"
            >
              {[1, 2, 3, 4, 5, 7].map((n) => (
                <option key={n} value={n}>
                  {n} 天
                </option>
              ))}
            </select>
          </label>

          <div className="flex items-center gap-1 flex-wrap tabular-nums">
            {ladder.map(([days, count]) => (
              <button
                key={days}
                onClick={() => setExactDays((cur) => (cur === days ? null : days))}
                aria-pressed={exactDays === days}
                className={`px-2 py-0.5 rounded-full border text-[11px] cursor-pointer ${
                  exactDays === days
                    ? 'border-[var(--dsw-brand)] bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]'
                    : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)]'
                }`}
              >
                {days} 天 × {count}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] text-[var(--dsw-label-tertiary)] tabular-nums">
            {isHistory ? '榜单日期' : '行情截至'} {fmtDay(board?.asOfMs ?? null)}
            {!isHistory && board?.poolUpdatedMs ? ` · 涨跌停池 ${fmtDateTime(board.poolUpdatedMs)}` : ''}
          </span>
          <PinganBulkAddButton codes={codes} />
          <button
            className="dsh-btn !h-7 !text-xs"
            disabled={codes.length === 0}
            onClick={() => onShowInExplorer(
                codes,
                `${direction === 'up' ? '连续涨停' : '连续跌停'}榜${isHistory ? ` ${fmtDay(board?.asOfMs ?? null).slice(5)}` : ''}`,
              )}
          >
            <Compass size={12} />
            <span>在行情表中查看</span>
          </button>
          <button className="dsh-btn dsh-btn-primary !h-7 !text-xs" disabled={syncing} onClick={handleSync}>
            <RefreshCw size={12} className={syncing ? 'animate-spin' : ''} />
            <span>{!hasThsAccount ? '配置账号以更新' : syncing ? '更新中...' : '更新数据'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="px-4 py-1.5 text-xs text-red-500 border-b border-[var(--dsw-border)]">{error}</div>
      )}
      {(board?.missingSessions ?? 0) > 0 && (
        <div className="px-4 py-1.5 text-xs text-amber-500 border-b border-[var(--dsw-border)] flex items-center gap-1.5">
          <AlertTriangle size={12} />
          <span>
            本地日 K 截至 {fmtDay(board!.latestBarMs)}，与当前最多相差 {board!.missingSessions}{' '}
            个工作日，{isHistory ? '可选日期可能不连续' : '连续天数可能偏少'}，建议先更新数据。
          </span>
        </div>
      )}

      <div className="flex-1 overflow-auto @container">
        <table className="w-full text-xs tabular-nums border-collapse whitespace-nowrap">
          <thead className="sticky top-0 z-10 bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] border-b border-[var(--dsw-border)]">
            <tr>
              <th className="w-9 py-2.5 px-2 text-center">★</th>
              <th className="py-2.5 px-2 text-left font-medium"># / 股票</th>
              <th className="py-2.5 px-2 text-right font-medium">{unit}天数</th>
              <th className="py-2.5 px-2 text-right font-medium">平安 AI</th>
              <th className="py-2.5 px-2 text-right font-medium">近10日次数</th>
              <th className="py-2.5 px-2 text-right font-medium">区间涨跌</th>
              {isHistory && <th className="py-2.5 px-2 text-right font-medium">至今涨跌</th>}
              <th className="py-2.5 px-2 text-right font-medium">{isHistory ? '当日收盘' : '最新价'}</th>
              <th className="py-2.5 px-2 text-right font-medium">{isHistory ? '当日涨跌' : '涨跌幅'}</th>
              <th className="py-2.5 px-2 text-right font-medium">成交额</th>
              <th className="py-2.5 px-2 text-right font-medium">换手率</th>
              <th className="py-2.5 px-2 text-right font-medium">流通市值</th>
              {showPool && (
                <>
                  <th className="py-2.5 px-2 text-right font-medium">封单</th>
                  <th className="py-2.5 px-2 text-left font-medium">涨停原因</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, idx) => (
              <React.Fragment key={r.thscode}>
                <tr
                  onClick={() => onSelectStock(r.thscode)}
                  className={`border-b border-[var(--dsw-border)] cursor-pointer transition ${
                    selectedStock === r.thscode
                      ? 'bg-[var(--dsw-bg-active)]'
                      : 'hover:bg-[var(--dsw-bg-hover)]'
                  }`}
                >
                  <td className="py-2 px-2 text-center" onClick={(e) => void handleToggleStar(e, r)}>
                    <Star
                      size={13}
                      className={`inline ${
                        r.inWatchlist
                          ? 'fill-amber-400 text-amber-400'
                          : 'text-[var(--dsw-label-tertiary)] opacity-50 hover:opacity-100'
                      }`}
                    />
                  </td>
                  <td className="py-2 px-2 whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <span className="w-5 text-[11px] text-[var(--dsw-label-tertiary)]">{idx + 1}</span>
                      <div>
                        <div className="font-semibold flex items-center gap-1.5">
                          <span>{r.name}</span>
                          {r.isOnePrice && (
                            <span className="text-[10px] px-1 rounded bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] font-normal">
                              一字
                            </span>
                          )}
                          {r.limitPct !== null && r.limitPct !== 10 && (
                            <span className="text-[10px] px-1 rounded bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] font-normal">
                              {r.limitPct}%
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono text-[var(--dsw-label-tertiary)]">
                          {r.thscode}
                          {r.industry ? ` · ${r.industry}` : ''}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-2 px-2 text-right">
                    <span
                      className={`inline-block min-w-8 text-center px-1.5 py-0.5 rounded font-bold ${
                        direction === 'up' ? 'bg-rise-soft' : 'bg-fall-soft'
                      }`}
                      title={
                        r.daysSource === 'official'
                          ? `同花顺涨停池口径${r.computedDays !== null && r.computedDays !== r.streakDays ? `；按本地日 K 推算为 ${r.computedDays} 天` : ''}`
                          : '按本地日 K 与各板块涨跌幅规则推算'
                      }
                    >
                      {r.streakDays}
                    </span>
                  </td>
                  <td className="py-2 px-2 text-right">
                    <PinganInsightToggle
                      thscode={r.thscode}
                      expanded={expanded === r.thscode}
                      onToggle={() => setExpanded((c) => (c === r.thscode ? null : r.thscode))}
                    />
                  </td>
                  <td className="py-2 px-2 text-right">{r.hitsIn10Days ?? '--'}</td>
                  <td className={`py-2 px-2 text-right font-medium ${priceColorClass(r.streakGainPct)}`}>
                    {fmtSignedPct(r.streakGainPct, 1)}
                  </td>
                  {isHistory && (
                    <td className={`py-2 px-2 text-right font-medium ${priceColorClass(r.sinceGainPct)}`}>
                      {fmtSignedPct(r.sinceGainPct)}
                    </td>
                  )}
                  <td className="py-2 px-2 text-right font-medium">{fmtNum(r.lastPrice)}</td>
                  <td className={`py-2 px-2 text-right ${priceColorClass(r.changePct)}`}>
                    {fmtSignedPct(r.changePct)}
                  </td>
                  <td className="py-2 px-2 text-right">{fmtCnyAmount(r.turnover)}</td>
                  <td className="py-2 px-2 text-right">{fmtNum(r.turnoverRatePct, 2, '%')}</td>
                  <td className="py-2 px-2 text-right">{fmtCnyAmount(r.floatMarketCap)}</td>
                  {showPool && (
                    <>
                      <td className="py-2 px-2 text-right">{fmtCnyAmount(r.sealMoney)}</td>
                      <td
                        className="py-2 px-2 max-w-[180px] truncate text-[var(--dsw-label-secondary)]"
                        title={r.limitReason ?? undefined}
                      >
                        {r.limitReason ?? '--'}
                      </td>
                    </>
                  )}
                </tr>
                {expanded === r.thscode && insights.has(r.thscode) && (
                  <PinganInsightRow thscode={r.thscode} colSpan={colCount} />
                )}
              </React.Fragment>
            ))}
            {board && rows.length === 0 && (
              <tr>
                <td colSpan={colCount} className="py-16 text-center text-[var(--dsw-label-tertiary)]">
                  {list.length > 0
                    ? '没有达到所选天数的股票，可调低上方的天数条件。'
                    : board.asOfMs === null
                      ? '本地还没有日 K 数据，更新数据后即可生成榜单。'
                      : `${fmtDay(board.asOfMs)} 没有${direction === 'up' ? '涨停' : '跌停'}的股票。`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
