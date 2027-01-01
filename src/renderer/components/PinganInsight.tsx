import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Loader2, Plus, RefreshCw, Star, Trash2 } from 'lucide-react';
import type { PinganAiInsight, PinganAiSection } from '../../shared/types';
import {
  fetchPinganInsights,
  PINGAN_MAX_BATCH,
  removePinganInsight,
  usePinganInsights,
} from '../state/pingan-insights';
import { fmtDateTime } from '../utils/format';

const SECTIONS: Array<{ key: 'news' | 'capital' | 'skill'; title: string }> = [
  { key: 'news', title: '消息面' },
  { key: 'capital', title: '资金面' },
  { key: 'skill', title: '技术面' },
];

const InsightSection: React.FC<{ title: string; section: PinganAiSection }> = ({ title, section }) => {
  if (section.tags.length === 0 && section.points.length === 0) return null;
  return (
    <div className="rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] p-2.5 space-y-1.5">
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="text-xs font-semibold mr-1">{title}</span>
        {section.tags.map((t) => (
          <span
            key={t}
            className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]"
          >
            {t}
          </span>
        ))}
      </div>
      <ul className="space-y-1 text-[11.5px] leading-relaxed text-[var(--dsw-label-secondary)] list-disc pl-4">
        {section.points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </div>
  );
};

const InsightBody: React.FC<{ insight: PinganAiInsight }> = ({ insight }) => {
  if (insight.status === 'restricted') {
    return (
      <p className="text-xs text-[var(--dsw-label-secondary)]">
        该股属于平安证券关联标的，按合规要求不提供 AI 分析。
      </p>
    );
  }
  if (insight.status === 'empty') {
    return (
      <p className="text-xs text-[var(--dsw-label-secondary)]">平安证券暂未生成该股的 AI 分析。</p>
    );
  }
  return (
    <div className="space-y-2">
      {insight.summary && <p className="text-xs leading-relaxed">{insight.summary}</p>}
      <div className="grid grid-cols-1 @min-[900px]:grid-cols-3 gap-2">
        {SECTIONS.map((s) => (
          <InsightSection key={s.key} title={s.title} section={insight[s.key]} />
        ))}
      </div>
    </div>
  );
};

/** Full card: an add button until requested, then the saved analysis with refresh / remove. */
export const PinganInsightCard: React.FC<{ thscode: string }> = ({ thscode }) => {
  const { insights, loading, errors } = usePinganInsights([thscode]);
  const insight = insights.get(thscode);
  const busy = loading.has(thscode);
  const error = errors.get(thscode);

  return (
    <div className="dsh-card p-3 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 text-xs font-medium">
          <span>平安证券 AI 分析</span>
          {insight?.star != null && (
            <span className="inline-flex items-center gap-0.5" title={`关注度 ${insight.star}/5`}>
              {[1, 2, 3, 4, 5].map((n) => (
                <Star
                  key={n}
                  size={11}
                  className={
                    n <= insight.star!
                      ? 'fill-amber-400 text-amber-400'
                      : 'text-[var(--dsw-label-tertiary)] opacity-50'
                  }
                />
              ))}
            </span>
          )}
        </div>
        {insight ? (
          <div className="flex items-center gap-1.5">
            <button
              className="dsh-btn !h-6 !px-2 !text-[11px]"
              disabled={busy}
              onClick={() => void fetchPinganInsights([thscode])}
            >
              <RefreshCw size={11} className={busy ? 'animate-spin' : ''} />
              <span>更新</span>
            </button>
            <button
              className="dsh-btn !h-6 !px-2 !text-[11px]"
              disabled={busy}
              onClick={() => void removePinganInsight(thscode)}
              title="从本地移除这份分析"
            >
              <Trash2 size={11} />
            </button>
          </div>
        ) : (
          <button
            className="dsh-btn dsh-btn-soft !h-7 !text-xs"
            disabled={busy}
            onClick={() => void fetchPinganInsights([thscode])}
          >
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
            <span>{busy ? '获取中...' : '添加 AI 分析'}</span>
          </button>
        )}
      </div>

      {error && <p className="text-xs text-red-500">获取失败：{error}</p>}
      {insight && (
        <>
          <InsightBody insight={insight} />
          <p className="text-[11px] text-[var(--dsw-label-tertiary)] tabular-nums">
            来源：平安证券
            {insight.sourceUpdatedMs ? ` · 内容生成于 ${fmtDateTime(insight.sourceUpdatedMs)}` : ''}
            {` · 获取于 ${fmtDateTime(insight.fetchedAtMs)}`} · AI 生成内容，不构成投资建议
          </p>
        </>
      )}
    </div>
  );
};

