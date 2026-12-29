import React, { useEffect, useRef, useState } from 'react';
import {
  Calculator,
  Sparkles,
  Play,
  Plus,
  Trash2,
  Save,
  Download,
  Code2,
  BrainCircuit,
  ChevronDown,
  ChevronRight,
  Send,
  Square,
  Star,
  Wrench,
  Wand2,
  Settings,
} from 'lucide-react';
import { BUILTIN_MATH_MODELS, FACTOR_CATALOG, FACTOR_GROUPS } from '../../shared/factors';
import type {
  AiChatMessage,
  AiScreeningDeliverable,
  AiToolCallTrace,
  ComparisonOperator,
  DeepSeekSettings,
  FdcSkillSummary,
  MathScreenerRequest,
  MathScreenerResponse,
  SavedMathModel,
  VisualCondition,
} from '../../shared/types';
import {
  buildScreenerCsv,
  fmtCnyAmount,
  fmtNum,
  fmtSignedPct,
  priceColorClass,
} from '../utils/format';

interface Props {
  initialMode?: 'math' | 'ai';
  pendingAiPrompt: { prompt: string; stockCode: string | null } | null;
  onClearPendingAiPrompt: () => void;
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  onNavigateSettings: () => void;
  onNavigateSkills: () => void;
  onRefreshGlobalStats: () => Promise<void>;
}

const DEFAULT_SQL_EXAMPLE = `SELECT
  thscode, name, industry, last_price, price_change_ratio_pct,
  ROUND(pe_ttm, 1) AS pe_ttm,
  ROUND(roe, 1) AS roe,
  ROUND(gross_margin, 1) AS gross_margin,
  ROUND(net_profit_yoy, 1) AS net_profit_yoy,
  ROUND(net_profit_cash_content, 1) AS cash_content
FROM v_stock_factors
WHERE pe_ttm > 0 AND pe_ttm < 30 AND roe >= 15
ORDER BY roe DESC
LIMIT 50`;

