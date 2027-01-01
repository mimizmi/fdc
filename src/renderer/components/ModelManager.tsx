import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Copy,
  FolderCog,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Save,
  SaveAll,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  AutomationTaskRecord,
  MathScreenerRequest,
  SavedMathModel,
  SavedModelCombination,
} from '../../shared/types';
import { ConfirmDialog, Dialog } from './Dialog';

type Category = SavedMathModel['category'];

const CATEGORY_LABELS: Record<Category, string> = {
  value: '价值',
  growth: '成长',
  momentum: '动量',
  quality: '质量',
  custom: '自定义',
};

export const BLANK_MODEL_REQUEST: MathScreenerRequest = {
  mode: 'hybrid',
  logic: 'AND',
  conditions: [],
  filterFormula: '',
  scoreFormula: '',
  sortBy: 'turnover',
  sortOrder: 'DESC',
  limit: 100,
};

/** Identity of what a model computes, ignoring condition ids and the SQL draft kept in formula mode. */
export function modelRequestKey(r: MathScreenerRequest): string {
  if (r.mode === 'sql') return JSON.stringify(['sql', r.customSql ?? '', r.limit]);
  return JSON.stringify([
    r.logic,
    r.conditions.map(({ id: _id, ...rest }) => rest),
    r.filterFormula,
    r.scoreFormula,
    r.sortBy,
    r.sortOrder,
    r.limit,
  ]);
}

interface Props {
  models: SavedMathModel[];
  combinations: SavedModelCombination[];
  activeModelId: string | null;
  currentRequest: MathScreenerRequest;
  onModelsChanged: (models: SavedMathModel[]) => void;
  onSelect: (model: SavedMathModel) => void;
  onActivate: (modelId: string) => void;
  onToast: (msg: string) => void;
}

function matches(m: SavedMathModel, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || `${m.name} ${m.description}`.toLowerCase().includes(q);
}

const ModelForm: React.FC<{
  value: { name: string; description: string; category: Category };
  onChange: (v: { name: string; description: string; category: Category }) => void;
  onSubmit?: () => void;
}> = ({ value, onChange, onSubmit }) => (
  <div className="space-y-3 text-xs">
    <label className="block space-y-1">
      <span className="text-[var(--dsw-label-secondary)]">名称</span>
      <input
        autoFocus
        value={value.name}
        maxLength={40}
        onChange={(e) => onChange({ ...value, name: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) onSubmit?.();
        }}
        placeholder="例如：高股息低 PB 红利策略"
        className="dsh-input w-full"
      />
    </label>
    <label className="block space-y-1">
      <span className="text-[var(--dsw-label-secondary)]">分类</span>
      <select
        value={value.category}
        onChange={(e) => onChange({ ...value, category: e.target.value as Category })}
        className="dsh-input w-full"
      >
        {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
          <option key={k} value={k}>
            {v}
          </option>
        ))}
      </select>
    </label>
    <label className="block space-y-1">
      <span className="text-[var(--dsw-label-secondary)]">说明（可选）</span>
      <textarea
        rows={2}
        value={value.description}
        onChange={(e) => onChange({ ...value, description: e.target.value })}
        className="w-full p-2.5 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] outline-none focus:border-[var(--dsw-brand)]"
      />
    </label>
  </div>
);

