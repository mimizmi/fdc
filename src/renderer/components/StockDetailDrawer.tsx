import React, { useEffect, useRef, useState } from 'react';
import {
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  LineSeries,
  type IChartApi,
  type UTCTimestamp,
} from 'lightweight-charts';
import {
  X,
  Star,
  RefreshCw,
  Sparkles,
  ShieldAlert,
  TrendingUp,
  Layers,
  FileSpreadsheet,
} from 'lucide-react';
import type {
  FinancialIndicatorItem,
  KlineAdjustMode,
  KlineBar,
  StockDetailBundle,
} from '../../shared/types';
import { fmtCnyAmount, fmtNum, fmtSignedPct, priceColorClass } from '../utils/format';
import { PinganInsightCard } from './PinganInsight';

interface Props {
  thscode: string | null;
  isDark: boolean;
  onClose: () => void;
  onWatchlistChanged: () => void;
  onAskAiWithSkill: (thscode: string, skillCommand: string, stockName: string) => void;
}

function computeMovingAverage(bars: KlineBar[], windowSize: number) {
  const result: Array<{ time: string; value: number }> = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close_price;
    if (i >= windowSize) {
      sum -= bars[i - windowSize].close_price;
    }
    if (i >= windowSize - 1) {
      const d = new Date(bars[i].date_ms + 8 * 3600 * 1000);
      const ymd = d.toISOString().slice(0, 10);
      result.push({ time: ymd, value: Number((sum / windowSize).toFixed(2)) });
    }
  }
  return result;
}

