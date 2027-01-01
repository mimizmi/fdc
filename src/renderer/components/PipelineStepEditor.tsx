import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Copy,
  MinusCircle,
  Plus,
  SlidersHorizontal,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AutomationPipelineStep,
  AutomationStepKind,
  AutomationStepTrace,
  FdcSkillSummary,
  MultiModelScoreStrategy,
  MultiModelSetOperator,
  SavedMathModel,
  WorkspaceFolder,
} from '../../shared/types';
import { SCORE_STRATEGIES, SET_OPERATORS } from './ModelSetPanel';

export const STEP_KINDS: Record<AutomationStepKind, { label: string; hint: string }> = {
  ths_sync: { label: '同步数据', hint: '从同花顺更新行情、日 K 或财务数据' },
  math_model: { label: '单模型筛选', hint: '运行已保存的模型，或直接写公式' },
  multi_model_set: { label: '多模型交并补', hint: '对多个模型的结果做集合运算' },
  duckdb_sql: { label: 'SQL 取数', hint: '用只读 SQL 提取候选股，需包含 thscode 列' },
  pool_filter: { label: '二次过滤', hint: '对上一步的候选股再过滤、排序、截取' },
  ai_skill_research: { label: 'AI 分析', hint: '把候选股交给 AI 技能分析并归档会话' },
  watchlist_update: { label: '更新自选股', hint: '把候选股加入、替换或移出自选' },
  export_archive: { label: '导出归档', hint: '导出 CSV / Markdown 到工作区' },
};

const SYNC_KINDS: Array<[NonNullable<AutomationPipelineStep['syncKind']>, string]> = [
  ['auto_kline_sync', '日 K 与复权（智能增量）'],
  ['snapshots', '实时行情与估值'],
  ['auction_snapshot', '集合竞价'],
  ['special_market_data', '涨跌停 / 龙虎榜 / 热榜'],
  ['ths_indices_sectors', '行业与概念指数'],
  ['financials_batch', '财务三表与指标'],
  ['single_stock_deep_pool', '逐只补齐候选股的财务数据'],
];

let stepSeq = 0;
const newStepId = () => `st-${Date.now().toString(36)}-${++stepSeq}`;

export function createStep(kind: AutomationStepKind, isFirst: boolean): AutomationPipelineStep {
  const base: AutomationPipelineStep = {
    id: newStepId(),
    name: STEP_KINDS[kind].label,
    kind,
    enabled: true,
  };
  const scope = isFirst ? 'full_market' : 'previous_pool';
  switch (kind) {
    case 'ths_sync':
      return { ...base, syncKind: 'auto_kline_sync', onError: 'continue' };
    case 'math_model':
      return { ...base, inputScope: scope, topN: 50 };
    case 'multi_model_set':
      return { ...base, inputScope: scope, setOperator: 'intersect', setModelIds: [], scoreStrategy: 'equal_avg', topN: 30 };
    case 'duckdb_sql':
      return { ...base, customSql: 'SELECT thscode FROM v_stock_factors\nWHERE roe >= 15\nORDER BY roe DESC', topN: 50 };
    case 'pool_filter':
      return { ...base, when: 'if_pool_non_empty', topN: 10 };
    case 'ai_skill_research':
      return { ...base, when: 'if_pool_non_empty', skillCommand: '', prompt: '', topN: 8 };
    case 'watchlist_update':
      return { ...base, when: 'if_pool_non_empty', watchlistOp: 'add', topN: 10 };
    case 'export_archive':
      return { ...base, when: 'if_pool_non_empty', exportFormats: ['csv', 'markdown'], fileNamePrefix: 'pipeline' };
  }
}

/** Returns what is missing from a step, or null when it is complete. */
export function validateStep(s: AutomationPipelineStep): string | null {
  switch (s.kind) {
    case 'math_model':
      return s.mathModelId || s.filterFormula?.trim() || s.scoreFormula?.trim()
        ? null
        : '请选择模型或填写公式';
    case 'multi_model_set': {
      const min = s.setOperator === 'complement' ? 1 : 2;
      return (s.setModelIds?.length ?? 0) >= min ? null : `请至少选择 ${min} 个模型`;
    }
    case 'duckdb_sql':
      return s.customSql?.trim() ? null : '请填写 SQL';
    case 'ai_skill_research':
      return s.skillCommand || s.prompt?.trim() ? null : '请选择技能或填写分析要求';
    case 'export_archive':
      return s.exportFormats?.length ? null : '请至少选择一种导出格式';
    default:
      return null;
  }
}

