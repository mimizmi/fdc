import React, { useMemo, useState } from 'react';
import { Save, Trash2 } from 'lucide-react';
import type {
  MultiModelScoreStrategy,
  MultiModelSetOperator,
  MultiModelSetRequest,
  SavedMathModel,
  SavedModelCombination,
} from '../../shared/types';
import { ConfirmDialog, Dialog } from './Dialog';

export const SET_OPERATORS: Record<
  MultiModelSetOperator,
  { symbol: string; label: string; hint: string }
> = {
  intersect: { symbol: 'A ∩ B', label: '交集', hint: '同时被所有选中模型命中的股票' },
  union: { symbol: 'A ∪ B', label: '并集', hint: '被任意一个选中模型命中的股票' },
  difference: { symbol: 'A − B', label: '差集', hint: '主模型命中，且未被其他选中模型命中的股票' },
  complement: { symbol: 'U − A', label: '补集', hint: '全市场中未被任何选中模型命中的股票' },
  symmetric_diff: { symbol: 'A ⊕ B', label: '仅命中一个', hint: '恰好只被一个选中模型命中的股票' },
  at_least_k: { symbol: '≥ K', label: '至少命中 K 个', hint: '被至少 K 个选中模型命中的股票' },
};

export const SCORE_STRATEGIES: Record<MultiModelScoreStrategy, string> = {
  equal_avg: '命中模型平均分',
  weighted_sum: '按权重加权',
  primary_model: '只用主模型分数',
  hit_count_first: '命中数优先',
};

export const DEFAULT_SET_REQUEST: MultiModelSetRequest = {
  operator: 'intersect',
  primaryModelId: '',
  models: [],
  minHitCount: 2,
  scoreStrategy: 'equal_avg',
  sortBy: 'model_score',
  sortOrder: 'DESC',
  limit: 200,
};

/** Returns why the request cannot run yet, or null when it is ready. */
export function validateSetRequest(req: MultiModelSetRequest): string | null {
  const min = req.operator === 'complement' ? 1 : 2;
  return req.models.length < min ? `请至少选择 ${min} 个模型` : null;
}

interface Props {
  models: SavedMathModel[];
  combinations: SavedModelCombination[];
  activeComboId: string | null;
  request: MultiModelSetRequest;
  onChange: (req: MultiModelSetRequest) => void;
  onRun: (req: MultiModelSetRequest) => void;
  onCombinationsChanged: (combos: SavedModelCombination[]) => void;
  onActiveComboChange: (id: string | null) => void;
  onToast: (msg: string) => void;
}