function toYmd(dateMs: number): string {
  return new Date(dateMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

const ABILITY_LABELS: Record<FinancialIndicatorItem['ability'], string> = {
  profitability: '盈利与回报能力',
  growth: '成长加速度',
  'cash-flow': '现金流含金量',
  solvency: '偿债安全垫',
  operation: '营运周转效率',
};

export const StockDetailDrawer: React.FC<Props> = ({
  thscode,
  isDark,
  onClose,
  onWatchlistChanged,
  onAskAiWithSkill,
}) => {
  const [bundle, setBundle] = useState<StockDetailBundle | null>(null);
  const [period, setPeriod] = useState<'quarterly' | 'annual'>('annual');
  const [activeTab, setActiveTab] = useState<'indicators' | 'income' | 'balance' | 'cashflow'>(
    'indicators',
  );
  const [loading, setLoading] = useState(false);
  const [syncingLive, setSyncingLive] = useState(false);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [showMa, setShowMa] = useState(true);
  const [klineAdjust, setKlineAdjust] = useState<KlineAdjustMode>('forward');
  const [klineRange, setKlineRange] = useState<'6m' | '1y' | '3y' | 'all'>('1y');

  const chartContainerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  const loadDetail = async (
    code: string,
    p: 'quarterly' | 'annual',
    adj: KlineAdjustMode = klineAdjust,
  ) => {
    setLoading(true);
    try {
      const data = await window.fdc.getStockDetail(code, p, adj, 3000);
      setBundle(data);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSyncNote(null);
    if (thscode) {
      void loadDetail(thscode, period, klineAdjust);
    } else {
      setBundle(null);
    }
  }, [thscode, period, klineAdjust]);

  // Render TradingView Lightweight Chart v5
  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el || !bundle || bundle.klines.length === 0) return;

    const riseColor = isDark ? '#ff6e76' : '#cf2233';
    const fallColor = isDark ? '#52d88a' : '#137a4b';
    const textColor = isDark ? '#a5b0c0' : '#526071';
    const gridColor = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.05)';

    const chart = createChart(el, {
      width: el.clientWidth,
      height: 245,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor,
        fontSize: 11,
      },
      grid: {
        vertLines: { color: gridColor },
        horzLines: { color: gridColor },
      },
      rightPriceScale: {
        borderColor: gridColor,
        scaleMargins: { top: 0.08, bottom: 0.25 },
      },
      timeScale: {
        borderColor: gridColor,
        timeVisible: false,
      },
      crosshair: {
        mode: 0,
      },
    });
    chartRef.current = chart;

    // Deduplicate & sort bars by YYYY-MM-DD
    const byDate = new Map<string, KlineBar>();
    for (const b of bundle.klines) {
      byDate.set(toYmd(b.date_ms), b);
    }
    const cleanBars = Array.from(byDate.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([, b]) => b);

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: riseColor,
      downColor: fallColor,
      borderUpColor: riseColor,
      borderDownColor: fallColor,
      wickUpColor: riseColor,
      wickDownColor: fallColor,
    });

    candleSeries.setData(
      cleanBars.map((b) => ({
        time: toYmd(b.date_ms) as unknown as UTCTimestamp,
        open: b.open_price,
        high: b.high_price,
        low: b.low_price,
        close: b.close_price,
      })),
    );

    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 },
    });
    volumeSeries.setData(
      cleanBars.map((b) => ({
        time: toYmd(b.date_ms) as unknown as UTCTimestamp,
        value: b.volume,
        color:
          b.close_price >= b.open_price
            ? isDark
              ? 'rgba(255,110,118,0.38)'
              : 'rgba(207,34,51,0.32)'
            : isDark
              ? 'rgba(82,216,138,0.38)'
              : 'rgba(19,122,75,0.32)',
      })),
    );

    if (showMa) {
      const ma5 = chart.addSeries(LineSeries, {
        color: '#f59e0b',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      ma5.setData(computeMovingAverage(cleanBars, 5) as any);

      const ma20 = chart.addSeries(LineSeries, {
        color: '#5686fe',
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      ma20.setData(computeMovingAverage(cleanBars, 20) as any);

      const ma60 = chart.addSeries(LineSeries, {
        color: '#a78bfa',
        lineWidth: 1,
        priceLineVisible: false,
        lastValueVisible: false,
      });
      ma60.setData(computeMovingAverage(cleanBars, 60) as any);
    }

    if (klineRange === 'all') {
      chart.timeScale().fitContent();
    } else {
      const countMap: Record<'6m' | '1y' | '3y', number> = {
        '6m': 125,
        '1y': 250,
        '3y': 750,
      };
      const visibleBars = countMap[klineRange];
      if (cleanBars.length <= visibleBars) {
        chart.timeScale().fitContent();
      } else {
        chart.timeScale().setVisibleLogicalRange({
          from: Math.max(0, cleanBars.length - visibleBars),
          to: cleanBars.length + 3,
        });
      }
    }

    const ro = new ResizeObserver(() => {
      if (el && chartRef.current) {
        chartRef.current.applyOptions({ width: el.clientWidth });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [bundle, isDark, showMa, klineRange]);

  if (!thscode) return null;
  const ov = bundle?.overview;

  const handleToggleWatch = async () => {
    await window.fdc.toggleWatchlist(thscode);
    await loadDetail(thscode, period, klineAdjust);
    onWatchlistChanged();
  };

  const handleSyncLive = async () => {
    setSyncingLive(true);
    setSyncNote(null);
    try {
      await window.fdc.startSyncTask('single_stock_deep', { thscode });
      await loadDetail(thscode, period, klineAdjust);
      onWatchlistChanged();
      setSyncNote('已同步并校准该股完整历史未复权日K、最新除权除息事件、实时快照与财务三表');
    } catch (err) {
      setSyncNote(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncingLive(false);
    }
  };

  const groupedIndicators: Record<string, FinancialIndicatorItem[]> = {};
  for (const item of bundle?.indicators.items ?? []) {
    if (!groupedIndicators[item.ability]) groupedIndicators[item.ability] = [];
    groupedIndicators[item.ability].push(item);
  }

  return (
    <aside
      className="w-[500px] xl:w-[560px] shrink-0 h-full border-l border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] flex flex-col overflow-hidden"
      style={{ boxShadow: 'var(--dsw-shadow-drawer)' }}
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-[var(--dsw-border)] flex items-start justify-between gap-3 bg-[var(--dsw-bg-layer-2)]">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-base font-semibold tracking-tight truncate">
              {ov?.name || thscode}
            </h2>
            <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)]">
              {thscode}
            </span>
            {ov?.industry && (
              <span className="dsh-badge bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                {ov.industry}
              </span>
            )}
          </div>
          <div className="mt-1.5 flex items-baseline gap-3 tabular-nums">
            <span className={`text-2xl font-bold ${priceColorClass(ov?.price_change_ratio_pct)}`}>
              {fmtNum(ov?.last_price)}
            </span>
            <span className={`text-sm font-semibold ${priceColorClass(ov?.price_change_ratio_pct)}`}>
              {fmtSignedPct(ov?.price_change_ratio_pct)}
            </span>
            <span className="text-xs text-[var(--dsw-label-tertiary)]">
              成交额 {fmtCnyAmount(ov?.turnover)}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            className="dsh-btn !px-2.5"
            title={ov?.in_watchlist ? '移出自选股' : '加入自选股'}
            onClick={handleToggleWatch}
          >
            <Star
              size={14}
              className={ov?.in_watchlist ? 'fill-amber-400 text-amber-400' : 'text-[var(--dsw-label-secondary)]'}
            />
            <span>{ov?.in_watchlist ? '已自选' : '自选'}</span>
          </button>
          <button
            className="dsh-btn !px-2.5"
            disabled={syncingLive}
            onClick={handleSyncLive}
            title="从同花顺官方API实时补齐该股行情、K线与最新财报"
          >
            <RefreshCw size={13} className={syncingLive ? 'animate-spin' : ''} />
            <span>实时刷新</span>
          </button>
          <button
            className="dsh-btn !w-8 !px-0"
            onClick={onClose}
            title="收起详情面板"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {syncNote && (
        <div className="px-4 py-1.5 text-xs bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] border-b border-[var(--dsw-border)]">
          {syncNote}
        </div>
      )}

      {/* Body Scroll */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* AI Quick Skills Bar */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            className="dsh-btn dsh-btn-soft !h-7 !text-xs"
            onClick={() => onAskAiWithSkill(thscode, '/dupont-dive', ov?.name || thscode)}
          >
            <Sparkles size={13} />
            <span>AI 杜邦与三表深研</span>
          </button>
          <button
            className="dsh-btn !h-7 !text-xs"
            onClick={() => onAskAiWithSkill(thscode, '/forensics-audit', ov?.name || thscode)}
          >
            <ShieldAlert size={13} className="text-amber-500" />
            <span>AI 财务与现金流排雷</span>
          </button>
        </div>

        {/* Public Special-Data Highlight Badges (Limit Pool / Dragon-Tiger / Hot Rank / Anomaly) */}
        {bundle?.special &&
          (bundle.special.poolStatus ||
            bundle.special.lhbNetValue !== null ||
            bundle.special.hotRank !== null ||
            bundle.special.anomalyTag) && (
            <div className="flex flex-wrap gap-1.5 text-[11px] tabular-nums">
              {bundle.special.poolStatus === 'limit_up' && (
                <span className="px-2 py-0.5 rounded bg-rise-soft font-semibold">
                  涨停 {bundle.special.continueDays ? `${bundle.special.continueDays}板` : ''}
                  {bundle.special.sealMoney ? ` · 封单 ${fmtCnyAmount(bundle.special.sealMoney)}` : ''}
                </span>
              )}
              {bundle.special.hotRank !== null && (
                <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-500 font-medium">
                  同花顺热榜 #{bundle.special.hotRank}
                </span>
              )}
              {bundle.special.orgNetValue !== null && (
                <span
                  className={`px-2 py-0.5 rounded border border-[var(--dsw-border)] ${priceColorClass(
                    bundle.special.orgNetValue,
                  )}`}
                >
                  龙虎榜机构净买 {fmtCnyAmount(bundle.special.orgNetValue)}
                </span>
              )}
              {bundle.special.anomalyTag && (
                <span
                  className="px-2 py-0.5 rounded bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]"
                  title={bundle.special.anomalyReason ?? undefined}
                >
                  异动: {bundle.special.anomalyTag}
                </span>
              )}
            </div>
          )}

        <PinganInsightCard thscode={thscode} />

        {/* Core Snapshot Grid */}
        <div className="grid grid-cols-4 gap-2 tabular-nums">
          {[
            { k: '当日 VWAP', v: fmtNum(ov?.vwap) },
            { k: '20日 VWAP', v: fmtNum(ov?.vwap_20d) },
            { k: '当日换手率', v: fmtNum(ov?.turnover_rate_pct, 2, '%') },
            { k: '流通市值', v: fmtCnyAmount(ov?.float_market_cap) },
            { k: 'PE (TTM)', v: fmtNum(ov?.pe_ttm) },
            { k: 'PB (MRQ)', v: fmtNum(ov?.pb_mrq) },
            { k: 'PS (TTM)', v: fmtNum(ov?.ps_ttm) },
            { k: 'PCF (TTM)', v: fmtNum(ov?.pcf_ttm) },
            { k: '加权 ROE', v: fmtNum(ov?.roe, 2, '%') },
            { k: '销售毛利率', v: fmtNum(ov?.gross_margin, 2, '%') },
            { k: '营收同比', v: fmtSignedPct(ov?.revenue_yoy), colored: ov?.revenue_yoy },
            { k: '净利同比', v: fmtSignedPct(ov?.net_profit_yoy), colored: ov?.net_profit_yoy },
            { k: '20日动量', v: fmtSignedPct(ov?.ret_20d), colored: ov?.ret_20d },
            { k: 'RSI(14) / CMF', v: `${fmtNum(ov?.rsi_14, 1)} / ${fmtNum(ov?.cmf_20d, 2)}` },
            { k: '资产负债率', v: fmtNum(ov?.debt_to_assets, 1, '%') },
            { k: '净利现金含量', v: fmtNum(ov?.net_profit_cash_content, 1, '%') },
          ].map((m) => (
            <div
              key={m.k}
              className="px-2.5 py-2 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)]"
            >
              <div className="text-[11px] text-[var(--dsw-label-tertiary)]">{m.k}</div>
              <div
                className={`text-xs font-semibold mt-0.5 ${
                  m.colored !== undefined ? priceColorClass(m.colored) : ''
                }`}
              >
                {m.v}
              </div>
            </div>
          ))}
        </div>

        {/* K-Line Chart Card */}
        <div className="dsh-card p-3 space-y-2">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-xs font-medium">
              <TrendingUp size={14} className="text-[var(--dsw-brand)]" />
              <span>日 K 线走势与成交量</span>
              {showMa && (
                <span className="flex items-center gap-1.5 text-[11px] ml-1">
                  <span className="text-amber-500">● MA5</span>
                  <span className="text-[#5686fe]">● MA20</span>
                  <span className="text-purple-400">● MA60</span>
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <div className="flex items-center rounded-md border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] p-0.5 text-[11px]">
                {(
                  [
                    { id: '6m', label: '6月' },
                    { id: '1y', label: '1年' },
                    { id: '3y', label: '3年' },
                    { id: 'all', label: '10年全量' },
                  ] as const
                ).map((rng) => (
                  <button
                    key={rng.id}
                    onClick={() => setKlineRange(rng.id)}
                    className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                      klineRange === rng.id
                        ? 'bg-[var(--dsw-brand)] text-white font-medium'
                        : 'text-[var(--dsw-label-secondary)]'
                    }`}
                  >
                    {rng.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center rounded-md border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] p-0.5 text-[11px]">
                {(
                  [
                    { id: 'forward', label: '前复权' },
                    { id: 'none', label: '不复权' },
                    { id: 'backward', label: '后复权' },
                  ] as const
                ).map((adj) => (
                  <button
                    key={adj.id}
                    onClick={() => setKlineAdjust(adj.id)}
                    className={`px-1.5 py-0.5 rounded cursor-pointer transition ${
                      klineAdjust === adj.id
                        ? 'bg-[var(--dsw-bg-elevated)] font-semibold text-[var(--dsw-label-primary)]'
                        : 'text-[var(--dsw-label-secondary)]'
                    }`}
                  >
                    {adj.label}
                  </button>
                ))}
              </div>

              <button
                className="text-[11px] px-2 py-0.5 rounded border border-[var(--dsw-border)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                onClick={() => setShowMa((v) => !v)}
              >
                {showMa ? '隐藏均线' : '均线'}
              </button>
            </div>
          </div>

          {bundle && bundle.klines.length > 0 ? (
            <>
              <div ref={chartContainerRef} className="w-full h-[245px]" />
              <div className="flex items-center justify-between text-[11px] text-[var(--dsw-label-tertiary)] tabular-nums pt-0.5">
                <span>
                  覆盖区间: {toYmd(bundle.klines[0].date_ms)} ~{' '}
                  {toYmd(bundle.klines[bundle.klines.length - 1].date_ms)}（已载入{' '}
                  {bundle.klines.length.toLocaleString()} 根日K
                  {bundle.klineMeta?.appendedLiveQuoteBar ? ' · 含最新实时日K' : ''}）
                </span>
                <span>
                  复权事件 {bundle.klineMeta?.adjustmentEventsCount ?? 0} 次
                </span>
              </div>
            </>
          ) : (
            <div className="h-[180px] flex items-center justify-center text-xs text-[var(--dsw-label-tertiary)]">
              {loading ? '正在加载 K 线序列...' : '暂无本地日 K 数据，可点击右上角「实时刷新」或通过 Parquet 导入'}
            </div>
          )}
        </div>

        {/* Structured Financial Detail Tabs */}
        <div className="dsh-card overflow-hidden">
          <div className="px-3 py-2 border-b border-[var(--dsw-border)] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'indicators', label: '五维能力指标' },
                  { id: 'income', label: '利润表' },
                  { id: 'balance', label: '资产负债表' },
                  { id: 'cashflow', label: '现金流量表' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition ${
                    activeTab === tab.id
                      ? 'bg-[var(--dsw-brand)] text-white'
                      : 'text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {activeTab !== 'indicators' ? (
              <div className="flex items-center gap-1 text-xs">
                <button
                  onClick={() => setPeriod('annual')}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    period === 'annual'
                      ? 'bg-[var(--dsw-bg-layer-3)] font-semibold'
                      : 'text-[var(--dsw-label-tertiary)]'
                  }`}
                >
                  年报
                </button>
                <button
                  onClick={() => setPeriod('quarterly')}
                  className={`px-2 py-0.5 rounded cursor-pointer ${
                    period === 'quarterly'
                      ? 'bg-[var(--dsw-bg-layer-3)] font-semibold'
                      : 'text-[var(--dsw-label-tertiary)]'
                  }`}
                >
                  季报
                </button>
              </div>
            ) : (
              <span className="text-[11px] text-[var(--dsw-label-tertiary)]">
                报告期: {bundle?.indicators.report || '--'}
              </span>
            )}
          </div>

          <div className="p-3">
            {activeTab === 'indicators' && (
              <div className="space-y-3">
                {(['profitability', 'growth', 'cash-flow', 'solvency', 'operation'] as const).map(
                  (ab) => {
                    const list = groupedIndicators[ab] ?? [];
                    if (list.length === 0) return null;
                    return (
                      <div
                        key={ab}
                        className="rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] p-2.5"
                      >
                        <div className="text-xs font-semibold mb-2 flex items-center gap-1.5 text-[var(--dsw-label-primary)]">
                          <Layers size={13} className="text-[var(--dsw-brand)]" />
                          <span>{ABILITY_LABELS[ab]}</span>
                        </div>
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 tabular-nums">
                          {list.map((ind) => (
                            <div
                              key={ind.index_id}
                              className="flex items-center justify-between text-xs py-0.5 border-b border-dashed border-[var(--dsw-border)] last:border-b-0"
                            >
                              <span className="text-[var(--dsw-label-secondary)] truncate pr-2">
                                {ind.label}
                              </span>
                              <span className="font-semibold shrink-0">
                                {ind.value !== null ? `${ind.value.toFixed(2)}${ind.unit}` : '--'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  },
                )}
                {(bundle?.indicators.items.length ?? 0) === 0 && (
                  <div className="py-8 text-center text-xs text-[var(--dsw-label-tertiary)]">
                    暂无本地五维财务指标数据，点击右上角「实时刷新」可即时拉取
                  </div>
                )}
              </div>
            )}

            {activeTab === 'income' && (
              <StatementMatrix
                periods={(bundle?.incomeStatements ?? []).map(
                  (r) => `${r.fiscal_year} ${r.fiscal_period}`,
                )}
                rows={[
                  {
                    label: '营业总收入',
                    values: (bundle?.incomeStatements ?? []).map((r) =>
                      fmtCnyAmount(r.operating_income),
                    ),
                    bold: true,
                  },
                  {
                    label: '营业成本',
                    values: (bundle?.incomeStatements ?? []).map((r) =>
                      fmtCnyAmount(r.operating_costs),
                    ),
                  },
                  {
                    label: '研发费用',
                    values: (bundle?.incomeStatements ?? []).map((r) =>
                      fmtCnyAmount(r.research_and_development_expenses),
                    ),
                  },
                  {
                    label: '销售费用',
                    values: (bundle?.incomeStatements ?? []).map((r) => fmtCnyAmount(r.sales_fee)),
                  },
                  {
                    label: '管理费用',
                    values: (bundle?.incomeStatements ?? []).map((r) => fmtCnyAmount(r.manage_fee)),
                  },
                  {
                    label: '营业利润',
                    values: (bundle?.incomeStatements ?? []).map((r) =>
                      fmtCnyAmount(r.operating_profit),
                    ),
                  },
                  {
                    label: '归母净利润',
                    values: (bundle?.incomeStatements ?? []).map((r) =>
                      fmtCnyAmount(r.parent_holder_net_profit),
                    ),
                    bold: true,
                  },
                  {
                    label: '基本每股收益(元)',
                    values: (bundle?.incomeStatements ?? []).map((r) => fmtNum(r.basic_eps)),
                  },
                ]}
              />
            )}

            {activeTab === 'balance' && (
              <StatementMatrix
                periods={(bundle?.balanceSheets ?? []).map(
                  (r) => `${r.fiscal_year} ${r.fiscal_period}`,
                )}
                rows={[
                  {
                    label: '资产总计',
                    values: (bundle?.balanceSheets ?? []).map((r) => fmtCnyAmount(r.assets_total)),
                    bold: true,
                  },
                  {
                    label: '流动资产合计',
                    values: (bundle?.balanceSheets ?? []).map((r) =>
                      fmtCnyAmount(r.total_current_assets),
                    ),
                  },
                  {
                    label: '货币资金',
                    values: (bundle?.balanceSheets ?? []).map((r) => fmtCnyAmount(r.cash)),
                  },
                  {
                    label: '应收账款',
                    values: (bundle?.balanceSheets ?? []).map((r) =>
                      fmtCnyAmount(r.accounts_receivable),
                    ),
                  },
                  {
                    label: '非流动资产合计',
                    values: (bundle?.balanceSheets ?? []).map((r) =>
                      fmtCnyAmount(r.non_current_nets_total),
                    ),
                  },
                  {
                    label: '负债合计',
                    values: (bundle?.balanceSheets ?? []).map((r) => fmtCnyAmount(r.total_debt)),
                  },
                  {
                    label: '股东权益合计',
                    values: (bundle?.balanceSheets ?? []).map((r) =>
                      fmtCnyAmount(r.holder_equity_total),
                    ),
                    bold: true,
                  },
                ]}
              />
            )}

            {activeTab === 'cashflow' && (
              <StatementMatrix
                periods={(bundle?.cashFlows ?? []).map(
                  (r) => `${r.fiscal_year} ${r.fiscal_period}`,
                )}
                rows={[
                  {
                    label: '经营现金流量净额',
                    values: (bundle?.cashFlows ?? []).map((r) =>
                      fmtCnyAmount(r.act_cash_flow_net),
                    ),
                    bold: true,
                  },
                  {
                    label: '资本开支(购建长期资产)',
                    values: (bundle?.cashFlows ?? []).map((r) =>
                      fmtCnyAmount(r.pay_fixed_assets_etc_cash),
                    ),
                  },
                  {
                    label: '近似自由现金流(FCF)',
                    values: (bundle?.cashFlows ?? []).map((r) =>
                      r.act_cash_flow_net !== null && r.pay_fixed_assets_etc_cash !== null
                        ? fmtCnyAmount(r.act_cash_flow_net - r.pay_fixed_assets_etc_cash)
                        : '--',
                    ),
                    bold: true,
                  },
                  {
                    label: '投资现金流量净额',
                    values: (bundle?.cashFlows ?? []).map((r) =>
                      fmtCnyAmount(r.invest_cash_flow_net),
                    ),
                  },
                  {
                    label: '筹资现金流量净额',
                    values: (bundle?.cashFlows ?? []).map((r) =>
                      fmtCnyAmount(r.financing_cash_flow_net),
                    ),
                  },
                  {
                    label: '分配股利及偿息现金',
                    values: (bundle?.cashFlows ?? []).map((r) =>
                      fmtCnyAmount(r.pay_dividends_profits_interest_cash),
                    ),
                  },
                ]}
              />
            )}
          </div>
        </div>
      </div>
    </aside>
  );
};

const StatementMatrix: React.FC<{
  periods: string[];
  rows: Array<{ label: string; values: string[]; bold?: boolean }>;
}> = ({ periods, rows }) => {
  if (periods.length === 0) {
    return (
      <div className="py-8 text-center text-xs text-[var(--dsw-label-tertiary)] flex flex-col items-center gap-2">
        <FileSpreadsheet size={18} />
        <span>当前周期暂无已入库报表记录</span>
      </div>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs tabular-nums border-collapse">
        <thead>
          <tr className="border-b border-[var(--dsw-border)] text-[var(--dsw-label-tertiary)]">
            <th className="text-left py-1.5 pr-3 font-medium">科目 (CNY)</th>
            {periods.slice(0, 4).map((p) => (
              <th key={p} className="text-right py-1.5 px-2 font-medium whitespace-nowrap">
                {p}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.label}
              className="border-b border-[var(--dsw-border)] last:border-b-0 hover:bg-[var(--dsw-bg-hover)]"
            >
              <td
                className={`py-2 pr-3 whitespace-nowrap ${
                  row.bold ? 'font-semibold text-[var(--dsw-label-primary)]' : 'text-[var(--dsw-label-secondary)]'
                }`}
              >
                {row.label}
              </td>
              {row.values.slice(0, 4).map((v, idx) => (
                <td
                  key={idx}
                  className={`py-2 px-2 text-right whitespace-nowrap ${
                    row.bold ? 'font-semibold' : ''
                  }`}
                >
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};