export const DualScreenerView: React.FC<Props> = ({
  initialMode = 'math',
  pendingAiPrompt,
  onClearPendingAiPrompt,
  selectedStock,
  onSelectStock,
  onNavigateSettings,
  onNavigateSkills,
  onRefreshGlobalStats,
}) => {
  const [screenerMode, setScreenerMode] = useState<'math' | 'ai'>(initialMode);

  // ==================== Mode 1: Non-AI Math Screener State ====================
  const [models, setModels] = useState<SavedMathModel[]>(BUILTIN_MATH_MODELS);
  const [activeModelId, setActiveModelId] = useState<string>(BUILTIN_MATH_MODELS[0].id);
  const [req, setReq] = useState<MathScreenerRequest>({
    ...BUILTIN_MATH_MODELS[0].request,
    customSql: DEFAULT_SQL_EXAMPLE,
  });
  const [mathRes, setMathRes] = useState<MathScreenerResponse | null>(null);
  const [runningMath, setRunningMath] = useState(false);
  const [showCompiledSql, setShowCompiledSql] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [showSaveBox, setShowSaveBox] = useState(false);

  // ==================== Mode 2: DSH AI Plugins & Skills State ====================
  const [skills, setSkills] = useState<FdcSkillSummary[]>([]);
  const [aiSettings, setAiSettings] = useState<DeepSeekSettings | null>(null);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [showSlashPopup, setShowSlashPopup] = useState(false);
  const [aiStreaming, setAiStreaming] = useState(false);
  const [liveReasoning, setLiveReasoning] = useState('');
  const [liveContent, setLiveContent] = useState('');
  const [liveTraces, setLiveTraces] = useState<AiToolCallTrace[]>([]);
  const [liveDeliverable, setLiveDeliverable] = useState<AiScreeningDeliverable | null>(null);
  const [liveSkill, setLiveSkill] = useState<string | undefined>(undefined);
  const [expandedReasonings, setExpandedReasonings] = useState<Record<string, boolean>>({});
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const runMath = async (overrideReq?: MathScreenerRequest) => {
    setRunningMath(true);
    try {
      const target = overrideReq ?? req;
      const out = await window.fdc.executeMathScreener(target);
      setMathRes(out);
    } finally {
      setRunningMath(false);
    }
  };

  useEffect(() => {
    window.fdc.listMathModels().then(setModels);
    window.fdc.listSkills().then((r) => setSkills(r.skills.filter((s) => s.enabled)));
    window.fdc.getAiSettings().then(setAiSettings);
    runMath(BUILTIN_MATH_MODELS[0].request);
  }, []);

  // Listen to AI streaming events
  useEffect(() => {
    const unsub = window.fdc.onAiStream((evt) => {
      if (evt.type === 'start') {
        setAiStreaming(true);
        setLiveReasoning('');
        setLiveContent('');
        setLiveTraces([]);
        setLiveDeliverable(null);
        setLiveSkill(evt.activeSkill);
      } else if (evt.type === 'reasoning-delta') {
        setLiveReasoning((prev) => prev + evt.delta);
      } else if (evt.type === 'content-delta') {
        setLiveContent((prev) => prev + evt.delta);
      } else if (evt.type === 'tool-trace') {
        setLiveTraces((prev) => {
          const idx = prev.findIndex((t) => t.id === evt.trace.id);
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = evt.trace;
            return copy;
          }
          return [...prev, evt.trace];
        });
      } else if (evt.type === 'deliverable') {
        setLiveDeliverable(evt.deliverable);
      } else if (evt.type === 'done') {
        setAiStreaming(false);
        setMessages((prev) => [...prev, evt.message]);
        setLiveReasoning('');
        setLiveContent('');
        setLiveTraces([]);
        setLiveDeliverable(null);
      } else if (evt.type === 'error') {
        setAiStreaming(false);
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveReasoning, liveContent, liveTraces, liveDeliverable]);

  // Handle jump-in prompt from StockDetailDrawer or Skills Hub
  useEffect(() => {
    if (pendingAiPrompt) {
      setScreenerMode('ai');
      const { prompt, stockCode } = pendingAiPrompt;
      onClearPendingAiPrompt();
      sendAiPrompt(prompt, stockCode);
    }
  }, [pendingAiPrompt]);

  const handleSelectModel = (model: SavedMathModel) => {
    setActiveModelId(model.id);
    const nextReq: MathScreenerRequest = {
      ...model.request,
      customSql: model.request.customSql || req.customSql || DEFAULT_SQL_EXAMPLE,
    };
    setReq(nextReq);
    runMath(nextReq);
  };

  const handleAddCondition = () => {
    const newCond: VisualCondition = {
      id: `cond-${Date.now()}`,
      enabled: true,
      field: 'roe',
      operator: '>=',
      valueType: 'number',
      value: 15,
    };
    setReq((prev) => ({ ...prev, conditions: [...prev.conditions, newCond] }));
  };

  const updateCondition = (id: string, patch: Partial<VisualCondition>) => {
    setReq((prev) => ({
      ...prev,
      conditions: prev.conditions.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    }));
  };

  const removeCondition = (id: string) => {
    setReq((prev) => ({
      ...prev,
      conditions: prev.conditions.filter((c) => c.id !== id),
    }));
  };

  const handleSaveModel = async () => {
    if (!saveName.trim()) return;
    const { saved, models: nextModels } = await window.fdc.saveMathModel({
      name: saveName.trim(),
      description: `自定义公式模型 · ${req.conditions.length} 项可视化条件`,
      request: req,
    });
    setModels(nextModels);
    setActiveModelId(saved.id);
    setSaveName('');
    setShowSaveBox(false);
    setStatusBanner(`已保存自定义数学模型「${saved.name}」`);
    setTimeout(() => setStatusBanner(null), 3000);
  };

  const handleDeleteCustomModel = async (id: string) => {
    const { models: nextModels } = await window.fdc.deleteMathModel(id);
    setModels(nextModels);
    if (activeModelId === id) {
      handleSelectModel(BUILTIN_MATH_MODELS[0]);
    }
  };

  const sendAiPrompt = async (rawPrompt?: string, explicitStock?: string | null) => {
    const text = (rawPrompt ?? inputText).trim();
    if (!text || aiStreaming) return;
    setInputText('');
    setShowSlashPopup(false);

    const userMsg: AiChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: Date.now(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);

    try {
      await window.fdc.runAiChatTurn(
        messages.map((m) => ({ role: m.role, content: m.content })),
        text,
        explicitStock !== undefined ? explicitStock : selectedStock,
      );
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: '',
          error: err instanceof Error ? err.message : String(err),
          createdAt: Date.now(),
        },
      ]);
    }
  };

  const handleToggleThinking = async () => {
    if (!aiSettings) return;
    const updated = await window.fdc.updateAiSettings({
      thinkingEnabled: !aiSettings.thinkingEnabled,
    });
    setAiSettings(updated);
  };

  const handleImportAiFormulaToMath = (formulaText: string) => {
    const parts = formulaText.split('|').map((p) => p.trim());
    const nextReq: MathScreenerRequest = {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [],
      filterFormula: parts[0] || formulaText,
      scoreFormula: parts[1] || req.scoreFormula,
      sortBy: parts[1] ? 'model_score' : 'roe',
      sortOrder: 'DESC',
      limit: 100,
      customSql: req.customSql,
    };
    setReq(nextReq);
    setScreenerMode('math');
    runMath(nextReq);
    setStatusBanner('已将 AI 生成的量化公式导入无 AI 数学模型工作台并完成实测！');
    setTimeout(() => setStatusBanner(null), 3500);
  };

  const handleBatchWatchlist = async (codes: string[]) => {
    if (codes.length === 0) return;
    await window.fdc.batchWatchlist(codes);
    await onRefreshGlobalStats();
    setStatusBanner(`已将 ${codes.length} 只精选股票批量加入自选股池`);
    setTimeout(() => setStatusBanner(null), 3000);
  };

  return (
    <div className="h-full flex flex-col overflow-hidden p-5 gap-4">
      {/* Top Dual-Mode Switcher Header */}
      <div className="flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex items-center p-1 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)]">
            <button
              onClick={() => setScreenerMode('math')}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                screenerMode === 'math'
                  ? 'bg-[var(--dsw-brand)] text-white shadow-xs'
                  : 'text-[var(--dsw-label-secondary)] hover:text-[var(--dsw-label-primary)]'
              }`}
            >
              <Calculator size={14} />
              <span>模式一：无 AI 数学模型筛选</span>
            </button>
            <button
              onClick={() => setScreenerMode('ai')}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                screenerMode === 'ai'
                  ? 'bg-[var(--dsw-brand)] text-white shadow-xs'
                  : 'text-[var(--dsw-label-secondary)] hover:text-[var(--dsw-label-primary)]'
              }`}
            >
              <Sparkles size={14} />
              <span>模式二：DSH 插件 & Skills AI 选股</span>
            </button>
          </div>
          {statusBanner && (
            <span className="text-xs px-3 py-1 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
              {statusBanner}
            </span>
          )}
        </div>

        {screenerMode === 'math' ? (
          <div className="flex items-center gap-2">
            <button className="dsh-btn" onClick={() => setShowSaveBox((v) => !v)}>
              <Save size={13} />
              <span>保存当前模型</span>
            </button>
            <button
              className="dsh-btn dsh-btn-primary"
              disabled={runningMath}
              onClick={() => runMath()}
            >
              <Play size={13} />
              <span>{runningMath ? '计算中...' : '立即运行筛选'}</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button className="dsh-btn" onClick={onNavigateSkills}>
              <Wand2 size={13} />
              <span>管理插件与 Skills ({skills.length})</span>
            </button>
            <button className="dsh-btn" onClick={onNavigateSettings}>
              <Settings size={13} />
              <span>
                {aiSettings?.hasApiKey
                  ? `DeepSeek (${aiSettings.model})`
                  : '配置 DeepSeek API Key'}
              </span>
            </button>
          </div>
        )}
      </div>

      {/* ==================== MODE 1: NON-AI MATHEMATICAL MODEL WORKBENCH ==================== */}
      {screenerMode === 'math' && (
        <div className="flex-1 grid grid-cols-12 gap-4 min-h-0 overflow-hidden">
          {/* Left Column: Preset Models + Visual Condition Tree + Formula DSL */}
          <div className="col-span-5 dsh-card flex flex-col overflow-hidden min-h-0">
            {/* Preset Selector Strip */}
            <div className="p-3 border-b border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-3)]/40 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">量化模型预设库</span>
                <div className="flex items-center gap-1 text-xs">
                  <button
                    onClick={() => setReq((p) => ({ ...p, mode: 'hybrid' }))}
                    className={`px-2 py-0.5 rounded cursor-pointer ${
                      req.mode === 'hybrid'
                        ? 'bg-[var(--dsw-brand)] text-white'
                        : 'text-[var(--dsw-label-secondary)]'
                    }`}
                  >
                    可视化 + 公式 DSL
                  </button>
                  <button
                    onClick={() => setReq((p) => ({ ...p, mode: 'sql' }))}
                    className={`px-2 py-0.5 rounded cursor-pointer flex items-center gap-1 ${
                      req.mode === 'sql'
                        ? 'bg-[var(--dsw-brand)] text-white'
                        : 'text-[var(--dsw-label-secondary)]'
                    }`}
                  >
                    <Code2 size={12} />
                    <span>DuckDB SQL</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {models.map((m) => (
                  <div key={m.id} className="inline-flex items-center">
                    <button
                      onClick={() => handleSelectModel(m)}
                      title={m.description}
                      className={`px-2.5 py-1 rounded-md text-xs cursor-pointer border transition ${
                        activeModelId === m.id
                          ? 'bg-[var(--dsw-brand-soft)] border-[var(--dsw-brand)] text-[var(--dsw-brand-text)] font-semibold'
                          : 'bg-[var(--dsw-bg-base)] border-[var(--dsw-border)] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)]'
                      }`}
                    >
                      {m.name}
                    </button>
                    {!m.builtIn && (
                      <button
                        onClick={() => handleDeleteCustomModel(m.id)}
                        className="ml-0.5 p-1 text-[var(--dsw-label-tertiary)] hover:text-red-500 cursor-pointer"
                        title="删除自定义模型"
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              {showSaveBox && (
                <div className="flex items-center gap-2 pt-1">
                  <input
                    value={saveName}
                    onChange={(e) => setSaveName(e.target.value)}
                    placeholder="输入自定义模型名称，如：高股息低PB红利策略"
                    className="dsh-input flex-1"
                  />
                  <button className="dsh-btn dsh-btn-primary" onClick={handleSaveModel}>
                    确认保存
                  </button>
                </div>
              )}
            </div>

            {/* Editor Scroll Body */}
            <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
              {req.mode === 'hybrid' ? (
                <>
                  {/* 1. Visual Factor Condition Tree */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold">1. 可视化因子条件组</span>
                        <select
                          value={req.logic}
                          onChange={(e) =>
                            setReq((p) => ({ ...p, logic: e.target.value as 'AND' | 'OR' }))
                          }
                          className="text-[11px] px-1.5 py-0.5 rounded border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)]"
                        >
                          <option value="AND">同时满足 (AND)</option>
                          <option value="OR">满足任一 (OR)</option>
                        </select>
                      </div>
                      <button className="dsh-btn !h-7 !px-2 !text-xs" onClick={handleAddCondition}>
                        <Plus size={12} />
                        <span>添加条件</span>
                      </button>
                    </div>

                    <div className="space-y-2">
                      {req.conditions.map((cond) => (
                        <div
                          key={cond.id}
                          className="p-2 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] flex items-center gap-1.5 flex-wrap"
                        >
                          <input
                            type="checkbox"
                            checked={cond.enabled}
                            onChange={(e) =>
                              updateCondition(cond.id, { enabled: e.target.checked })
                            }
                            className="accent-[var(--dsw-brand)]"
                          />
                          <select
                            value={cond.field}
                            onChange={(e) => updateCondition(cond.id, { field: e.target.value })}
                            className="dsh-input !h-7 !px-2 !text-xs flex-1 min-w-[130px]"
                          >
                            {Object.entries(FACTOR_GROUPS).map(([grpKey, grpLabel]) => (
                              <optgroup key={grpKey} label={grpLabel}>
                                {FACTOR_CATALOG.filter((f) => f.group === grpKey).map((f) => (
                                  <option key={f.field} value={f.field}>
                                    {f.label} ({f.unit || f.field})
                                  </option>
                                ))}
                              </optgroup>
                            ))}
                          </select>

                          <select
                            value={cond.operator}
                            onChange={(e) =>
                              updateCondition(cond.id, {
                                operator: e.target.value as ComparisonOperator,
                              })
                            }
                            className="dsh-input !h-7 !px-1.5 !text-xs w-20"
                          >
                            <option value=">=">&ge;</option>
                            <option value=">">&gt;</option>
                            <option value="<=">&le;</option>
                            <option value="<">&lt;</option>
                            <option value="between">区间</option>
                            <option value="==">等于</option>
                            <option value="!=">不等于</option>
                            <option value="is_not_null">非空</option>
                          </select>

                          {cond.operator !== 'is_not_null' && (
                            <>
                              {cond.operator !== 'between' && (
                                <select
                                  value={cond.valueType}
                                  onChange={(e) =>
                                    updateCondition(cond.id, {
                                      valueType: e.target.value as 'number' | 'field',
                                      compareField:
                                        e.target.value === 'field'
                                          ? cond.compareField || 'ma20'
                                          : undefined,
                                    })
                                  }
                                  className="dsh-input !h-7 !px-1.5 !text-[11px] w-16"
                                >
                                  <option value="number">数值</option>
                                  <option value="field">指标</option>
                                </select>
                              )}

                              {cond.valueType === 'field' && cond.operator !== 'between' ? (
                                <select
                                  value={cond.compareField || 'ma20'}
                                  onChange={(e) =>
                                    updateCondition(cond.id, { compareField: e.target.value })
                                  }
                                  className="dsh-input !h-7 !px-2 !text-xs w-28"
                                >
                                  {FACTOR_CATALOG.map((f) => (
                                    <option key={f.field} value={f.field}>
                                      {f.label}
                                    </option>
                                  ))}
                                </select>
                              ) : (
                                <input
                                  type="number"
                                  step="any"
                                  value={cond.value}
                                  onChange={(e) =>
                                    updateCondition(cond.id, { value: Number(e.target.value) })
                                  }
                                  className="dsh-input !h-7 !px-2 !text-xs w-20 tabular-nums"
                                />
                              )}

                              {cond.operator === 'between' && (
                                <>
                                  <span className="text-xs text-[var(--dsw-label-tertiary)]">~</span>
                                  <input
                                    type="number"
                                    step="any"
                                    value={cond.value2 ?? cond.value + 20}
                                    onChange={(e) =>
                                      updateCondition(cond.id, { value2: Number(e.target.value) })
                                    }
                                    className="dsh-input !h-7 !px-2 !text-xs w-20 tabular-nums"
                                  />
                                </>
                              )}
                            </>
                          )}

                          <button
                            onClick={() => removeCondition(cond.id)}
                            className="p-1 text-[var(--dsw-label-tertiary)] hover:text-red-500 cursor-pointer"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}

                      {req.conditions.length === 0 && (
                        <div className="text-xs text-[var(--dsw-label-tertiary)] py-3 text-center border border-dashed border-[var(--dsw-border)] rounded-lg">
                          当前无可视化卡片条件（可仅用下方数学公式表达式筛选，或点击「添加条件」）
                        </div>
                      )}
                    </div>
                  </div>

                  {/* 2. Mathematical Filter Formula DSL */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-semibold">
                        2. 附加数学过滤表达式 (Filter Formula DSL)
                      </span>
                      <span className="text-[11px] text-[var(--dsw-label-tertiary)]">
                        支持算术与逻辑组合
                      </span>
                    </div>
                    <textarea
                      rows={2}
                      value={req.filterFormula}
                      onChange={(e) => setReq((p) => ({ ...p, filterFormula: e.target.value }))}
                      placeholder="例如: (pe_ttm / max(net_profit_yoy, 1)) <= 1.8 and last_price > ma20"
                      className="w-full p-2.5 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] font-mono text-xs outline-none focus:border-[var(--dsw-brand)]"
                    />
                  </div>

                  {/* 3. Cross-Sectional Composite Scoring Formula DSL */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-semibold">
                        3. 多因子横截面打分模型 (Composite Score DSL)
                      </span>
                      <span className="text-[11px] text-[var(--dsw-brand-text)]">
                        支持 rank_pct(x) / zscore(x)
                      </span>
                    </div>
                    <textarea
                      rows={3}
                      value={req.scoreFormula}
                      onChange={(e) => setReq((p) => ({ ...p, scoreFormula: e.target.value }))}
                      placeholder="例如: 40 * rank_pct(roe) + 30 * (1 - rank_pct(pe_ttm)) + 30 * rank_pct(ret_20d)"
                      className="w-full p-2.5 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] font-mono text-xs outline-none focus:border-[var(--dsw-brand)]"
                    />
                    {/* Quick Insert Function/Factor Chips */}
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {[
                        'rank_pct(roe)',
                        '1 - rank_pct(pe_ttm)',
                        'zscore(net_profit_yoy)',
                        'rank_pct(ret_20d)',
                        'rank_pct(net_profit_cash_content)',
                        'last_price > ma20',
                      ].map((snippet) => (
                        <button
                          key={snippet}
                          onClick={() =>
                            setReq((p) => ({
                              ...p,
                              scoreFormula: p.scoreFormula
                                ? `${p.scoreFormula} + 20 * (${snippet})`
                                : `100 * (${snippet})`,
                            }))
                          }
                          className="text-[10.5px] font-mono px-1.5 py-0.5 rounded bg-[var(--dsw-bg-layer-3)] hover:bg-[var(--dsw-brand-soft)] text-[var(--dsw-label-secondary)] cursor-pointer"
                        >
                          + {snippet}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Compiled SQL Transparency Preview */}
                  {mathRes?.compiledSql && (
                    <div className="border-t border-[var(--dsw-border)] pt-2">
                      <button
                        onClick={() => setShowCompiledSql((v) => !v)}
                        className="text-[11px] text-[var(--dsw-label-tertiary)] hover:text-[var(--dsw-label-primary)] flex items-center gap-1 cursor-pointer"
                      >
                        {showCompiledSql ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <span>查看向量化编译后的 DuckDB SQL</span>
                      </button>
                      {showCompiledSql && (
                        <pre className="mt-1.5 p-2.5 rounded-lg bg-[var(--dsw-bg-base)] border border-[var(--dsw-border)] text-[11px] font-mono overflow-x-auto text-[var(--dsw-label-secondary)]">
                          {mathRes.compiledSql}
                        </pre>
                      )}
                    </div>
                  )}
                </>
              ) : (
                /* DuckDB SQL Expert Editor */
                <div className="space-y-2 h-full flex flex-col">
                  <div className="text-xs text-[var(--dsw-label-secondary)]">
                    直接对 <code className="font-mono text-[var(--dsw-brand-text)]">v_stock_factors</code>、
                    <code className="font-mono">daily_bars</code>、<code className="font-mono">income_statements</code>{' '}
                    执行只读分析 SQL（含 <code className="font-mono">thscode</code> 列时自动支持右侧穿透查看）：
                  </div>
                  <textarea
                    value={req.customSql || DEFAULT_SQL_EXAMPLE}
                    onChange={(e) => setReq((p) => ({ ...p, customSql: e.target.value }))}
                    className="flex-1 min-h-[260px] w-full p-3 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] font-mono text-xs outline-none focus:border-[var(--dsw-brand)]"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Math Screening Results & Factor Distribution Summary */}
          <div className="col-span-7 dsh-card flex flex-col overflow-hidden min-h-0">
            {mathRes?.error ? (
              <div className="p-6 text-xs text-red-500 space-y-1">
                <div className="font-semibold text-sm">模型表达式校验未通过</div>
                <div className="font-mono">{mathRes.error}</div>
              </div>
            ) : (
              <>
                <div className="px-4 py-2.5 border-b border-[var(--dsw-border)] flex items-center justify-between gap-2 flex-wrap bg-[var(--dsw-bg-layer-3)]/40 tabular-nums">
                  <div className="flex items-center gap-3 text-xs">
                    <span>
                      命中{' '}
                      <strong className="text-sm text-[var(--dsw-brand-text)]">
                        {mathRes?.totalMatched ?? 0}
                      </strong>{' '}
                      只股票
                    </span>
                    <span className="text-[var(--dsw-label-tertiary)]">
                      DuckDB 耗时 {mathRes?.elapsedMs ?? 0} ms
                    </span>
                    <span className="text-[var(--dsw-label-secondary)]">
                      中位PE <strong>{fmtNum(mathRes?.summary.medianPe, 1)}</strong>
                    </span>
                    <span className="text-[var(--dsw-label-secondary)]">
                      中位ROE <strong>{fmtNum(mathRes?.summary.medianRoe, 1, '%')}</strong>
                    </span>
                    <span className="text-[var(--dsw-label-secondary)]">
                      20日均收益{' '}
                      <strong className={priceColorClass(mathRes?.summary.avgRet20d)}>
                        {fmtSignedPct(mathRes?.summary.avgRet20d)}
                      </strong>
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      className="dsh-btn !h-7 !text-xs"
                      onClick={() =>
                        handleBatchWatchlist((mathRes?.rows ?? []).map((r) => r.thscode))
                      }
                    >
                      <Star size={12} />
                      <span>全部加自选</span>
                    </button>
                    <button
                      className="dsh-btn !h-7 !text-xs"
                      onClick={async () => {
                        if (!mathRes?.rows.length) return;
                        await window.fdc.exportCsv(
                          buildScreenerCsv(mathRes.rows),
                          `fdc-math-model-${Date.now()}.csv`,
                        );
                      }}
                    >
                      <Download size={12} />
                      <span>导出</span>
                    </button>
                  </div>
                </div>

                <div className="flex-1 overflow-auto">
                  <table className="w-full text-xs tabular-nums border-collapse">
                    <thead className="sticky top-0 bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] border-b border-[var(--dsw-border)]">
                      <tr>
                        <th className="py-2 px-3 text-left font-medium"># / 股票</th>
                        <th className="py-2 px-2 text-right font-medium">综合打分</th>
                        <th className="py-2 px-2 text-right font-medium">最新价</th>
                        <th className="py-2 px-2 text-right font-medium">涨跌幅</th>
                        <th className="py-2 px-2 text-right font-medium">20日动量</th>
                        <th className="py-2 px-2 text-right font-medium">PE(TTM)</th>
                        <th className="py-2 px-2 text-right font-medium">ROE</th>
                        <th className="py-2 px-2 text-right font-medium">净利同比</th>
                        <th className="py-2 px-3 text-right font-medium">现金含量</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(mathRes?.rows ?? []).map((r, idx) => (
                        <tr
                          key={r.thscode}
                          onClick={() => onSelectStock(r.thscode)}
                          className={`border-b border-[var(--dsw-border)] cursor-pointer transition ${
                            selectedStock === r.thscode
                              ? 'bg-[var(--dsw-bg-active)]'
                              : 'hover:bg-[var(--dsw-bg-hover)]'
                          }`}
                        >
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] w-5 text-[var(--dsw-label-tertiary)]">
                                {idx + 1}
                              </span>
                              <div>
                                <div className="font-semibold">{r.name}</div>
                                <div className="text-[11px] text-[var(--dsw-label-tertiary)] font-mono">
                                  {r.thscode} · {r.industry || 'A股'}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-2 text-right">
                            {r.model_score !== null && r.model_score !== undefined ? (
                              <div className="inline-flex flex-col items-end gap-0.5">
                                <span className="font-bold text-[var(--dsw-brand-text)]">
                                  {r.model_score.toFixed(1)}
                                </span>
                                <div className="w-14 h-1 rounded-full bg-[var(--dsw-bg-layer-3)] overflow-hidden">
                                  <div
                                    className="h-full bg-[var(--dsw-brand)]"
                                    style={{
                                      width: `${Math.max(8, Math.min(100, r.model_score))}%`,
                                    }}
                                  />
                                </div>
                              </div>
                            ) : (
                              '--'
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-right font-medium">
                            {fmtNum(r.last_price)}
                          </td>
                          <td
                            className={`py-2.5 px-2 text-right font-medium ${priceColorClass(
                              r.price_change_ratio_pct,
                            )}`}
                          >
                            {fmtSignedPct(r.price_change_ratio_pct)}
                          </td>
                          <td className={`py-2.5 px-2 text-right ${priceColorClass(r.ret_20d)}`}>
                            {fmtSignedPct(r.ret_20d)}
                          </td>
                          <td className="py-2.5 px-2 text-right">{fmtNum(r.pe_ttm, 1)}</td>
                          <td className="py-2.5 px-2 text-right font-semibold">
                            {fmtNum(r.roe, 1, '%')}
                          </td>
                          <td
                            className={`py-2.5 px-2 text-right ${priceColorClass(
                              r.net_profit_yoy,
                            )}`}
                          >
                            {fmtSignedPct(r.net_profit_yoy, 1)}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {fmtNum(r.net_profit_cash_content, 0, '%')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ==================== MODE 2: DEEPSEEK HARNESS AI PLUGINS & SKILLS SCREENER ==================== */}
      {screenerMode === 'ai' && (
        <div className="flex-1 dsh-card flex flex-col overflow-hidden min-h-0">
          {/* Conversation & Trajectory Stream */}
          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
            {messages.length === 0 && !aiStreaming && (
              <div className="max-w-3xl mx-auto py-8 space-y-6">
                <div className="text-center space-y-2">
                  <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand)]">
                    <BrainCircuit size={24} />
                  </div>
                  <h2 className="text-lg font-semibold">
                    DeepSeek Harness 风格 · 插件与渐进式 Skills 投研台
                  </h2>
                  <p className="text-xs text-[var(--dsw-label-secondary)] max-w-xl mx-auto">
                    默认接入 DeepSeek 官方推理引擎，AI 不会心算瞎编财务数字，而是按需加载{' '}
                    <code className="font-mono text-[var(--dsw-brand-text)]">SKILL.md</code>{' '}
                    策略规程，调用本地 DuckDB 向量化因子引擎与三表插件完成严谨筛选与交叉审计。
                  </p>
                </div>

                {/* Clickable Skill Launch Cards */}
                <div className="grid grid-cols-2 gap-3">
                  {skills.map((sk) => (
                    <button
                      key={sk.name}
                      onClick={() => sendAiPrompt(`${sk.slashCommand} `)}
                      className="text-left p-3.5 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] hover:border-[var(--dsw-brand)] hover:bg-[var(--dsw-bg-hover)] transition cursor-pointer group"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-xs group-hover:text-[var(--dsw-brand-text)]">
                          {sk.title}
                        </span>
                        <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                          {sk.slashCommand}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--dsw-label-secondary)] mt-1.5 line-clamp-2">
                        {sk.description}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Historical Messages */}
            {messages.map((msg) => (
              <div key={msg.id} className="max-w-4xl mx-auto">
                {msg.role === 'user' ? (
                  <div className="flex justify-end">
                    <div className="max-w-[78%] px-4 py-2.5 rounded-2xl bg-[var(--dsw-brand)] text-white text-xs whitespace-pre-wrap">
                      {msg.content}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {msg.activeSkill && (
                      <div className="inline-flex items-center gap-1.5 text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                        <Wand2 size={11} />
                        <span>已激活技能规程: {msg.activeSkill}</span>
                      </div>
                    )}

                    {/* Collapsible DeepSeek Reasoner Thinking Block */}
                    {msg.reasoning && (
                      <div className="rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] overflow-hidden">
                        <button
                          onClick={() =>
                            setExpandedReasonings((p) => ({ ...p, [msg.id]: !p[msg.id] }))
                          }
                          className="w-full px-3.5 py-2 flex items-center justify-between text-xs text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                        >
                          <span className="flex items-center gap-2 font-medium">
                            <BrainCircuit size={13} className="text-[var(--dsw-brand)]" />
                            <span>已深度思考 (DeepSeek Reasoner 推理链)</span>
                          </span>
                          {expandedReasonings[msg.id] ? (
                            <ChevronDown size={13} />
                          ) : (
                            <ChevronRight size={13} />
                          )}
                        </button>
                        {expandedReasonings[msg.id] && (
                          <div className="px-3.5 pb-3 pt-1 text-xs text-[var(--dsw-label-secondary)] whitespace-pre-wrap border-t border-[var(--dsw-border)] leading-relaxed">
                            {msg.reasoning}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Plugin Tool Trajectory Pills */}
                    {msg.toolTraces && msg.toolTraces.length > 0 && (
                      <ToolTrajectoryList traces={msg.toolTraces} />
                    )}

                    {/* Interactive Stock Screening Deliverable Card */}
                    {msg.deliverable && (
                      <DeliverableCard
                        deliverable={msg.deliverable}
                        selectedStock={selectedStock}
                        onSelectStock={onSelectStock}
                        onBatchWatchlist={handleBatchWatchlist}
                        onImportFormula={handleImportAiFormulaToMath}
                      />
                    )}

                    {msg.error ? (
                      <div className="p-3.5 rounded-xl border border-red-500/30 bg-red-500/10 text-xs text-red-400 flex items-center justify-between gap-3">
                        <span>{msg.error}</span>
                        <button className="dsh-btn !h-7" onClick={onNavigateSettings}>
                          去配置 API Key
                        </button>
                      </div>
                    ) : (
                      msg.content && (
                        <div className="p-4 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] text-[13px] leading-relaxed whitespace-pre-wrap">
                          {msg.content}
                        </div>
                      )
                    )}
                  </div>
                )}
              </div>
            ))}

            {/* Live Streaming Turn */}
            {aiStreaming && (
              <div className="max-w-4xl mx-auto space-y-3">
                {liveSkill && (
                  <div className="inline-flex items-center gap-1.5 text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                    <Wand2 size={11} />
                    <span>正在执行技能: {liveSkill}</span>
                  </div>
                )}

                {liveReasoning && (
                  <div className="rounded-xl border border-[var(--dsw-brand)]/40 bg-[var(--dsw-bg-base)] p-3.5 space-y-1.5">
                    <div className="text-xs font-medium text-[var(--dsw-brand-text)] flex items-center gap-2">
                      <BrainCircuit size={13} className="animate-pulse" />
                      <span>DeepSeek 正在深度思考...</span>
                    </div>
                    <div className="text-xs text-[var(--dsw-label-secondary)] whitespace-pre-wrap max-h-48 overflow-y-auto">
                      {liveReasoning}
                    </div>
                  </div>
                )}

                {liveTraces.length > 0 && <ToolTrajectoryList traces={liveTraces} />}

                {liveDeliverable && (
                  <DeliverableCard
                    deliverable={liveDeliverable}
                    selectedStock={selectedStock}
                    onSelectStock={onSelectStock}
                    onBatchWatchlist={handleBatchWatchlist}
                    onImportFormula={handleImportAiFormulaToMath}
                  />
                )}

                {liveContent && (
                  <div className="p-4 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] text-[13px] leading-relaxed whitespace-pre-wrap">
                    {liveContent}
                  </div>
                )}
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {/* Bottom DSH Rounded Composer with /skill Trigger */}
          <div className="p-4 border-t border-[var(--dsw-border)] bg-[var(--dsw-bg-base)]">
            <div className="max-w-4xl mx-auto relative">
              {showSlashPopup && skills.length > 0 && (
                <div className="absolute bottom-full mb-2 left-0 w-96 rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-xl p-1.5 z-20">
                  <div className="px-2.5 py-1 text-[11px] text-[var(--dsw-label-tertiary)]">
                    选择渐进式投研 Skill（DSH Slash Trigger）
                  </div>
                  {skills.map((sk) => (
                    <button
                      key={sk.name}
                      onClick={() => {
                        setInputText(`${sk.slashCommand} `);
                        setShowSlashPopup(false);
                      }}
                      className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{sk.title}</div>
                        <div className="text-[11px] text-[var(--dsw-label-tertiary)] truncate">
                          {sk.description}
                        </div>
                      </div>
                      <span className="font-mono text-[11px] text-[var(--dsw-brand-text)] shrink-0">
                        {sk.slashCommand}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div className="rounded-2xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-layer-2)] p-2.5 focus-within:border-[var(--dsw-brand)] transition">
                <textarea
                  rows={2}
                  value={inputText}
                  onChange={(e) => {
                    const v = e.target.value;
                    setInputText(v);
                    setShowSlashPopup(v === '/' || (v.startsWith('/') && !v.includes(' ')));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      sendAiPrompt();
                    }
                  }}
                  placeholder="输入 / 唤起投研 Skills（如 /value-moat 筛选护城河低估白马，或输入自然语言让 AI 建模筛选）..."
                  className="w-full bg-transparent resize-none outline-none text-xs px-1.5 py-1"
                />

                <div className="flex items-center justify-between pt-1.5 px-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={handleToggleThinking}
                      className={`px-2.5 py-1 rounded-full text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer border transition ${
                        aiSettings?.thinkingEnabled
                          ? 'bg-[var(--dsw-brand-soft)] border-[var(--dsw-brand)] text-[var(--dsw-brand-text)]'
                          : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)]'
                      }`}
                    >
                      <BrainCircuit size={12} />
                      <span>深度思考 (R1/Reasoner)</span>
                    </button>

                    <button
                      onClick={() => setShowSlashPopup((v) => !v)}
                      className="px-2.5 py-1 rounded-full text-[11.5px] border border-[var(--dsw-border)] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                    >
                      / Skills
                    </button>

                    {selectedStock && (
                      <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)]">
                        焦点标的: {selectedStock}
                      </span>
                    )}
                  </div>

                  {aiStreaming ? (
                    <button
                      onClick={() => window.fdc.abortAiChat()}
                      className="dsh-btn !h-8 !px-3 !bg-red-500 !border-red-500 !text-white"
                    >
                      <Square size={12} />
                      <span>停止</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => sendAiPrompt()}
                      disabled={!inputText.trim()}
                      className="dsh-btn dsh-btn-primary !h-8 !px-3.5 !rounded-xl"
                    >
                      <Send size={13} />
                      <span>发送</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const ToolTrajectoryList: React.FC<{ traces: AiToolCallTrace[] }> = ({ traces }) => (
  <div className="space-y-1.5">
    {traces.map((t) => (
      <div
        key={t.id}
        className="px-3 py-1.5 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-3)]/50 flex items-center justify-between gap-3 text-[11.5px]"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Wrench
            size={12}
            className={
              t.status === 'running'
                ? 'text-[var(--dsw-brand)] animate-spin'
                : t.status === 'error'
                  ? 'text-red-500'
                  : 'text-emerald-500'
            }
          />
          <span className="font-mono text-[var(--dsw-brand-text)] shrink-0">{t.toolName}</span>
          <span className="text-[var(--dsw-label-tertiary)] truncate">{t.resultSummary || t.argsPreview}</span>
        </div>
        {t.durationMs !== undefined && (
          <span className="text-[10.5px] text-[var(--dsw-label-tertiary)] tabular-nums shrink-0">
            {t.durationMs} ms
          </span>
        )}
      </div>
    ))}
  </div>
);

const DeliverableCard: React.FC<{
  deliverable: AiScreeningDeliverable;
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  onBatchWatchlist: (codes: string[]) => void;
  onImportFormula: (formula: string) => void;
}> = ({ deliverable, selectedStock, onSelectStock, onBatchWatchlist, onImportFormula }) => (
  <div className="rounded-xl border border-[var(--dsw-brand)]/45 bg-[var(--dsw-bg-base)] overflow-hidden shadow-sm">
    <div className="px-4 py-3 bg-[var(--dsw-brand-soft)]/60 border-b border-[var(--dsw-border)] flex items-start justify-between gap-3 flex-wrap">
      <div>
        <div className="flex items-center gap-2">
          <Sparkles size={14} className="text-[var(--dsw-brand)]" />
          <h3 className="text-sm font-semibold">{deliverable.title}</h3>
          <span className="dsh-badge bg-[var(--dsw-brand)] text-white">
            {deliverable.picks.length} 只精选股
          </span>
        </div>
        <p className="text-xs text-[var(--dsw-label-secondary)] mt-1">{deliverable.methodology}</p>
      </div>

      <div className="flex items-center gap-2">
        {deliverable.generatedFormula && (
          <button
            className="dsh-btn !h-7 !text-xs"
            onClick={() => onImportFormula(deliverable.generatedFormula!)}
          >
            <Calculator size={12} />
            <span>固化至无AI数学模型</span>
          </button>
        )}
        <button
          className="dsh-btn !h-7 !text-xs"
          onClick={() => onBatchWatchlist(deliverable.picks.map((p) => p.thscode))}
        >
          <Star size={12} />
          <span>一键全加自选</span>
        </button>
      </div>
    </div>

    <div className="divide-y divide-[var(--dsw-border)]">
      {deliverable.picks.map((pick) => {
        const snap = pick.metricsSnapshot;
        const isSelected = selectedStock === pick.thscode;
        return (
          <div
            key={pick.thscode}
            onClick={() => onSelectStock(pick.thscode)}
            className={`p-3.5 cursor-pointer transition ${
              isSelected ? 'bg-[var(--dsw-bg-active)]' : 'hover:bg-[var(--dsw-bg-hover)]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-sm">{pick.name}</span>
                <span className="font-mono text-xs text-[var(--dsw-label-tertiary)]">
                  {pick.thscode}
                </span>
                <span
                  className={`dsh-badge ${
                    pick.conviction === 'high'
                      ? 'bg-rise-soft'
                      : pick.conviction === 'medium'
                        ? 'bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]'
                        : 'bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)]'
                  }`}
                >
                  {pick.conviction === 'high'
                    ? '重点优选'
                    : pick.conviction === 'medium'
                      ? '均衡关注'
                      : '跟踪观察'}
                </span>
                <span className="text-xs px-2 py-0.5 rounded bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)]">
                  {pick.tag}
                </span>
              </div>

              {snap && (
                <div className="flex items-center gap-3 text-xs tabular-nums">
                  <span>
                    现价 <strong>{fmtNum(snap.price as number)}</strong>
                  </span>
                  <span className={priceColorClass(snap.changePct as number)}>
                    {fmtSignedPct(snap.changePct as number)}
                  </span>
                  <span>PE {fmtNum(snap.pe as number, 1)}</span>
                  <span>ROE {fmtNum(snap.roe as number, 1, '%')}</span>
                </div>
              )}
            </div>

            <div className="mt-2 text-xs text-[var(--dsw-label-primary)] leading-relaxed">
              <strong>核心逻辑：</strong>
              {pick.thesis}
            </div>
            <div className="mt-1 text-[11.5px] text-[var(--dsw-label-tertiary)]">
              <strong>风险跟踪：</strong>
              {pick.riskNote}
            </div>
          </div>
        );
      })}
    </div>
  </div>
);
