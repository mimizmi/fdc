import React, { useMemo, useState } from 'react';
import { Compass, Download, Star } from 'lucide-react';
import type { MathScreenerResponse, MultiModelSetResponse } from '../../shared/types';
import { usePinganInsights } from '../state/pingan-insights';
import { fmtNum, fmtSignedPct, priceColorClass } from '../utils/format';
import { SET_OPERATORS } from './ModelSetPanel';
import { PinganBulkAddButton, PinganInsightRow, PinganInsightToggle } from './PinganInsight';

interface Props {
  result: MathScreenerResponse | null;
  /** Present when the rows come from a multi-model set operation. */
  setResult: MultiModelSetResponse | null;
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  onOpenInExplorer: () => void;
  onAddAllToWatchlist: () => void;
  onExport: () => void;
}

const letterOf = (index: number) => String.fromCharCode(65 + index);

export const ScreenerResultsTable: React.FC<Props> = ({
  result,
  setResult,
  selectedStock,
  onSelectStock,
  onOpenInExplorer,
  onAddAllToWatchlist,
  onExport,
}) => {
  const [expanded, setExpanded] = useState<string | null>(null);
  const rows = result?.rows ?? [];
  const codes = useMemo(() => rows.map((r) => r.thscode), [rows]);
  const { insights } = usePinganInsights(codes);

  if (result?.error) {
    return (
      <div className="p-6 text-xs text-red-500 space-y-1">
        <div className="font-semibold text-sm">{setResult ? '集合运算失败' : '模型表达式校验未通过'}</div>
        <div className="font-mono">{result.error}</div>
      </div>
    );
  }

  const members = setResult?.breakdown ?? [];
  const showHits = setResult !== null && setResult.operator !== 'complement';
  const colCount = 11 + (showHits ? 1 : 0);

  return (
    <>
      {setResult && (
        <div className="px-4 py-2 border-b border-[var(--dsw-border)] flex items-center gap-1.5 flex-wrap text-[11.5px] tabular-nums">
          {members.map((m, i) => (
            <span
              key={m.modelId}
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)]"
            >
              <strong className="text-[var(--dsw-brand-text)]">{letterOf(i)}</strong>
              <span className="max-w-[170px] truncate" title={m.modelName}>
                {m.modelName}
              </span>
              <span className="text-[var(--dsw-label-secondary)]">{m.matchedCount} 只</span>
              {setResult.operator === 'difference' && (
                <span className="text-[var(--dsw-label-tertiary)]">
                  {m.role === 'primary' ? '主模型' : '排除'}
                </span>
              )}
            </span>
          ))}
          <span className="text-[var(--dsw-label-secondary)]">
            → {SET_OPERATORS[setResult.operator].label}{' '}
            <strong className="text-[var(--dsw-brand-text)]">{setResult.totalMatched}</strong> 只
          </span>
        </div>
      )}

      <div className="px-4 py-2.5 border-b border-[var(--dsw-border)] flex items-center justify-between gap-2 flex-wrap bg-[var(--dsw-bg-layer-3)]/40 tabular-nums">
        <div className="flex items-center gap-3 text-xs flex-wrap">
          <span>
            命中{' '}
            <strong className="text-sm text-[var(--dsw-brand-text)]">{result?.totalMatched ?? 0}</strong> 只股票
            {result && result.totalMatched > rows.length ? `（显示前 ${rows.length} 只）` : ''}
          </span>
          <span className="text-[var(--dsw-label-secondary)]">
            中位PE <strong>{fmtNum(result?.summary.medianPe, 1)}</strong>
          </span>
          <span className="text-[var(--dsw-label-secondary)]">
            中位ROE <strong>{fmtNum(result?.summary.medianRoe, 1, '%')}</strong>
          </span>
          <span className="text-[var(--dsw-label-secondary)]">
            20日均收益{' '}
            <strong className={priceColorClass(result?.summary.avgRet20d)}>
              {fmtSignedPct(result?.summary.avgRet20d)}
            </strong>
          </span>
        </div>

        {rows.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <PinganBulkAddButton codes={codes} />
            <button className="dsh-btn !h-7 !text-xs" onClick={onOpenInExplorer}>
              <Compass size={12} />
              <span>推入市场观察</span>
            </button>
            <button className="dsh-btn !h-7 !text-xs" onClick={onAddAllToWatchlist}>
              <Star size={12} />
              <span>全部加自选</span>
            </button>
            <button className="dsh-btn !h-7 !text-xs" onClick={onExport}>
              <Download size={12} />
              <span>导出</span>
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-auto @container">
        <table className="w-full text-xs tabular-nums border-collapse whitespace-nowrap">
          <thead className="sticky top-0 z-10 bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] border-b border-[var(--dsw-border)]">
            <tr>
              <th className="py-2 px-3 text-left font-medium"># / 股票</th>
              {showHits && <th className="py-2 px-2 text-left font-medium">命中模型</th>}
              <th className="py-2 px-2 text-right font-medium">综合打分</th>
              <th className="py-2 px-2 text-right font-medium">平安 AI</th>
              <th className="py-2 px-2 text-right font-medium">收盘/最新</th>
              <th className="py-2 px-2 text-right font-medium">涨跌幅</th>
              <th className="py-2 px-2 text-right font-medium">当日VWAP</th>
              <th className="py-2 px-2 text-right font-medium">换手率</th>
              <th className="py-2 px-2 text-right font-medium">20日动量</th>
              <th className="py-2 px-2 text-right font-medium">PE(TTM)</th>
              <th className="py-2 px-2 text-right font-medium">ROE</th>
              <th className="py-2 px-3 text-right font-medium">净利同比</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, idx) => {
              const attr = setResult?.attributions[r.thscode];
              return (
                <React.Fragment key={r.thscode}>
                  <tr
                    onClick={() => onSelectStock(r.thscode)}
                    className={`border-b border-[var(--dsw-border)] cursor-pointer transition ${
                      selectedStock === r.thscode
                        ? 'bg-[var(--dsw-bg-active)]'
                        : 'hover:bg-[var(--dsw-bg-hover)]'
                    }`}
                  >
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] w-5 text-[var(--dsw-label-tertiary)]">{idx + 1}</span>
                        <div>
                          <div className="font-semibold">{r.name}</div>
                          <div className="text-[11px] text-[var(--dsw-label-tertiary)] font-mono">
                            {r.thscode} · {r.industry || 'A股'}
                          </div>
                        </div>
                      </div>
                    </td>
                    {showHits && (
                      <td className="py-2.5 px-2">
                        <div className="flex items-center gap-1">
                          {members.map((m, i) => {
                            const hit = attr?.matchedModelIds.includes(m.modelId);
                            const score = attr?.perModelScores[m.modelId];
                            return (
                              <span
                                key={m.modelId}
                                title={`${m.modelName}：${hit ? `命中${score != null ? `，${score.toFixed(1)} 分` : ''}` : '未命中'}`}
                                className={`w-5 h-5 rounded inline-flex items-center justify-center text-[10.5px] font-semibold ${
                                  hit
                                    ? 'bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]'
                                    : 'text-[var(--dsw-label-tertiary)] opacity-40'
                                }`}
                              >
                                {letterOf(i)}
                              </span>
                            );
                          })}
                        </div>
                      </td>
                    )}
                    <td className="py-2.5 px-2 text-right">
                      {r.model_score !== null && r.model_score !== undefined ? (
                        <div className="inline-flex flex-col items-end gap-0.5">
                          <span className="font-bold text-[var(--dsw-brand-text)]">{r.model_score.toFixed(1)}</span>
                          <div className="w-14 h-1 rounded-full bg-[var(--dsw-bg-layer-3)] overflow-hidden">
                            <div
                              className="h-full bg-[var(--dsw-brand)]"
                              style={{ width: `${Math.max(8, Math.min(100, r.model_score))}%` }}
                            />
                          </div>
                        </div>
                      ) : (
                        '--'
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right">
                      <PinganInsightToggle
                        thscode={r.thscode}
                        expanded={expanded === r.thscode}
                        onToggle={() => setExpanded((c) => (c === r.thscode ? null : r.thscode))}
                      />
                    </td>
                    <td className="py-2.5 px-2 text-right font-medium">{fmtNum(r.close ?? r.last_price)}</td>
                    <td
                      className={`py-2.5 px-2 text-right font-medium ${priceColorClass(r.price_change_ratio_pct)}`}
                    >
                      {fmtSignedPct(r.price_change_ratio_pct)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-[var(--dsw-label-secondary)]">{fmtNum(r.vwap)}</td>
                    <td className="py-2.5 px-2 text-right">{fmtNum(r.turnover_rate_pct, 2, '%')}</td>
                    <td className={`py-2.5 px-2 text-right ${priceColorClass(r.ret_20d)}`}>
                      {fmtSignedPct(r.ret_20d)}
                    </td>
                    <td className="py-2.5 px-2 text-right">{fmtNum(r.pe_ttm, 1)}</td>
                    <td className="py-2.5 px-2 text-right font-semibold">{fmtNum(r.roe, 1, '%')}</td>
                    <td className={`py-2.5 px-3 text-right ${priceColorClass(r.net_profit_yoy)}`}>
                      {fmtSignedPct(r.net_profit_yoy, 1)}
                    </td>
                  </tr>
                  {expanded === r.thscode && insights.has(r.thscode) && (
                    <PinganInsightRow thscode={r.thscode} colSpan={colCount} />
                  )}
                </React.Fragment>
              );
            })}
            {result && rows.length === 0 && (
              <tr>
                <td colSpan={colCount} className="py-16 text-center text-[var(--dsw-label-tertiary)]">
                  没有符合条件的股票，可放宽条件后重新运行。
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
};
