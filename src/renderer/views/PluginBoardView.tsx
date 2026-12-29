import React, { useCallback, useEffect, useState } from 'react';
import {
  Blocks,
  Code2,
  Download,
  RefreshCw,
  Sparkles,
  Star,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Wrench,
} from 'lucide-react';
import type { FdcPluginManifest, MathScreenerResponse } from '../../shared/types';
import {
  buildScreenerCsv,
  fmtCnyAmount,
  fmtNum,
  fmtSignedPct,
  priceColorClass,
} from '../utils/format';

interface Props {
  pluginId: string;
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  onRefreshGlobalStats: () => Promise<void>;
  onAskAiUpgradePlugin: (plugin: FdcPluginManifest) => void;
}

export const PluginBoardView: React.FC<Props> = ({
  pluginId,
  selectedStock,
  onSelectStock,
  onRefreshGlobalStats,
  onAskAiUpgradePlugin,
}) => {
  const [plugin, setPlugin] = useState<FdcPluginManifest | null>(null);
  const [res, setRes] = useState<MathScreenerResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [showSql, setShowSql] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const loadBoard = useCallback(async () => {
    setLoading(true);
    try {
      const pRes = await window.fdc.listPlugins();
      const found = pRes.plugins.find((p) => p.id === pluginId) || null;
      setPlugin(found);
      if (found?.board) {
        const boardRes = await window.fdc.runPluginBoard(pluginId);
        setRes(boardRes);
      }
    } finally {
      setLoading(false);
    }
  }, [pluginId]);

  useEffect(() => {
    void loadBoard();
    const unsub = window.fdc.onExtensionsChanged(() => {
      void loadBoard();
    });
    return unsub;
  }, [loadBoard]);

  const stockCodes = (res?.rawRows ?? [])
    .map((r) => (typeof r.thscode === 'string' ? r.thscode : null))
    .filter((c): c is string => Boolean(c));

  const handleBatchWatchlist = async () => {
    if (stockCodes.length === 0) return;
    await window.fdc.batchWatchlist(stockCodes);
    await onRefreshGlobalStats();
    setToast(`已将看板命中的 ${stockCodes.length} 只股票加入自选股池`);
    setTimeout(() => setToast(null), 3200);
  };

  const handleExportCsv = async () => {
    if (!res) return;
    if (res.rows && res.rows.length > 0 && (!res.columns || res.columns.length === 0)) {
      const out = await window.fdc.exportCsv(
        buildScreenerCsv(res.rows),
        `fdc-plugin-${pluginId}-${Date.now()}.csv`,
      );
      if (out.saved) {
        setToast(`已导出至 ${out.filePath}`);
        setTimeout(() => setToast(null), 3200);
      }
      return;
    }
    const cols = res.columns ?? Object.keys(res.rawRows?.[0] ?? {});
    if (cols.length === 0) return;
    const escapeCell = (v: unknown) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [
      cols.join(','),
      ...(res.rawRows ?? []).map((row) => cols.map((c) => escapeCell(row[c])).join(',')),
    ];
    const out = await window.fdc.exportCsv(
      lines.join('\n'),
      `fdc-plugin-${pluginId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${Date.now()}.csv`,
    );
    if (out.saved) {
      setToast(`已导出 ${res.rawRows?.length ?? 0} 行数据至 ${out.filePath}`);
      setTimeout(() => setToast(null), 3200);
    }
  };

  if (!plugin && !loading) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center space-y-2">
        <Blocks size={32} className="text-[var(--dsw-label-tertiary)]" />
        <div className="text-sm font-semibold">未找到该插件 ({pluginId})</div>
        <div className="text-xs text-[var(--dsw-label-secondary)]">
          该自定义插件可能已被卸载或尚未声明可视化看板。
        </div>
      </div>
    );
  }

  const columns = res?.columns ?? Object.keys(res?.rawRows?.[0] ?? {});
  const rawRows = res?.rawRows ?? [];

  return (
    <div className="h-full flex flex-col overflow-hidden p-5 gap-4">
      {/* Plugin Board Header Card */}
      <div className="dsh-card p-4 space-y-3 shrink-0">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple-500/15 text-purple-400 text-[11px] font-medium">
                <Blocks size={12} />
                <span>DSH 插件专属看板</span>
              </span>
              <h2 className="text-base font-bold text-[var(--dsw-label-primary)]">
                {plugin?.board?.title || plugin?.name || pluginId}
              </h2>
              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-tertiary)]">
                {plugin?.id} · v{plugin?.version}
              </span>
            </div>
            <p className="text-xs text-[var(--dsw-label-secondary)]">
              {plugin?.board?.subtitle || plugin?.description}
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {plugin && (
              <button
                onClick={() => onAskAiUpgradePlugin(plugin)}
                className="dsh-btn dsh-btn-soft"
                title="在 AI 创造模式中通过自然语言迭代此插件看板或工具逻辑"
              >
                <Sparkles size={13} />
                <span>AI 自然语言升级此插件</span>
              </button>
            )}
            {stockCodes.length > 0 && (
              <button onClick={handleBatchWatchlist} className="dsh-btn">
                <Star size={13} />
                <span>全部加自选 ({stockCodes.length})</span>
              </button>
            )}
            <button onClick={handleExportCsv} className="dsh-btn">
              <Download size={13} />
              <span>导出 CSV</span>
            </button>
            <button
              onClick={() => void loadBoard()}
              disabled={loading}
              className="dsh-btn dsh-btn-primary"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
              <span>{loading ? '刷新中...' : '刷新看板'}</span>
            </button>
          </div>
        </div>

        {/* Summary Metrics & SQL Inspector Toggle */}
        <div className="pt-2 border-t border-[var(--dsw-border)] flex items-center justify-between gap-3 flex-wrap text-xs tabular-nums">
          <div className="flex items-center gap-4 flex-wrap">
            <span>
              实时命中{' '}
              <strong className="text-sm text-[var(--dsw-brand-text)]">
                {res?.totalMatched ?? rawRows.length}
              </strong>{' '}
              条记录
            </span>
            <span className="text-[var(--dsw-label-tertiary)]">
              DuckDB 引擎耗时 {res?.elapsedMs ?? 0} ms
            </span>
            {res?.summary?.medianPe !== null && res?.summary?.medianPe !== undefined && (
              <span className="text-[var(--dsw-label-secondary)]">
                中位 PE <strong>{fmtNum(res.summary.medianPe, 1)}</strong>
              </span>
            )}
            {res?.summary?.medianRoe !== null && res?.summary?.medianRoe !== undefined && (
              <span className="text-[var(--dsw-label-secondary)]">
                中位 ROE <strong>{fmtNum(res.summary.medianRoe, 1, '%')}</strong>
              </span>
            )}
            {plugin && plugin.tools.length > 0 && (
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--dsw-label-tertiary)]">
                <Wrench size={11} />
                <span>挂载工具: {plugin.tools.map((t) => t.name).join(', ')}</span>
              </span>
            )}
          </div>

          <button
            onClick={() => setShowSql((v) => !v)}
            className="text-[11.5px] text-[var(--dsw-label-tertiary)] hover:text-[var(--dsw-label-primary)] flex items-center gap-1 cursor-pointer"
          >
            <Code2 size={12} />
            <span>查看看板底层 DuckDB SQL</span>
            {showSql ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        </div>

        {showSql && plugin?.board?.sql && (
          <pre className="p-3 rounded-xl bg-[var(--dsw-bg-base)] border border-[var(--dsw-border)] text-[11.5px] font-mono text-[var(--dsw-label-secondary)] overflow-x-auto">
            {plugin.board.sql}
          </pre>
        )}
      </div>

      {toast && (
        <div className="px-3.5 py-2 rounded-lg bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] text-xs flex items-center gap-2 shrink-0">
          <CheckCircle2 size={14} />
          <span>{toast}</span>
        </div>
      )}

      {/* Main Dynamic Data Grid */}
      <div className="flex-1 dsh-card overflow-hidden flex flex-col min-h-0">
        {res?.error ? (
          <div className="p-6 text-xs text-red-400 space-y-1.5">
            <div className="font-semibold text-sm">插件看板 SQL 执行异常</div>
            <div className="font-mono">{res.error}</div>
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-auto">
              <table className="w-full text-xs tabular-nums border-collapse">
                <thead className="sticky top-0 z-10 bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] border-b border-[var(--dsw-border)]">
                  <tr>
                    <th className="py-2.5 px-3 text-left font-medium w-10">#</th>
                    {columns.map((col) => (
                      <th
                        key={col}
                        className={`py-2.5 px-3 font-medium whitespace-nowrap ${
                          isTextColumn(col) ? 'text-left' : 'text-right'
                        }`}
                      >
                        {formatColumnLabel(col)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rawRows.map((row, idx) => {
                    const code = typeof row.thscode === 'string' ? row.thscode : null;
                    const active = code && selectedStock === code;
                    return (
                      <tr
                        key={code ? `${code}-${idx}` : idx}
                        onClick={() => {
                          if (code) onSelectStock(code);
                        }}
                        className={`border-b border-[var(--dsw-border)] transition ${
                          code ? 'cursor-pointer' : ''
                        } ${
                          active
                            ? 'bg-[var(--dsw-bg-active)]'
                            : 'hover:bg-[var(--dsw-bg-hover)]'
                        }`}
                      >
                        <td className="py-2.5 px-3 text-[var(--dsw-label-tertiary)]">{idx + 1}</td>
                        {columns.map((col) => (
                          <td
                            key={col}
                            className={`py-2.5 px-3 whitespace-nowrap ${
                              isTextColumn(col) ? 'text-left' : 'text-right'
                            }`}
                          >
                            {renderBoardCell(col, row[col])}
                          </td>
                        ))}
                      </tr>
                    );
                  })}

                  {rawRows.length === 0 && !loading && (
                    <tr>
                      <td
                        colSpan={Math.max(2, columns.length + 1)}
                        className="py-16 text-center text-[var(--dsw-label-tertiary)]"
                      >
                        当前数据库截面下暂无命中记录。可刷新实时行情或点击上方「AI 自然语言升级此插件」调整阈值。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-2 border-t border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] text-xs text-[var(--dsw-label-tertiary)] flex items-center justify-between">
              <span>
                共展示 <strong className="text-[var(--dsw-label-primary)]">{rawRows.length}</strong>{' '}
                行实时查询结果
                {stockCodes.length > 0 && ' · 点击任意股票行可在最右侧侧边栏穿透查看 K 线与三大财务报表'}
              </span>
              <span className="font-mono text-[11px]">{plugin?.id}</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

const COLUMN_LABEL_MAP: Record<string, string> = {
  thscode: '代码',
  ticker: '代码',
  name: '简称',
  industry: '行业',
  exchange: '市场',
  last_price: '最新价',
  price_change_ratio_pct: '涨跌幅',
  turnover: '成交额',
  pe_ttm: 'PE(TTM)',
  pb_mrq: 'PB(MRQ)',
  ps_ttm: 'PS(TTM)',
  pcf_ttm: 'PCF(TTM)',
  roe: 'ROE(%)',
  deduct_roe: '扣非ROE(%)',
  gross_margin: '毛利率(%)',
  net_margin: '净利率(%)',
  revenue_yoy: '营收同比(%)',
  net_profit_yoy: '净利同比(%)',
  ret_5d: '5日涨跌(%)',
  ret_20d: '20日涨跌(%)',
  ret_60d: '60日涨跌(%)',
  volatility_20d: '20日波动(%)',
  debt_to_assets: '资产负债率(%)',
  net_profit_cash_content: '净利现金含量(%)',
  cash_content: '净利现金含量(%)',
  operating_income: '营业收入',
  parent_holder_net_profit: '归母净利',
  act_cash_flow_net: '经营现金流',
  rd_ratio_pct: '研发费用率(%)',
  model_score: '综合打分',
  score: '综合打分',
};

function formatColumnLabel(col: string): string {
  return COLUMN_LABEL_MAP[col.toLowerCase()] || col;
}

function isTextColumn(col: string): boolean {
  const lower = col.toLowerCase();
  return (
    lower === 'thscode' ||
    lower === 'ticker' ||
    lower === 'name' ||
    lower === 'industry' ||
    lower === 'exchange' ||
    lower === 'tag' ||
    lower === 'signal' ||
    lower === 'latest_report'
  );
}

function renderBoardCell(col: string, val: unknown): React.ReactNode {
  if (val === null || val === undefined) {
    return <span className="text-[var(--dsw-label-tertiary)]">--</span>;
  }
  const lower = col.toLowerCase();
  if (lower === 'thscode' || lower === 'ticker') {
    return <span className="font-mono text-[var(--dsw-brand-text)] font-medium">{String(val)}</span>;
  }
  if (lower === 'name') {
    return <span className="font-semibold text-[var(--dsw-label-primary)]">{String(val)}</span>;
  }
  const num = typeof val === 'number' ? val : typeof val === 'bigint' ? Number(val) : Number.NaN;
  if (Number.isFinite(num)) {
    if (
      lower.includes('turnover') ||
      lower === 'operating_income' ||
      lower === 'parent_holder_net_profit' ||
      lower === 'act_cash_flow_net' ||
      lower === 'assets_total'
    ) {
      return fmtCnyAmount(num);
    }
    if (
      lower.includes('change_ratio') ||
      lower.startsWith('ret_') ||
      lower.endsWith('_yoy') ||
      lower.includes('bias_pct')
    ) {
      return <span className={priceColorClass(num)}>{fmtSignedPct(num, 2)}</span>;
    }
    if (
      lower === 'roe' ||
      lower === 'deduct_roe' ||
      lower.includes('margin') ||
      lower.includes('cash_content') ||
      lower === 'debt_to_assets' ||
      lower.endsWith('_pct')
    ) {
      return fmtNum(num, 1, '%');
    }
    if (lower.includes('score')) {
      return <span className="font-bold text-[var(--dsw-brand-text)]">{num.toFixed(1)}</span>;
    }
    return Number.isInteger(num) ? num.toLocaleString() : num.toFixed(2);
  }
  return String(val);
}
