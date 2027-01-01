import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  Star,
  Download,
  RefreshCw,
  Database,
  ArrowUpDown,
  Sparkles,
  CheckCircle2,
  X,
} from 'lucide-react';
import type { DbCoverageStats, StockFactorRow, ThsPoolSummary } from '../../shared/types';
import {
  buildScreenerCsv,
  fmtCnyAmount,
  fmtDateTime,
  fmtNum,
  fmtSignedPct,
  priceColorClass,
} from '../utils/format';

import { LimitStreakPanel } from '../components/LimitStreakPanel';
import {
  PinganBulkAddButton,
  PinganInsightRow,
  PinganInsightToggle,
} from '../components/PinganInsight';
import { usePinganInsights } from '../state/pingan-insights';

interface Props {
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  dbStats: DbCoverageStats | null;
  poolSummary: ThsPoolSummary | null;
  onRefreshGlobalStats: () => Promise<void>;
  onNavigateTab: (tab: 'screener' | 'accounts') => void;
  refreshTrigger: number;
  initialFilterCodes?: string[] | null;
  initialFilterLabel?: string | null;
}

type LensMode = 'overview' | 'vwap_special' | 'valuation' | 'momentum' | 'cashflow';

export const MarketExplorerView: React.FC<Props> = ({
  selectedStock,
  onSelectStock,
  dbStats,
  poolSummary,
  onRefreshGlobalStats,
  onNavigateTab,
  refreshTrigger,
  initialFilterCodes = null,
  initialFilterLabel = null,
}) => {
  const [rows, setRows] = useState<StockFactorRow[]>([]);
  const [totalMatched, setTotalMatched] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyWatchlist, setOnlyWatchlist] = useState(false);
  const [exchange, setExchange] = useState<string>('');
  const [activeFilterCodes, setActiveFilterCodes] = useState<string[] | null>(
    initialFilterCodes && initialFilterCodes.length > 0 ? initialFilterCodes : null,
  );
  const [filterLabel, setFilterLabel] = useState(initialFilterLabel);
  const [board, setBoard] = useState<'quotes' | 'streak'>('quotes');
  const [expandedInsight, setExpandedInsight] = useState<string | null>(null);
  const [lens, setLens] = useState<LensMode>('overview');
  const [sortBy, setSortBy] = useState<string>('turnover');
  const [sortOrder, setSortOrder] = useState<'DESC' | 'ASC'>('DESC');
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const rowCodes = useMemo(() => rows.map((r) => r.thscode), [rows]);
  const { insights } = usePinganInsights(rowCodes);

  const loadRows = useCallback(async () => {
    setLoading(true);
    try {
      const res = await window.fdc.executeMathScreener({
        mode: 'hybrid',
        logic: 'AND',
        conditions: [],
        filterFormula: '',
        scoreFormula: '',
        sortBy,
        sortOrder,
        limit: 300,
        onlyWatchlist,
        exchangeFilter: exchange || undefined,
        searchQuery: searchQuery || undefined,
        thscodes:
          activeFilterCodes && activeFilterCodes.length > 0 ? activeFilterCodes : undefined,
      });
      if (res.ok) {
        setRows(res.rows);
        setTotalMatched(res.totalMatched);
      }
    } finally {
      setLoading(false);
    }
  }, [sortBy, sortOrder, onlyWatchlist, exchange, searchQuery, activeFilterCodes]);

  useEffect(() => {
    loadRows();
  }, [loadRows, refreshTrigger]);

  const handleSort = (col: string) => {
    if (sortBy === col) {
      setSortOrder((d) => (d === 'DESC' ? 'ASC' : 'DESC'));
    } else {
      setSortBy(col);
      setSortOrder('DESC');
    }
  };

  const handleToggleStar = async (e: React.MouseEvent, thscode: string) => {
    e.stopPropagation();
    await window.fdc.toggleWatchlist(thscode);
    await loadRows();
    await onRefreshGlobalStats();
  };

  const handleSeedDemo = async () => {
    setLoading(true);
    try {
      const res = await window.fdc.seedDemoData();
      await onRefreshGlobalStats();
      await loadRows();
      setToast(`已载入 ${res.stocks} 只核心 A 股全维样本（含 ${res.bars.toLocaleString()} 条日 K 与三表数据）`);
      setTimeout(() => setToast(null), 3500);
    } finally {
      setLoading(false);
    }
  };

  const handleQuickSyncSnapshots = async () => {
    if (!poolSummary || poolSummary.healthyAccounts === 0) {
      onNavigateTab('accounts');
      return;
    }
    try {
      setToast('已启动多账号并发刷新全市场实时行情与估值...');
      await window.fdc.startSyncTask('snapshots');
      await onRefreshGlobalStats();
      await loadRows();
      setToast('全市场实时行情与估值快照已更新完成');
      setTimeout(() => setToast(null), 3500);
    } catch (err) {
      setToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportCsv = async () => {
    const csv = buildScreenerCsv(rows);
    const res = await window.fdc.exportCsv(csv, `fdc-market-view-${Date.now()}.csv`);
    if (res.saved) {
      setToast(`已导出 ${rows.length} 条记录至 ${res.filePath}`);
      setTimeout(() => setToast(null), 3500);
    }
  };

  return (
    <div className="h-full flex flex-col overflow-hidden p-5 gap-4">
      {/* Top KPI & Quick Actions Strip */}
      <div className="flex flex-wrap items-stretch gap-3 shrink-0">
        <div className="flex-1 min-w-[420px] grid grid-cols-2 2xl:grid-cols-4 gap-2.5 tabular-nums">
          <div className="dsh-card px-3.5 py-2.5">
            <div className="text-[11.5px] text-[var(--dsw-label-tertiary)] flex items-center justify-between gap-1.5">
              <span className="truncate">本地数仓标的</span>
              {dbStats?.isDemoData && (
                <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-500 whitespace-nowrap shrink-0">
                  演示样本
                </span>
              )}
            </div>
            <div className="text-lg font-bold mt-0.5">{dbStats?.tickerCount?.toLocaleString() ?? 0}</div>
            <div className="text-[11px] text-[var(--dsw-label-tertiary)] truncate">
              自选股 {dbStats?.watchlistCount ?? 0} 只
            </div>
          </div>

          <div className="dsh-card px-3.5 py-2.5">
            <div className="text-[11.5px] text-[var(--dsw-label-tertiary)] truncate">本地日 K 线储备</div>
            <div className="text-lg font-bold mt-0.5">
              {dbStats?.dailyBarCount?.toLocaleString() ?? 0}
            </div>
            <div className="text-[11px] text-[var(--dsw-label-tertiary)] truncate">
              {dbStats?.dailyBarStocks ?? 0} 股
              {dbStats?.earliestBarDateMs && dbStats?.latestBarDateMs
                ? ` · ${new Date(dbStats.earliestBarDateMs + 8 * 3600 * 1000).toISOString().slice(0, 10)}~${new Date(dbStats.latestBarDateMs + 8 * 3600 * 1000).toISOString().slice(0, 10)}`
                : ''}
            </div>
          </div>

          <div className="dsh-card px-3.5 py-2.5">
            <div className="text-[11.5px] text-[var(--dsw-label-tertiary)] truncate">财务三表与指标</div>
            <div className="text-lg font-bold mt-0.5">
              {dbStats?.indicatorStockCount?.toLocaleString() ?? 0}
            </div>
            <div className="text-[11px] text-[var(--dsw-label-tertiary)] truncate">
              利润表 {dbStats?.incomeCount ?? 0} 期 · {fmtDateTime(dbStats?.latestQuoteTimeMs)}
            </div>
          </div>

          <div
            className="dsh-card px-3.5 py-2.5 cursor-pointer hover:border-[var(--dsw-brand)] transition"
            onClick={() => onNavigateTab('accounts')}
          >
            <div className="text-[11.5px] text-[var(--dsw-label-tertiary)] truncate">同花顺并发账号池</div>
            <div className="text-lg font-bold mt-0.5 flex items-center gap-1.5">
              <span
                className={`inline-block w-2 h-2 rounded-full ${
                  (poolSummary?.healthyAccounts ?? 0) > 0 ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span>
                {poolSummary?.healthyAccounts ?? 0} / {poolSummary?.totalAccounts ?? 0}
              </span>
            </div>
            <div className="text-[11px] text-[var(--dsw-label-tertiary)] truncate">
              并发容量 {poolSummary?.aggregateQpsCapacity ?? 0} QPS
            </div>
          </div>
        </div>

        <div className="w-full 2xl:w-[330px] dsh-card px-4 py-2.5 flex flex-col justify-between gap-2">
          <div className="text-xs font-medium text-[var(--dsw-label-secondary)] flex items-center justify-between gap-2">
            <span>快捷数据与选股操作</span>
            <button
              onClick={() => onNavigateTab('screener')}
              className="text-[var(--dsw-brand-text)] hover:underline flex items-center gap-1 cursor-pointer text-xs whitespace-nowrap"
            >
              <Sparkles size={12} />
              <span>前往双模筛选台 →</span>
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button className="dsh-btn dsh-btn-primary flex-1" onClick={handleQuickSyncSnapshots}>
              <RefreshCw size={13} />
              <span>
                {(poolSummary?.healthyAccounts ?? 0) > 0
                  ? '并发刷新实时行情'
                  : '配置同花顺账号池'}
              </span>
            </button>
            <button
              className="dsh-btn shrink-0"
              onClick={handleSeedDemo}
              title="一键重置或载入30只A股行业龙头全套K线与财报样本"
            >
              <Database size={13} />
              <span>重置演示库</span>
            </button>
          </div>
        </div>
      </div>

      {toast && (
        <div className="px-3.5 py-2 rounded-lg bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] text-xs flex items-center gap-2 shrink-0">
          <CheckCircle2 size={14} />
          <span>{toast}</span>
        </div>
      )}

      <div className="flex items-center gap-1 shrink-0 border-b border-[var(--dsw-border)] text-xs">
        {(
          [
            { id: 'quotes', label: '行情与研究' },
            { id: 'streak', label: '连续涨跌停榜' },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            onClick={() => setBoard(t.id)}
            className={`px-3 py-1.5 -mb-px border-b-2 cursor-pointer transition ${
              board === t.id
                ? 'border-[var(--dsw-brand)] font-semibold'
                : 'border-transparent text-[var(--dsw-label-secondary)] hover:text-[var(--dsw-label-primary)]'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {board === 'streak' && (
        <LimitStreakPanel
          selectedStock={selectedStock}
          onSelectStock={onSelectStock}
          hasThsAccount={(poolSummary?.healthyAccounts ?? 0) > 0}
          onConfigureAccounts={() => onNavigateTab('accounts')}
          onRefreshGlobalStats={onRefreshGlobalStats}
          onShowInExplorer={(codes, label) => {
            setActiveFilterCodes(codes);
            setFilterLabel(label);
            setBoard('quotes');
          }}
          refreshTrigger={refreshTrigger}
        />
      )}

      {board === 'quotes' && (
      <>
      {/* Filter & Lens Toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search
              size={14}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dsw-label-tertiary)]"
            />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索代码 / 简称 / 行业..."
              className="dsh-input !pl-8 w-56"
            />
          </div>

          <button
            onClick={() => setOnlyWatchlist((v) => !v)}
            className={`dsh-btn ${onlyWatchlist ? 'dsh-btn-soft !border-[var(--dsw-brand)]' : ''}`}
          >
            <Star size={13} className={onlyWatchlist ? 'fill-amber-400 text-amber-400' : ''} />
            <span>仅看自选股</span>
          </button>

          {activeFilterCodes && activeFilterCodes.length > 0 && (
            <div className="inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs">
              <Sparkles size={12} />
              <span className="max-w-[220px] truncate">
                AI/选股池聚焦：{filterLabel || '精选标的'} ({activeFilterCodes.length})
              </span>
              <button
                onClick={() => setActiveFilterCodes(null)}
                className="p-0.5 rounded hover:bg-emerald-500/20 cursor-pointer"
                title="清除选股池过滤，恢复查看全市场"
              >
                <X size={12} />
              </button>
            </div>
          )}

          <div className="flex items-center rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] p-0.5 text-xs">
            {[
              { code: '', label: '全市场' },
              { code: 'SH', label: '沪市 SH' },
              { code: 'SZ', label: '深市 SZ' },
              { code: 'BJ', label: '北交 BJ' },
            ].map((item) => (
              <button
                key={item.code}
                onClick={() => setExchange(item.code)}
                className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                  exchange === item.code
                    ? 'bg-[var(--dsw-bg-elevated)] font-semibold shadow-xs'
                    : 'text-[var(--dsw-label-secondary)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {/* Column Lens Switcher */}
          <div className="flex items-center rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] p-0.5 text-xs">
            {(
              [
                { id: 'overview', label: '全景综合' },
                { id: 'vwap_special', label: 'VWAP·换手·龙虎热榜' },
                { id: 'valuation', label: '估值与盈利' },
                { id: 'momentum', label: '均线与技术震荡' },
                { id: 'cashflow', label: '财务与现金流' },
              ] as const
            ).map((l) => (
              <button
                key={l.id}
                onClick={() => setLens(l.id)}
                className={`px-2.5 py-1 rounded-md cursor-pointer transition whitespace-nowrap ${
                  lens === l.id
                    ? 'bg-[var(--dsw-brand)] text-white font-medium'
                    : 'text-[var(--dsw-label-secondary)]'
                }`}
              >
                {l.label}
              </button>
            ))}
          </div>

          <PinganBulkAddButton codes={rowCodes} />
          <button className="dsh-btn" onClick={handleExportCsv}>
            <Download size={13} />
            <span>导出 CSV</span>
          </button>
        </div>
      </div>

      {/* Main High-Density Research Table */}
      <div className="flex-1 dsh-card overflow-hidden flex flex-col min-h-0">
        <div className="flex-1 overflow-auto @container">
          <table className="w-full text-xs tabular-nums border-collapse">
            <thead className="sticky top-0 z-10 bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] border-b border-[var(--dsw-border)]">
              <tr>
                <th className="w-9 py-2.5 px-2 text-center">★</th>
                <th className="py-2.5 px-3 text-left font-medium">标的 / 代码</th>
                <th className="py-2.5 px-2 text-left font-medium">行业</th>
                <SortHeader label="最新价" col="last_price" current={sortBy} onSort={handleSort} />
                <SortHeader
                  label="涨跌幅"
                  col="price_change_ratio_pct"
                  current={sortBy}
                  onSort={handleSort}
                />
                <SortHeader label="成交额" col="turnover" current={sortBy} onSort={handleSort} />
                <th className="py-2.5 px-2 text-right font-medium whitespace-nowrap">平安 AI</th>

                {lens === 'overview' && (
                  <>
                    <SortHeader label="20日涨跌" col="ret_20d" current={sortBy} onSort={handleSort} />
                    <SortHeader label="PE(TTM)" col="pe_ttm" current={sortBy} onSort={handleSort} />
                    <SortHeader label="PB(MRQ)" col="pb_mrq" current={sortBy} onSort={handleSort} />
                    <SortHeader label="ROE" col="roe" current={sortBy} onSort={handleSort} />
                    <SortHeader label="毛利率" col="gross_margin" current={sortBy} onSort={handleSort} />
                    <SortHeader label="营收同比" col="revenue_yoy" current={sortBy} onSort={handleSort} />
                    <SortHeader
                      label="净利同比"
                      col="net_profit_yoy"
                      current={sortBy}
                      onSort={handleSort}
                    />
                  </>
                )}

                {lens === 'vwap_special' && (
                  <>
                    <SortHeader label="当日VWAP" col="vwap" current={sortBy} onSort={handleSort} />
                    <SortHeader label="20日VWAP" col="vwap_20d" current={sortBy} onSort={handleSort} />
                    <SortHeader label="换手率" col="turnover_rate_pct" current={sortBy} onSort={handleSort} />
                    <SortHeader label="流通市值" col="float_market_cap" current={sortBy} onSort={handleSort} />
                    <SortHeader label="CMF(20)" col="cmf_20d" current={sortBy} onSort={handleSort} />
                    <SortHeader label="机构净买" col="org_net_value" current={sortBy} onSort={handleSort} />
                    <SortHeader label="热股排名" col="hot_rank" current={sortBy} onSort={handleSort} />
                  </>
                )}

                {lens === 'valuation' && (
                  <>
                    <SortHeader label="PE(TTM)" col="pe_ttm" current={sortBy} onSort={handleSort} />
                    <SortHeader label="PB(MRQ)" col="pb_mrq" current={sortBy} onSort={handleSort} />
                    <SortHeader label="PS(TTM)" col="ps_ttm" current={sortBy} onSort={handleSort} />
                    <SortHeader label="PCF(TTM)" col="pcf_ttm" current={sortBy} onSort={handleSort} />
                    <SortHeader label="加权ROE" col="roe" current={sortBy} onSort={handleSort} />
                    <SortHeader label="扣非ROE" col="deduct_roe" current={sortBy} onSort={handleSort} />
                    <SortHeader label="每股EPS" col="basic_eps" current={sortBy} onSort={handleSort} />
                  </>
                )}

                {lens === 'momentum' && (
                  <>
                    <SortHeader label="5日涨跌" col="ret_5d" current={sortBy} onSort={handleSort} />
                    <SortHeader label="20日动量" col="ret_20d" current={sortBy} onSort={handleSort} />
                    <SortHeader label="MA20" col="ma20" current={sortBy} onSort={handleSort} />
                    <SortHeader
                      label="MA20乖离"
                      col="ma20_bias_pct"
                      current={sortBy}
                      onSort={handleSort}
                    />
                    <SortHeader label="RSI(14)" col="rsi_14" current={sortBy} onSort={handleSort} />
                    <SortHeader label="60日夏普" col="sharpe_60d" current={sortBy} onSort={handleSort} />
                    <SortHeader
                      label="距年高点"
                      col="high_52w_pct"
                      current={sortBy}
                      onSort={handleSort}
                    />
                  </>
                )}

                {lens === 'cashflow' && (
                  <>
                    <SortHeader
                      label="营业收入"
                      col="operating_income"
                      current={sortBy}
                      onSort={handleSort}
                    />
                    <SortHeader
                      label="归母净利"
                      col="parent_holder_net_profit"
                      current={sortBy}
                      onSort={handleSort}
                    />
                    <SortHeader
                      label="经营现金流"
                      col="act_cash_flow_net"
                      current={sortBy}
                      onSort={handleSort}
                    />
                    <SortHeader
                      label="净利现金含量"
                      col="net_profit_cash_content"
                      current={sortBy}
                      onSort={handleSort}
                    />
                    <SortHeader
                      label="资产负债率"
                      col="debt_to_assets"
                      current={sortBy}
                      onSort={handleSort}
                    />
                    <SortHeader
                      label="研发费用率"
                      col="rd_ratio_pct"
                      current={sortBy}
                      onSort={handleSort}
                    />
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const active = selectedStock === r.thscode;
                return (
                  <React.Fragment key={r.thscode}>
                  <tr
                    onClick={() => onSelectStock(r.thscode)}
                    className={`border-b border-[var(--dsw-border)] cursor-pointer transition ${
                      active
                        ? 'bg-[var(--dsw-bg-active)]'
                        : 'hover:bg-[var(--dsw-bg-hover)]'
                    }`}
                  >
                    <td
                      className="py-2.5 px-2 text-center"
                      onClick={(e) => handleToggleStar(e, r.thscode)}
                    >
                      <Star
                        size={13}
                        className={`inline ${
                          r.in_watchlist
                            ? 'fill-amber-400 text-amber-400'
                            : 'text-[var(--dsw-label-tertiary)] opacity-50 hover:opacity-100'
                        }`}
                      />
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="font-semibold text-[var(--dsw-label-primary)]">{r.name}</div>
                      <div className="text-[11px] font-mono text-[var(--dsw-label-tertiary)]">
                        {r.thscode}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap text-[var(--dsw-label-secondary)]">
                      {r.industry || '--'}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-semibold ${priceColorClass(
                        r.price_change_ratio_pct,
                      )}`}
                    >
                      {fmtNum(r.last_price)}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded font-semibold ${
                          (r.price_change_ratio_pct ?? 0) > 0
                            ? 'bg-rise-soft'
                            : (r.price_change_ratio_pct ?? 0) < 0
                              ? 'bg-fall-soft'
                              : 'text-[var(--dsw-label-secondary)]'
                        }`}
                      >
                        {fmtSignedPct(r.price_change_ratio_pct)}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right text-[var(--dsw-label-secondary)]">
                      {fmtCnyAmount(r.turnover)}
                    </td>
                    <td className="py-2.5 px-2 text-right">
                      <PinganInsightToggle
                        thscode={r.thscode}
                        expanded={expandedInsight === r.thscode}
                        onToggle={() =>
                          setExpandedInsight((c) => (c === r.thscode ? null : r.thscode))
                        }
                      />
                    </td>

                    {lens === 'overview' && (
                      <>
                        <td className={`py-2.5 px-3 text-right ${priceColorClass(r.ret_20d)}`}>
                          {fmtSignedPct(r.ret_20d)}
                        </td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.pe_ttm, 1)}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.pb_mrq, 2)}</td>
                        <td className="py-2.5 px-3 text-right font-medium">{fmtNum(r.roe, 1, '%')}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.gross_margin, 1, '%')}</td>
                        <td className={`py-2.5 px-3 text-right ${priceColorClass(r.revenue_yoy)}`}>
                          {fmtSignedPct(r.revenue_yoy, 1)}
                        </td>
                        <td className={`py-2.5 px-3 text-right ${priceColorClass(r.net_profit_yoy)}`}>
                          {fmtSignedPct(r.net_profit_yoy, 1)}
                        </td>
                      </>
                    )}

                    {lens === 'vwap_special' && (
                      <>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.vwap)}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.vwap_20d)}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.turnover_rate_pct, 2, '%')}</td>
                        <td className="py-2.5 px-3 text-right">{fmtCnyAmount(r.float_market_cap)}</td>
                        <td className={`py-2.5 px-3 text-right ${priceColorClass(r.cmf_20d)}`}>
                          {fmtNum(r.cmf_20d, 2)}
                        </td>
                        <td className={`py-2.5 px-3 text-right ${priceColorClass(r.org_net_value)}`}>
                          {fmtCnyAmount(r.org_net_value)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {r.hot_rank !== null ? `#${r.hot_rank}` : '--'}
                        </td>
                      </>
                    )}

                    {lens === 'valuation' && (
                      <>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.pe_ttm, 1)}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.pb_mrq, 2)}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.ps_ttm, 2)}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.pcf_ttm, 1)}</td>
                        <td className="py-2.5 px-3 text-right font-semibold">{fmtNum(r.roe, 2, '%')}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.deduct_roe, 2, '%')}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.basic_eps, 2)}</td>
                      </>
                    )}

                    {lens === 'momentum' && (
                      <>
                        <td className={`py-2.5 px-3 text-right ${priceColorClass(r.ret_5d)}`}>
                          {fmtSignedPct(r.ret_5d)}
                        </td>
                        <td className={`py-2.5 px-3 text-right font-medium ${priceColorClass(r.ret_20d)}`}>
                          {fmtSignedPct(r.ret_20d)}
                        </td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.ma20)}</td>
                        <td className={`py-2.5 px-3 text-right ${priceColorClass(r.ma20_bias_pct)}`}>
                          {fmtSignedPct(r.ma20_bias_pct)}
                        </td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.rsi_14, 1)}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.sharpe_60d, 2)}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.high_52w_pct, 1, '%')}</td>
                      </>
                    )}

                    {lens === 'cashflow' && (
                      <>
                        <td className="py-2.5 px-3 text-right">{fmtCnyAmount(r.operating_income)}</td>
                        <td className="py-2.5 px-3 text-right">
                          {fmtCnyAmount(r.parent_holder_net_profit)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-medium">
                          {fmtCnyAmount(r.act_cash_flow_net)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {fmtNum(r.net_profit_cash_content, 1, '%')}
                        </td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.debt_to_assets, 1, '%')}</td>
                        <td className="py-2.5 px-3 text-right">{fmtNum(r.rd_ratio_pct, 1, '%')}</td>
                      </>
                    )}
                  </tr>
                  {expandedInsight === r.thscode && insights.has(r.thscode) && (
                    <PinganInsightRow thscode={r.thscode} colSpan={15} />
                  )}
                  </React.Fragment>
                );
              })}

              {rows.length === 0 && !loading && (
                <tr>
                  <td colSpan={15} className="py-16 text-center text-[var(--dsw-label-tertiary)]">
                    未找到符合过滤条件的股票标的。可清空搜索框或点击上方「演示样本」初始化数据。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-2 border-t border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] text-xs text-[var(--dsw-label-tertiary)] flex items-center justify-between">
          <span>
            共匹配 <strong className="text-[var(--dsw-label-primary)]">{totalMatched}</strong> 只股票（展示前{' '}
            {rows.length} 只）· 点击任意行展开右侧 K 线与三大财务报表穿透视图
          </span>
          <span>排序字段: {sortBy} ({sortOrder})</span>
        </div>
      </div>
      </>
      )}
    </div>
  );
};

const SortHeader: React.FC<{
  label: string;
  col: string;
  current: string;
  onSort: (col: string) => void;
}> = ({ label, col, current, onSort }) => (
  <th
    onClick={() => onSort(col)}
    className="py-2.5 px-3 text-right font-medium cursor-pointer select-none hover:text-[var(--dsw-label-primary)] whitespace-nowrap"
  >
    <span className="inline-flex items-center gap-1 justify-end">
      <span>{label}</span>
      <ArrowUpDown
        size={11}
        className={current === col ? 'text-[var(--dsw-brand)]' : 'opacity-40'}
      />
    </span>
  </th>
);