const Field: React.FC<{ label: string; wide?: boolean; children: React.ReactNode }> = ({
  label,
  wide,
  children,
}) => (
  <label className={`block space-y-1 ${wide ? 'col-span-full' : ''}`}>
    <span className="text-[11.5px] text-[var(--dsw-label-secondary)]">{label}</span>
    {children}
  </label>
);

const areaCls =
  'w-full p-2 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] font-mono text-xs outline-none focus:border-[var(--dsw-brand)]';

export const StepTraceLine: React.FC<{ trace: AutomationStepTrace }> = ({ trace }) => (
  <div className="flex items-start gap-1.5 text-[11.5px] tabular-nums">
    {trace.status === 'success' ? (
      <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-emerald-500" />
    ) : trace.status === 'skipped' ? (
      <MinusCircle size={12} className="mt-0.5 shrink-0 text-[var(--dsw-label-tertiary)]" />
    ) : (
      <XCircle size={12} className="mt-0.5 shrink-0 text-red-500" />
    )}
    <span className={trace.status === 'error' ? 'text-red-500' : 'text-[var(--dsw-label-secondary)]'}>
      {trace.detail}
    </span>
  </div>
);

interface EditorProps {
  steps: AutomationPipelineStep[];
  traces: AutomationStepTrace[];
  models: SavedMathModel[];
  skills: FdcSkillSummary[];
  workspaces: WorkspaceFolder[];
  onChange: (steps: AutomationPipelineStep[]) => void;
}

export const PipelineStepEditor: React.FC<EditorProps> = ({
  steps,
  traces,
  models,
  skills,
  workspaces,
  onChange,
}) => {
  const patch = (id: string, p: Partial<AutomationPipelineStep>) =>
    onChange(steps.map((s) => (s.id === id ? { ...s, ...p } : s)));
  const move = (index: number, delta: number) => {
    const next = [...steps];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    onChange(next);
  };

  return (
    <div className="space-y-2">
      {steps.map((s, i) => (
        <StepCard
          key={s.id}
          step={s}
          index={i}
          count={steps.length}
          trace={traces.find((t) => t.stepId === s.id)}
          models={models}
          skills={skills}
          workspaces={workspaces}
          onPatch={(p) => patch(s.id, p)}
          onMove={(d) => move(i, d)}
          onDuplicate={() => {
            const next = [...steps];
            next.splice(i + 1, 0, { ...s, id: newStepId(), name: `${s.name} 副本` });
            onChange(next);
          }}
          onRemove={() => onChange(steps.filter((x) => x.id !== s.id))}
        />
      ))}

      <div className="rounded-lg border border-dashed border-[var(--dsw-border-strong)] p-2.5 flex items-center gap-1.5 flex-wrap text-xs">
        <span className="text-[var(--dsw-label-secondary)] mr-1">添加步骤</span>
        {(Object.keys(STEP_KINDS) as AutomationStepKind[]).map((k) => (
          <button
            key={k}
            title={STEP_KINDS[k].hint}
            onClick={() => onChange([...steps, createStep(k, !steps.some((s) => s.kind !== 'ths_sync'))])}
            className="dsh-btn !h-7 !px-2 !text-xs"
          >
            <Plus size={11} />
            <span>{STEP_KINDS[k].label}</span>
          </button>
        ))}
      </div>
    </div>
  );
};