/**
 * Expanded table row. The scroll container must be an `@container`: the card then matches its visible
 * width and stays put while a wide table scrolls sideways.
 */
export const PinganInsightRow: React.FC<{ thscode: string; colSpan: number }> = ({
  thscode,
  colSpan,
}) => (
  <tr className="border-b border-[var(--dsw-border)]">
    <td colSpan={colSpan} className="p-0">
      <div className="sticky left-0 w-[100cqw] p-2.5 whitespace-normal">
        <PinganInsightCard thscode={thscode} />
      </div>
    </td>
  </tr>
);

/** Compact per-stock control for table cells and lists. */
export const PinganInsightToggle: React.FC<{
  thscode: string;
  expanded: boolean;
  onToggle: () => void;
}> = ({ thscode, expanded, onToggle }) => {
  const { insights, loading, errors } = usePinganInsights([]);
  const insight = insights.get(thscode);
  const error = errors.get(thscode);
  const cls =
    'inline-flex items-center gap-1 h-6 px-1.5 rounded text-[11px] border cursor-pointer whitespace-nowrap transition';

  if (loading.has(thscode)) {
    return <Loader2 size={13} className="inline animate-spin text-[var(--dsw-brand)]" aria-label="获取中" />;
  }
  if (!insight) {
    return (
      <button
        className={`${cls} ${
          error
            ? 'border-red-500/50 text-red-500'
            : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)] hover:border-[var(--dsw-brand)] hover:text-[var(--dsw-brand-text)]'
        }`}
        title={error ? `获取失败：${error}` : '添加平安证券 AI 分析'}
        onClick={(e) => {
          e.stopPropagation();
          void fetchPinganInsights([thscode]);
        }}
      >
        <Plus size={11} />
        <span>{error ? '重试' : '添加'}</span>
      </button>
    );
  }
  return (
    <button
      className={`${cls} border-transparent bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]`}
      title={insight.summary ?? undefined}
      aria-expanded={expanded}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      {insight.status === 'ok' ? (
        <>
          <Star size={10} className="fill-amber-400 text-amber-400" />
          <span>{insight.star ?? '--'}</span>
        </>
      ) : (
        <span>{insight.status === 'restricted' ? '不提供' : '暂无'}</span>
      )}
      {expanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
    </button>
  );
};

/** Toggle plus its own expandable card, for list layouts that have no table row to expand. */
export const PinganInsightInline: React.FC<{ thscode: string }> = ({ thscode }) => {
  const [expanded, setExpanded] = useState(false);
  const { insights } = usePinganInsights([thscode]);
  return (
    <div className="mt-2 space-y-2" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-1.5 text-[11px] text-[var(--dsw-label-tertiary)]">
        <span>平安 AI</span>
        <PinganInsightToggle
          thscode={thscode}
          expanded={expanded}
          onToggle={() => setExpanded((v) => !v)}
        />
      </div>
      {expanded && insights.has(thscode) && <PinganInsightCard thscode={thscode} />}
    </div>
  );
};

/** Adds analysis for the first not-yet-added stocks in the list, one capped batch per click. */
export const PinganBulkAddButton: React.FC<{ codes: string[] }> = ({ codes }) => {
  const { insights, loading } = usePinganInsights(codes);
  const missing = codes.filter((c) => !insights.has(c));
  const batch = missing.slice(0, PINGAN_MAX_BATCH);
  const busy = codes.some((c) => loading.has(c));
  if (codes.length === 0) return null;
  return (
    <button
      className="dsh-btn !h-7 !text-xs"
      disabled={busy || batch.length === 0}
      onClick={() => void fetchPinganInsights(batch)}
      title={`从列表顶部开始，为尚未添加的股票获取平安证券 AI 分析，每次最多 ${PINGAN_MAX_BATCH} 只`}
    >
      {busy ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
      <span>
        {batch.length === 0 && !busy
          ? '平安 AI 已全部添加'
          : missing.length > batch.length
            ? `添加平安 AI (前 ${batch.length} 只)`
            : `添加平安 AI (${batch.length})`}
      </span>
    </button>
  );
};