export const ModelSetPanel: React.FC<Props> = ({
  models,
  combinations,
  activeComboId,
  request,
  onChange,
  onRun,
  onCombinationsChanged,
  onActiveComboChange,
  onToast,
}) => {
  const [query, setQuery] = useState('');
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [deleting, setDeleting] = useState(false);

  // BUILTIN combos use fixed ids; only user-created ones may be overwritten or deleted.
  const activeCombo = combinations.find((c) => c.id === activeComboId);
  const isCustomCombo = Boolean(activeCombo && /^combo-[0-9a-f]{8}$/.test(activeCombo.id));

  const selectedIds = useMemo(() => request.models.map((m) => m.modelId), [request.models]);
  const primaryId = selectedIds.includes(request.primaryModelId)
    ? request.primaryModelId
    : (selectedIds[0] ?? '');
  const needsPrimary = request.operator === 'difference' || request.scoreStrategy === 'primary_model';
  const usesScore = request.operator !== 'complement';
  const usesWeights = usesScore && request.scoreStrategy === 'weighted_sum';
  const invalid = validateSetRequest(request);

  const visible = models.filter((m) =>
    `${m.name} ${m.description}`.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const toggleModel = (id: string) => {
    const next = selectedIds.includes(id)
      ? request.models.filter((m) => m.modelId !== id)
      : [...request.models, { modelId: id, weight: 1 }];
    onChange({ ...request, models: next, primaryModelId: primaryId === id ? '' : primaryId });
  };

  const loadCombo = (id: string) => {
    const combo = combinations.find((c) => c.id === id);
    onActiveComboChange(combo?.id ?? null);
    if (!combo) return;
    const known = combo.request.models.filter((m) => models.some((x) => x.id === m.modelId));
    if (known.length < combo.request.models.length) onToast('该组合中有模型已被删除，已自动移除');
    const next = { ...combo.request, models: known };
    onChange(next);
    if (!validateSetRequest(next)) onRun(next);
  };

  const save = async (id?: string) => {
    const finalName = id ? activeCombo!.name : name.trim();
    if (!finalName) return;
    const { saved, combinations: next } = await window.fdc.saveMathCombination({
      id,
      name: finalName,
      description: activeCombo && id ? activeCombo.description : '',
      request: { ...request, primaryModelId: primaryId },
    });
    onCombinationsChanged(next);
    onActiveComboChange(saved.id);
    setNaming(false);
    onToast(`已保存组合「${saved.name}」`);
  };

  const remove = async () => {
    if (!activeCombo) return;
    const { combinations: next } = await window.fdc.deleteMathCombination(activeCombo.id);
    onCombinationsChanged(next);
    onActiveComboChange(null);
    onToast(`已删除组合「${activeCombo.name}」`);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 text-xs">
      <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            value={activeComboId ?? ''}
            onChange={(e) => loadCombo(e.target.value)}
            aria-label="已保存的组合"
            className="dsh-input !h-8 flex-1 min-w-[180px]"
          >
            <option value="">选择已保存的组合...</option>
            {combinations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          {isCustomCombo && (
            <>
              <button className="dsh-btn !h-8 !px-2.5 !text-xs" onClick={() => void save(activeCombo!.id)}>
                <Save size={12} />
                <span>保存</span>
              </button>
              <button
                className="dsh-btn !h-8 !px-2"
                title="删除组合"
                aria-label="删除组合"
                onClick={() => setDeleting(true)}
              >
                <Trash2 size={12} />
              </button>
            </>
          )}
          <button
            className="dsh-btn !h-8 !px-2.5 !text-xs"
            disabled={Boolean(invalid)}
            onClick={() => {
              setName(activeCombo ? `${activeCombo.name} 副本` : '');
              setNaming(true);
            }}
          >
            另存为组合
          </button>
        </div>

        <div className="space-y-1.5">
          <div className="font-semibold">1. 运算方式</div>
          <div className="grid grid-cols-3 gap-1.5">
            {(Object.keys(SET_OPERATORS) as MultiModelSetOperator[]).map((op) => {
              const active = request.operator === op;
              return (
                <button
                  key={op}
                  aria-pressed={active}
                  onClick={() => onChange({ ...request, operator: op })}
                  className={`px-2 py-1.5 rounded-lg border text-left cursor-pointer transition ${
                    active
                      ? 'border-[var(--dsw-brand)] bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]'
                      : 'border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] hover:bg-[var(--dsw-bg-hover)]'
                  }`}
                >
                  <div className="font-semibold">{SET_OPERATORS[op].label}</div>
                  <div className="font-mono text-[11px] opacity-75">{SET_OPERATORS[op].symbol}</div>
                </button>
              );
            })}
          </div>
          <p className="text-[11.5px] text-[var(--dsw-label-secondary)]">
            {SET_OPERATORS[request.operator].hint}
          </p>
          {request.operator === 'at_least_k' && (
            <label className="flex items-center gap-2">
              <span>至少命中</span>
              <input
                type="number"
                min={1}
                max={Math.max(1, selectedIds.length)}
                value={request.minHitCount ?? 2}
                onChange={(e) => onChange({ ...request, minHitCount: Number(e.target.value) })}
                className="dsh-input !h-7 w-16 tabular-nums"
              />
              <span>个模型（已选 {selectedIds.length} 个）</span>
            </label>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold">2. 参与的模型（已选 {selectedIds.length}）</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索模型"
              className="dsh-input !h-7 !text-xs w-36"
            />
          </div>
          <div className="rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] divide-y divide-[var(--dsw-border)]">
            {visible.map((m) => {
              const member = request.models.find((x) => x.modelId === m.id);
              return (
                <div key={m.id} className="flex items-center gap-2 px-2.5 py-1.5">
                  <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer" title={m.description}>
                    <input
                      type="checkbox"
                      checked={Boolean(member)}
                      onChange={() => toggleModel(m.id)}
                      className="accent-[var(--dsw-brand)]"
                    />
                    <span className={`truncate ${member ? 'font-medium' : ''}`}>{m.name}</span>
                  </label>
                  {member && usesWeights && (
                    <label className="flex items-center gap-1 text-[11px] text-[var(--dsw-label-secondary)]">
                      权重
                      <input
                        type="number"
                        min={0.1}
                        step={0.1}
                        value={member.weight ?? 1}
                        onChange={(e) =>
                          onChange({
                            ...request,
                            models: request.models.map((x) =>
                              x.modelId === m.id ? { ...x, weight: Number(e.target.value) } : x,
                            ),
                          })
                        }
                        className="dsh-input !h-6 !px-1.5 w-14 tabular-nums"
                      />
                    </label>
                  )}
                  {member && needsPrimary && (
                    <label className="flex items-center gap-1 text-[11px] cursor-pointer whitespace-nowrap">
                      <input
                        type="radio"
                        name="set-primary"
                        checked={primaryId === m.id}
                        onChange={() => onChange({ ...request, primaryModelId: m.id })}
                        className="accent-[var(--dsw-brand)]"
                      />
                      主模型 A
                    </label>
                  )}
                </div>
              );
            })}
            {visible.length === 0 && (
              <div className="py-4 text-center text-[var(--dsw-label-tertiary)]">没有匹配的模型</div>
            )}
          </div>
        </div>

        {invalid && <p className="text-[11.5px] text-amber-500">{invalid}</p>}

        <div className="space-y-1.5">
          <div className="font-semibold">3. 排序与范围</div>
          <div className="flex items-center gap-3 flex-wrap">
            {usesScore && (
              <label className="flex items-center gap-1.5">
                <span className="text-[var(--dsw-label-secondary)]">综合分</span>
                <select
                  value={request.scoreStrategy}
                  onChange={(e) =>
                    onChange({ ...request, scoreStrategy: e.target.value as MultiModelScoreStrategy })
                  }
                  className="dsh-input !h-7 !px-1.5 !text-xs"
                >
                  {Object.entries(SCORE_STRATEGIES).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex items-center gap-1.5">
              <span className="text-[var(--dsw-label-secondary)]">最多显示</span>
              <select
                value={request.limit ?? 200}
                onChange={(e) => onChange({ ...request, limit: Number(e.target.value) })}
                className="dsh-input !h-7 !px-1.5 !text-xs"
              >
                {[50, 100, 200, 500, 2000].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(request.onlyWatchlist)}
                onChange={(e) => onChange({ ...request, onlyWatchlist: e.target.checked })}
                className="accent-[var(--dsw-brand)]"
              />
              <span>仅在自选股中运算</span>
            </label>
          </div>
        </div>
      </div>

      {naming && (
        <Dialog
          title="保存模型组合"
          onClose={() => setNaming(false)}
          footer={
            <>
              <button className="dsh-btn" onClick={() => setNaming(false)}>
                取消
              </button>
              <button className="dsh-btn dsh-btn-primary" disabled={!name.trim()} onClick={() => void save()}>
                保存
              </button>
            </>
          }
        >
          <label className="block space-y-1">
            <span className="text-[var(--dsw-label-secondary)]">组合名称</span>
            <input
              autoFocus
              value={name}
              maxLength={40}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void save();
              }}
              placeholder="例如：白马 ∩ 资金共振"
              className="dsh-input w-full"
            />
          </label>
        </Dialog>
      )}
      {deleting && activeCombo && (
        <ConfirmDialog
          title={`删除组合「${activeCombo.name}」？`}
          message="只删除这个组合，其中的模型会保留。"
          confirmLabel="删除"
          danger
          onConfirm={() => void remove()}
          onClose={() => setDeleting(false)}
        />
      )}
    </div>
  );
};