const StepCard: React.FC<{
  step: AutomationPipelineStep;
  index: number;
  count: number;
  trace?: AutomationStepTrace;
  models: SavedMathModel[];
  skills: FdcSkillSummary[];
  workspaces: WorkspaceFolder[];
  onPatch: (p: Partial<AutomationPipelineStep>) => void;
  onMove: (delta: number) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}> = ({ step: s, index, count, trace, models, skills, workspaces, onPatch, onMove, onDuplicate, onRemove }) => {
  const [advanced, setAdvanced] = useState(false);
  const problem = s.enabled ? validateStep(s) : null;
  const iconBtn =
    'p-1 rounded text-[var(--dsw-label-tertiary)] hover:bg-[var(--dsw-bg-hover)] hover:text-[var(--dsw-label-primary)] cursor-pointer disabled:opacity-30 disabled:cursor-default';

  const scopeField = (
    <Field label="股票范围">
      <select
        value={s.inputScope ?? 'full_market'}
        onChange={(e) => onPatch({ inputScope: e.target.value as AutomationPipelineStep['inputScope'] })}
        className="dsh-input w-full"
      >
        <option value="full_market">全市场</option>
        <option value="previous_pool">上一步的候选股</option>
        <option value="watchlist">自选股</option>
      </select>
    </Field>
  );
  const topNField = (label = '最多保留') => (
    <Field label={label}>
      <input
        type="number"
        min={1}
        max={2000}
        value={s.topN ?? ''}
        placeholder="不限"
        onChange={(e) => onPatch({ topN: e.target.value ? Math.max(1, Number(e.target.value)) : undefined })}
        className="dsh-input w-full tabular-nums"
      />
    </Field>
  );
  const formulaFields = (
    <>
      <Field label="过滤公式" wide>
        <textarea
          rows={1}
          value={s.filterFormula ?? ''}
          onChange={(e) => onPatch({ filterFormula: e.target.value })}
          placeholder="例如：roe >= 15 and debt_to_assets < 60"
          className={areaCls}
        />
      </Field>
      <Field label="打分公式（可选，留空则沿用已有分数）" wide>
        <textarea
          rows={1}
          value={s.scoreFormula ?? ''}
          onChange={(e) => onPatch({ scoreFormula: e.target.value })}
          placeholder="例如：60 * rank_pct(roe) + 40 * rank_pct(cmf_20d)"
          className={areaCls}
        />
      </Field>
    </>
  );
  const workspaceField = (
    <Field label="归档到工作区">
      <select
        value={s.targetWorkspaceId ?? ''}
        onChange={(e) => onPatch({ targetWorkspaceId: e.target.value || undefined })}
        className="dsh-input w-full"
      >
        <option value="">默认工作区</option>
        {workspaces.map((w) => (
          <option key={w.id} value={w.id}>
            {w.name}
          </option>
        ))}
      </select>
    </Field>
  );

  return (
    <div
      className={`rounded-lg border bg-[var(--dsw-bg-base)] ${
        trace?.status === 'error' ? 'border-red-500/50' : 'border-[var(--dsw-border)]'
      } ${s.enabled ? '' : 'opacity-60'}`}
    >
      <div className="flex items-center gap-2 px-2.5 py-2 border-b border-[var(--dsw-border)]">
        <span className="w-5 h-5 rounded-full bg-[var(--dsw-bg-layer-3)] text-[11px] font-semibold inline-flex items-center justify-center shrink-0 tabular-nums">
          {index + 1}
        </span>
        <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] shrink-0">
          {STEP_KINDS[s.kind].label}
        </span>
        <input
          value={s.name}
          onChange={(e) => onPatch({ name: e.target.value })}
          aria-label={`步骤 ${index + 1} 名称`}
          className="flex-1 min-w-0 bg-transparent outline-none text-xs font-medium"
        />
        <label className="flex items-center gap-1 text-[11px] cursor-pointer shrink-0">
          <input
            type="checkbox"
            checked={s.enabled}
            onChange={(e) => onPatch({ enabled: e.target.checked })}
            className="accent-[var(--dsw-brand)]"
          />
          启用
        </label>
        <button
          className={`${iconBtn} ${advanced ? '!text-[var(--dsw-brand-text)]' : ''}`}
          title="执行条件与出错处理"
          aria-label="执行条件与出错处理"
          aria-expanded={advanced}
          onClick={() => setAdvanced((v) => !v)}
        >
          <SlidersHorizontal size={13} />
        </button>
        <button className={iconBtn} title="上移" aria-label="上移" disabled={index === 0} onClick={() => onMove(-1)}>
          <ArrowUp size={13} />
        </button>
        <button
          className={iconBtn}
          title="下移"
          aria-label="下移"
          disabled={index === count - 1}
          onClick={() => onMove(1)}
        >
          <ArrowDown size={13} />
        </button>
        <button className={iconBtn} title="复制步骤" aria-label="复制步骤" onClick={onDuplicate}>
          <Copy size={13} />
        </button>
        <button className={`${iconBtn} hover:!text-red-500`} title="删除步骤" aria-label="删除步骤" onClick={onRemove}>
          <Trash2 size={13} />
        </button>
      </div>

      <div className="p-2.5 grid grid-cols-3 gap-2.5">
        {s.kind === 'ths_sync' && (
          <>
            <Field label="同步内容">
              <select
                value={s.syncKind ?? 'auto_kline_sync'}
                onChange={(e) => onPatch({ syncKind: e.target.value as AutomationPipelineStep['syncKind'] })}
                className="dsh-input w-full"
              >
                {SYNC_KINDS.map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            {s.syncKind === 'financials_batch' && (
              <Field label="股票范围">
                <select
                  value={s.syncScope ?? 'watchlist'}
                  onChange={(e) => onPatch({ syncScope: e.target.value as AutomationPipelineStep['syncScope'] })}
                  className="dsh-input w-full"
                >
                  <option value="watchlist">自选股</option>
                  <option value="top200">成交额前 200</option>
                  <option value="all">全市场</option>
                </select>
              </Field>
            )}
            {s.syncKind === 'single_stock_deep_pool' && topNField('处理前 N 只（最多 20）')}
          </>
        )}

        {s.kind === 'math_model' && (
          <>
            <Field label="模型">
              <select
                value={s.mathModelId ?? ''}
                onChange={(e) => onPatch({ mathModelId: e.target.value || undefined })}
                className="dsh-input w-full"
              >
                <option value="">不使用，仅用下方公式</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
                {s.mathModelId && !models.some((m) => m.id === s.mathModelId) && (
                  <option value={s.mathModelId}>模型已删除</option>
                )}
              </select>
            </Field>
            {scopeField}
            {topNField()}
            {formulaFields}
          </>
        )}

        {s.kind === 'multi_model_set' && (
          <>
            <Field label="运算方式">
              <select
                value={s.setOperator ?? 'intersect'}
                onChange={(e) => onPatch({ setOperator: e.target.value as MultiModelSetOperator })}
                className="dsh-input w-full"
              >
                {Object.entries(SET_OPERATORS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v.label} ({v.symbol})
                  </option>
                ))}
              </select>
            </Field>
            {scopeField}
            {topNField()}
            <div className="col-span-full space-y-1">
              <span className="text-[11.5px] text-[var(--dsw-label-secondary)]">
                参与的模型。{SET_OPERATORS[s.setOperator ?? 'intersect'].hint}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {models.map((m) => {
                  const on = s.setModelIds?.includes(m.id) ?? false;
                  return (
                    <button
                      key={m.id}
                      aria-pressed={on}
                      title={m.description}
                      onClick={() => {
                        const ids = s.setModelIds ?? [];
                        onPatch({ setModelIds: on ? ids.filter((x) => x !== m.id) : [...ids, m.id] });
                      }}
                      className={`px-2 py-1 rounded-md border text-[11.5px] cursor-pointer ${
                        on
                          ? 'border-[var(--dsw-brand)] bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] font-medium'
                          : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)]'
                      }`}
                    >
                      {m.name}
                    </button>
                  );
                })}
              </div>
            </div>
            {(s.setOperator === 'difference' || s.scoreStrategy === 'primary_model') && (
              <Field label="主模型 A">
                <select
                  value={s.primaryModelId ?? s.setModelIds?.[0] ?? ''}
                  onChange={(e) => onPatch({ primaryModelId: e.target.value })}
                  className="dsh-input w-full"
                >
                  {(s.setModelIds ?? []).map((id) => (
                    <option key={id} value={id}>
                      {models.find((m) => m.id === id)?.name ?? '模型已删除'}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {s.setOperator === 'at_least_k' && (
              <Field label="至少命中几个模型">
                <input
                  type="number"
                  min={1}
                  value={s.minHitCount ?? 2}
                  onChange={(e) => onPatch({ minHitCount: Math.max(1, Number(e.target.value)) })}
                  className="dsh-input w-full tabular-nums"
                />
              </Field>
            )}
            {s.setOperator !== 'complement' && (
              <Field label="综合分">
                <select
                  value={s.scoreStrategy ?? 'equal_avg'}
                  onChange={(e) => onPatch({ scoreStrategy: e.target.value as MultiModelScoreStrategy })}
                  className="dsh-input w-full"
                >
                  {Object.entries(SCORE_STRATEGIES)
                    // Pipeline steps carry no per-model weights, so weighting would equal the average.
                    .filter(([k]) => k !== 'weighted_sum' || s.scoreStrategy === 'weighted_sum')
                    .map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                </select>
              </Field>
            )}
          </>
        )}

        {s.kind === 'duckdb_sql' && (
          <>
            {scopeField}
            {topNField()}
            <Field label="SQL（只读，结果需包含 thscode 列）" wide>
              <textarea
                rows={4}
                value={s.customSql ?? ''}
                onChange={(e) => onPatch({ customSql: e.target.value })}
                className={areaCls}
              />
            </Field>
          </>
        )}

        {s.kind === 'pool_filter' && (
          <>
            {topNField()}
            {formulaFields}
          </>
        )}

        {s.kind === 'ai_skill_research' && (
          <>
            <Field label="AI 技能">
              <select
                value={s.skillCommand ?? ''}
                onChange={(e) => onPatch({ skillCommand: e.target.value })}
                className="dsh-input w-full"
              >
                <option value="">不指定，仅按下方要求分析</option>
                {skills.map((k) => (
                  <option key={k.name} value={k.slashCommand}>
                    {k.title}
                  </option>
                ))}
              </select>
            </Field>
            {workspaceField}
            {topNField('交给 AI 的前 N 只（最多 15）')}
            <Field label="分析要求" wide>
              <textarea
                rows={2}
                value={s.prompt ?? ''}
                onChange={(e) => onPatch({ prompt: e.target.value })}
                placeholder="例如：对比现金流质量与估值，选出 5 只并说明风险"
                className={`${areaCls} !font-sans`}
              />
            </Field>
          </>
        )}

        {s.kind === 'watchlist_update' && (
          <>
            <Field label="操作">
              <select
                value={s.watchlistOp ?? 'add'}
                onChange={(e) => onPatch({ watchlistOp: e.target.value as AutomationPipelineStep['watchlistOp'] })}
                className="dsh-input w-full"
              >
                <option value="add">加入自选股</option>
                <option value="replace">替换全部自选股</option>
                <option value="remove">从自选股移出</option>
              </select>
            </Field>
            {topNField('处理前 N 只')}
          </>
        )}

        {s.kind === 'export_archive' && (
          <>
            {workspaceField}
            <Field label="文件名前缀（英文、数字）">
              <input
                value={s.fileNamePrefix ?? ''}
                onChange={(e) => onPatch({ fileNamePrefix: e.target.value })}
                className="dsh-input w-full"
              />
            </Field>
            <div className="space-y-1">
              <span className="text-[11.5px] text-[var(--dsw-label-secondary)]">格式</span>
              <div className="flex items-center gap-3 h-8 text-xs">
                {(
                  [
                    ['csv', 'CSV'],
                    ['markdown', 'Markdown'],
                    ['workspace_session', '会话'],
                  ] as const
                ).map(([f, label]) => (
                  <label key={f} className="flex items-center gap-1 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={s.exportFormats?.includes(f) ?? false}
                      onChange={(e) => {
                        const cur = s.exportFormats ?? [];
                        onPatch({ exportFormats: e.target.checked ? [...cur, f] : cur.filter((x) => x !== f) });
                      }}
                      className="accent-[var(--dsw-brand)]"
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          </>
        )}

        {advanced && (
          <div className="col-span-full grid grid-cols-3 gap-2.5 pt-2 border-t border-dashed border-[var(--dsw-border)]">
            <Field label="执行条件">
              <select
                value={s.when ?? 'always'}
                onChange={(e) => onPatch({ when: e.target.value as AutomationPipelineStep['when'] })}
                className="dsh-input w-full"
              >
                <option value="always">总是执行</option>
                <option value="if_pool_non_empty">有候选股时执行</option>
                <option value="if_pool_empty">候选股为空时执行（备用方案）</option>
              </select>
            </Field>
            <Field label="出错时">
              <select
                value={s.onError ?? (s.kind === 'ths_sync' ? 'continue' : 'abort')}
                onChange={(e) => onPatch({ onError: e.target.value as AutomationPipelineStep['onError'] })}
                className="dsh-input w-full"
              >
                <option value="abort">停止整个任务</option>
                <option value="continue">跳过并继续</option>
              </select>
            </Field>
          </div>
        )}

        {(problem || trace) && (
          <div className="col-span-full">
            {problem ? (
              <span className="text-[11.5px] text-amber-500">{problem}</span>
            ) : (
              trace && <StepTraceLine trace={trace} />
            )}
          </div>
        )}
      </div>
    </div>
  );
};