export const ModelManager: React.FC<Props> = ({
  models,
  combinations,
  activeModelId,
  currentRequest,
  onModelsChanged,
  onSelect,
  onActivate,
  onToast,
}) => {
  const [listOpen, setListOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState<'new' | 'saveAs' | null>(null);
  const [managing, setManaging] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameText, setRenameText] = useState('');
  const [pendingSwitch, setPendingSwitch] = useState<SavedMathModel | null>(null);
  const [draft, setDraft] = useState({ name: '', description: '', category: 'custom' as Category });
  const listRef = useRef<HTMLDivElement | null>(null);

  const active = models.find((m) => m.id === activeModelId);
  const dirty = active ? modelRequestKey(active.request) !== modelRequestKey(currentRequest) : false;

  useEffect(() => {
    if (!listOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!listRef.current?.contains(e.target as Node)) setListOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [listOpen]);

  const requestSelect = (m: SavedMathModel) => {
    setListOpen(false);
    if (m.id === activeModelId && !dirty) return;
    // Built-in models are templates; only a user's own unsaved edits are worth a prompt.
    if (dirty && active && !active.builtIn) setPendingSwitch(m);
    else onSelect(m);
  };

  const openCreate = (kind: 'new' | 'saveAs') => {
    setDraft({
      name: kind === 'saveAs' && active ? `${active.name} 副本` : '',
      description: kind === 'saveAs' ? (active?.description ?? '') : '',
      category: kind === 'saveAs' ? (active?.category ?? 'custom') : 'custom',
    });
    setCreating(kind);
  };

  const submitCreate = async () => {
    if (!draft.name.trim() || !creating) return;
    const { saved, models: next } = await window.fdc.saveMathModel({
      ...draft,
      request: creating === 'new' ? BLANK_MODEL_REQUEST : currentRequest,
    });
    onModelsChanged(next);
    if (creating === 'new') onSelect(saved);
    else onActivate(saved.id);
    setCreating(null);
    onToast(`已${creating === 'new' ? '新建' : '保存'}模型「${saved.name}」`);
  };

  const overwrite = async () => {
    if (!active || active.builtIn) return;
    const { models: next } = await window.fdc.saveMathModel({
      id: active.id,
      name: active.name,
      request: currentRequest,
    });
    onModelsChanged(next);
    onToast(`已更新模型「${active.name}」`);
  };

  const submitRename = async () => {
    setRenaming(false);
    const name = renameText.trim();
    if (!active || active.builtIn || !name || name === active.name) return;
    const { models: next } = await window.fdc.updateMathModelMeta(active.id, { name });
    onModelsChanged(next);
    onToast(`已重命名为「${name}」`);
  };

  const visible = models.filter((m) => matches(m, query));

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <div className="relative flex-1 min-w-[190px]" ref={listRef}>
        {renaming && active ? (
          <input
            autoFocus
            value={renameText}
            maxLength={40}
            onChange={(e) => setRenameText(e.target.value)}
            onBlur={() => void submitRename()}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submitRename();
              if (e.key === 'Escape') setRenaming(false);
            }}
            aria-label="模型名称"
            className="dsh-input w-full !h-8"
          />
        ) : (
          <button
            onClick={() => setListOpen((v) => !v)}
            aria-expanded={listOpen}
            title={active?.description}
            className="dsh-input w-full !h-8 flex items-center gap-2 cursor-pointer text-left"
          >
            <span className="truncate font-semibold text-xs">{active?.name ?? '未保存的公式'}</span>
            {active?.builtIn && (
              <span className="text-[10px] px-1 rounded bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] shrink-0">
                内置
              </span>
            )}
            {dirty && <span className="text-[10.5px] text-amber-500 shrink-0">已修改</span>}
            <ChevronDown size={13} className="ml-auto shrink-0 text-[var(--dsw-label-tertiary)]" />
          </button>
        )}

        {listOpen && (
          <div className="absolute z-30 top-full mt-1 left-0 right-0 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-1.5">
            <div className="relative mb-1">
              <Search
                size={12}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dsw-label-tertiary)]"
              />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索模型"
                className="dsh-input w-full !h-7 !pl-7 !text-xs"
              />
            </div>
            <div className="max-h-72 overflow-y-auto">
              {visible.map((m) => (
                <button
                  key={m.id}
                  onClick={() => requestSelect(m)}
                  title={m.description}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs cursor-pointer flex items-center gap-2 ${
                    m.id === activeModelId
                      ? 'bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] font-semibold'
                      : 'hover:bg-[var(--dsw-bg-hover)]'
                  }`}
                >
                  {m.pinned && <Pin size={11} className="shrink-0 text-amber-500" />}
                  <span className="truncate flex-1">{m.name}</span>
                  <span className="text-[10.5px] text-[var(--dsw-label-tertiary)] shrink-0">
                    {m.builtIn ? '内置' : CATEGORY_LABELS[m.category]}
                  </span>
                </button>
              ))}
              {visible.length === 0 && (
                <div className="py-4 text-center text-xs text-[var(--dsw-label-tertiary)]">没有匹配的模型</div>
              )}
            </div>
          </div>
        )}
      </div>

      {active && !active.builtIn && (
        <>
          <button
            className="dsh-btn !h-8 !px-2"
            title="重命名"
            aria-label="重命名"
            onClick={() => {
              setRenameText(active.name);
              setRenaming(true);
            }}
          >
            <Pencil size={13} />
          </button>
          <button className="dsh-btn !h-8 !px-2.5 !text-xs" disabled={!dirty} onClick={() => void overwrite()}>
            <Save size={13} />
            <span>保存</span>
          </button>
        </>
      )}
      <button className="dsh-btn !h-8 !px-2.5 !text-xs" onClick={() => openCreate('saveAs')}>
        <SaveAll size={13} />
        <span>另存为</span>
      </button>
      <button className="dsh-btn !h-8 !px-2.5 !text-xs" onClick={() => openCreate('new')}>
        <Plus size={13} />
        <span>新建</span>
      </button>
      <button className="dsh-btn !h-8 !px-2.5 !text-xs" onClick={() => setManaging(true)}>
        <FolderCog size={13} />
        <span>管理</span>
      </button>

      {creating && (
        <Dialog
          title={creating === 'new' ? '新建空白模型' : '将当前条件另存为模型'}
          onClose={() => setCreating(null)}
          footer={
            <>
              <button className="dsh-btn" onClick={() => setCreating(null)}>
                取消
              </button>
              <button
                className="dsh-btn dsh-btn-primary"
                disabled={!draft.name.trim()}
                onClick={() => void submitCreate()}
              >
                {creating === 'new' ? '新建' : '保存'}
              </button>
            </>
          }
        >
          <ModelForm value={draft} onChange={setDraft} onSubmit={() => void submitCreate()} />
        </Dialog>
      )}

      {pendingSwitch && active && (
        <ConfirmDialog
          title="放弃未保存的修改？"
          message={`模型「${active.name}」有未保存的修改，切换到「${pendingSwitch.name}」后会丢失。`}
          confirmLabel="放弃并切换"
          danger
          onConfirm={() => onSelect(pendingSwitch)}
          onClose={() => setPendingSwitch(null)}
        />
      )}

      {managing && (
        <ModelLibraryDialog
          models={models}
          combinations={combinations}
          activeModelId={activeModelId}
          onModelsChanged={onModelsChanged}
          onLoad={(m) => {
            setManaging(false);
            requestSelect(m);
          }}
          onToast={onToast}
          onClose={() => setManaging(false)}
        />
      )}
    </div>
  );
};

const ModelLibraryDialog: React.FC<{
  models: SavedMathModel[];
  combinations: SavedModelCombination[];
  activeModelId: string | null;
  onModelsChanged: (models: SavedMathModel[]) => void;
  onLoad: (m: SavedMathModel) => void;
  onToast: (msg: string) => void;
  onClose: () => void;
}> = ({ models, combinations, activeModelId, onModelsChanged, onLoad, onToast, onClose }) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category | 'all' | 'mine'>('all');
  const [selectedId, setSelectedId] = useState(activeModelId ?? models[0]?.id ?? '');
  const [deleting, setDeleting] = useState<SavedMathModel | null>(null);
  const [tasks, setTasks] = useState<AutomationTaskRecord[]>([]);

  useEffect(() => {
    void window.fdc.listAutomationTasks().then(setTasks);
  }, []);

  const selected = models.find((m) => m.id === selectedId) ?? models[0];
  const [form, setForm] = useState({ name: '', description: '', category: 'custom' as Category });
  useEffect(() => {
    if (selected) {
      setForm({ name: selected.name, description: selected.description, category: selected.category });
    }
  }, [selected?.id, selected?.updatedAt]);

  const visible = useMemo(
    () =>
      models.filter(
        (m) =>
          matches(m, query) &&
          (category === 'all' || (category === 'mine' ? !m.builtIn : m.category === category)),
      ),
    [models, query, category],
  );

  const formDirty =
    selected &&
    (form.name.trim() !== selected.name ||
      form.description.trim() !== selected.description ||
      form.category !== selected.category);

  const saveMeta = async () => {
    if (!selected || selected.builtIn || !form.name.trim()) return;
    const { models: next } = await window.fdc.updateMathModelMeta(selected.id, form);
    onModelsChanged(next);
    onToast('模型信息已更新');
  };

  const duplicate = async (m: SavedMathModel) => {
    const { duplicated, models: next } = await window.fdc.duplicateMathModel(m.id);
    onModelsChanged(next);
    setSelectedId(duplicated.id);
  };

  const togglePin = async (m: SavedMathModel) => {
    const { models: next } = await window.fdc.updateMathModelMeta(m.id, { pinned: !m.pinned });
    onModelsChanged(next);
  };

  const remove = async (m: SavedMathModel) => {
    const { models: next } = await window.fdc.deleteMathModel(m.id);
    onModelsChanged(next);
    onToast(`已删除模型「${m.name}」`);
  };

  const usages = (id: string): string[] => [
    ...combinations
      .filter((c) => c.request.models.some((x) => x.modelId === id))
      .map((c) => `组合「${c.name}」`),
    ...tasks
      .filter((t) => t.steps?.some((s) => s.mathModelId === id || s.setModelIds?.includes(id)))
      .map((t) => `自动化任务「${t.name}」`),
  ];

  const r = selected?.request;

  return (
    <>
      <Dialog title="模型管理" onClose={onClose} widthClass="w-[860px]">
        <div className="grid grid-cols-5 gap-4 h-[460px] text-xs">
          <div className="col-span-2 flex flex-col min-h-0 gap-2">
            <div className="flex gap-1.5">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索名称或说明"
                className="dsh-input flex-1 min-w-0 !h-8"
              />
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as typeof category)}
                aria-label="筛选分类"
                className="dsh-input !h-8 !px-1.5"
              >
                <option value="all">全部</option>
                <option value="mine">我的模型</option>
                {Object.entries(CATEGORY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex-1 overflow-y-auto rounded-lg border border-[var(--dsw-border)] p-1">
              {visible.map((m) => (
                <button
                  key={m.id}
                  onClick={() => setSelectedId(m.id)}
                  className={`w-full text-left px-2.5 py-2 rounded-md cursor-pointer flex items-center gap-2 ${
                    m.id === selected?.id ? 'bg-[var(--dsw-bg-active)]' : 'hover:bg-[var(--dsw-bg-hover)]'
                  }`}
                >
                  {m.pinned && <Pin size={11} className="shrink-0 text-amber-500" />}
                  <span className="truncate flex-1 font-medium">{m.name}</span>
                  <span className="text-[10.5px] text-[var(--dsw-label-tertiary)] shrink-0">
                    {m.builtIn ? '内置' : CATEGORY_LABELS[m.category]}
                  </span>
                </button>
              ))}
              {visible.length === 0 && (
                <div className="py-10 text-center text-[var(--dsw-label-tertiary)]">没有匹配的模型</div>
              )}
            </div>
          </div>

          {selected && r && (
            <div className="col-span-3 flex flex-col min-h-0 gap-3">
              <div className="flex-1 overflow-y-auto space-y-3 pr-1">
                {selected.builtIn ? (
                  <div className="space-y-1">
                    <div className="text-sm font-semibold">{selected.name}</div>
                    <p className="text-[var(--dsw-label-secondary)] leading-relaxed">{selected.description}</p>
                    <p className="text-[var(--dsw-label-tertiary)]">
                      内置模型不可修改，可复制一份后编辑。
                    </p>
                  </div>
                ) : (
                  <ModelForm key={selected.id} value={form} onChange={setForm} onSubmit={() => void saveMeta()} />
                )}
                <div className="space-y-1.5">
                  <div className="text-[var(--dsw-label-secondary)]">计算逻辑</div>
                  <pre className="p-2.5 rounded-lg bg-[var(--dsw-bg-base)] border border-[var(--dsw-border)] font-mono text-[11px] whitespace-pre-wrap break-all">
                    {r.mode === 'sql'
                      ? r.customSql
                      : [
                          r.conditions.length > 0 &&
                            `条件 (${r.logic}): ${r.conditions
                              .filter((c) => c.enabled)
                              .map(
                                (c) =>
                                  `${c.field} ${c.operator} ${c.valueType === 'field' ? c.compareField : c.operator === 'is_not_null' ? '' : c.value}${c.operator === 'between' ? ` ~ ${c.value2}` : ''}`,
                              )
                              .join('; ')}`,
                          r.filterFormula && `过滤: ${r.filterFormula}`,
                          r.scoreFormula && `打分: ${r.scoreFormula}`,
                        ]
                          .filter(Boolean)
                          .join('\n') || '空白模型，尚未设置条件'}
                  </pre>
                </div>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                <button className="dsh-btn dsh-btn-primary !h-8 !text-xs" onClick={() => onLoad(selected)}>
                  载入并运行
                </button>
                <button className="dsh-btn !h-8 !text-xs" onClick={() => void duplicate(selected)}>
                  <Copy size={12} />
                  <span>复制</span>
                </button>
                {!selected.builtIn && (
                  <>
                    <button className="dsh-btn !h-8 !text-xs" onClick={() => void togglePin(selected)}>
                      {selected.pinned ? <PinOff size={12} /> : <Pin size={12} />}
                      <span>{selected.pinned ? '取消置顶' : '置顶'}</span>
                    </button>
                    <button className="dsh-btn !h-8 !text-xs !text-red-500" onClick={() => setDeleting(selected)}>
                      <Trash2 size={12} />
                      <span>删除</span>
                    </button>
                    <button
                      className="dsh-btn !h-8 !text-xs ml-auto"
                      disabled={!formDirty || !form.name.trim()}
                      onClick={() => void saveMeta()}
                    >
                      <Save size={12} />
                      <span>保存信息</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </Dialog>
      {deleting && (
        <ConfirmDialog
          title={`删除模型「${deleting.name}」？`}
          message={
            usages(deleting.id).length > 0
              ? `以下内容正在使用它，删除后将无法运行：${usages(deleting.id).join('、')}。此操作不可撤销。`
              : '此操作不可撤销。'
          }
          confirmLabel="删除"
          danger
          onConfirm={() => void remove(deleting)}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
};
