import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  Wand2,
  Settings,
  Compass,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react';
import { BUILTIN_MATH_MODELS, FACTOR_CATALOG, FACTOR_GROUPS } from '../../shared/factors';
import type {
  AiChatMessage,
  AiCreatedExtensionArtifact,
  AiExecutedScreeningPayload,
  AiScreeningDeliverable,
  AiToolCallTrace,
  ComparisonOperator,
  FdcSkillSummary,
  LlmRegistrySnapshot,
  MathScreenerRequest,
  MathScreenerResponse,
  SavedMathModel,
  StockFactorRow,
  VisualCondition,
} from '../../shared/types';
import {
  buildScreenerCsv,
  fmtNum,
  fmtSignedPct,
  priceColorClass,
} from '../utils/format';
import {
  CreatedExtensionCard,
  ExpandableToolTraceList,
} from './WorkspaceSessionView';

interface Props {
  tabId: string;
  initialMode?: 'math' | 'ai';
  initialFormula?: string | null;
  pendingAiPrompt: { prompt: string; stockCode: string | null } | null;
  onClearPendingAiPrompt: () => void;
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  onNavigateSettings: () => void;
  onNavigateSkills: () => void;
  onOpenExplorerWithCodes: (codes: string[], label: string) => void;
  onOpenPluginBoardTab: (pluginId: string, title?: string) => void;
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

function computeRowsSummary(rows: StockFactorRow[]): MathScreenerResponse['summary'] {
  const valid = (arr: Array<number | null | undefined>, posOnly = false) =>
    arr.filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v) && (!posOnly || v > 0));
  const avg = (nums: number[]) =>
    nums.length ? Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2)) : null;
  const med = (nums: number[]) => {
    if (!nums.length) return null;
    const s = [...nums].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return Number((s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2).toFixed(2));
  };
  return {
    avgChangePct: avg(valid(rows.map((r) => r.price_change_ratio_pct))),
    medianPe: med(valid(rows.map((r) => r.pe_ttm), true)),
    medianRoe: med(valid(rows.map((r) => r.roe))),
    avgRet20d: avg(valid(rows.map((r) => r.ret_20d))),
  };
}

export const DualScreenerView: React.FC<Props> = ({
  tabId,
  initialMode = 'math',
  initialFormula = null,
  pendingAiPrompt,
  onClearPendingAiPrompt,
  selectedStock,
  onSelectStock,
  onNavigateSettings,
  onNavigateSkills,
  onOpenExplorerWithCodes,
  onOpenPluginBoardTab,
  onRefreshGlobalStats,
}) => {
  const copilotSessionId = `screener-copilot-${tabId}`;
  const storageKey = `fdc_screener_chat_${tabId}`;

  const [screenerMode, setScreenerMode] = useState<'math' | 'ai'>(initialMode);

  // ==================== Shared Live Results & Math Model State ====================
  const [models, setModels] = useState<SavedMathModel[]>(BUILTIN_MATH_MODELS);
  const [activeModelId, setActiveModelId] = useState<string>(BUILTIN_MATH_MODELS[0].id);
  const [req, setReq] = useState<MathScreenerRequest>({
    ...BUILTIN_MATH_MODELS[0].request,
    customSql: DEFAULT_SQL_EXAMPLE,
  });
  const [mathRes, setMathRes] = useState<MathScreenerResponse | null>(null);
  const [resultSource, setResultSource] = useState<'math' | 'ai'>('math');
  const [aiSourceLabel, setAiSourceLabel] = useState<string>('');
  const [runningMath, setRunningMath] = useState(false);
  const [showCompiledSql, setShowCompiledSql] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [showSaveBox, setShowSaveBox] = useState(false);

  // ==================== Mode 2: Scoped & Persisted AI Copilot State ====================
  const [skills, setSkills] = useState<FdcSkillSummary[]>([]);
  const [llmSnap, setLlmSnap] = useState<LlmRegistrySnapshot | null>(null);
  const [creatorMode, setCreatorMode] = useState(false);
  const [messages, setMessages] = useState<AiChatMessage[]>(() => {
    try {
      const cached = localStorage.getItem(storageKey);
      return cached ? (JSON.parse(cached) as AiChatMessage[]) : [];
    } catch {
      return [];
    }
  });
  const [inputText, setInputText] = useState('');
  const [showSlashPopup, setShowSlashPopup] = useState(false);
  const [aiStreaming, setAiStreaming] = useState(false);
  const [liveReasoning, setLiveReasoning] = useState('');
  const [liveContent, setLiveContent] = useState('');
  const [liveTraces, setLiveTraces] = useState<AiToolCallTrace[]>([]);
  const [liveDeliverable, setLiveDeliverable] = useState<AiScreeningDeliverable | null>(null);
  const [liveExtensions, setLiveExtensions] = useState<AiCreatedExtensionArtifact[]>([]);
  const [liveSkill, setLiveSkill] = useState<string | undefined>(undefined);
  const [expandedReasonings, setExpandedReasonings] = useState<Record<string, boolean>>({});
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const messagesRef = useRef<AiChatMessage[]>(messages);
  messagesRef.current = messages;

  const showToast = (msg: string) => {
    setStatusBanner(msg);
    setTimeout(() => setStatusBanner(null), 3600);
  };

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(messages));
    } catch {
      // ignore quota limits
    }
  }, [messages, storageKey]);

  const runMath = async (overrideReq?: MathScreenerRequest, source: 'math' | 'ai' = 'math') => {
    setRunningMath(true);
    try {
      const target = overrideReq ?? req;
      const out = await window.fdc.executeMathScreener(target);
      setMathRes(out);
      setResultSource(source);
    } finally {
      setRunningMath(false);
    }
  };

  const applyAiExecutedPayloadToWorkbench = useCallback(
    (payload: AiExecutedScreeningPayload, label?: string) => {
      if (!payload || payload.rows.length === 0) return;
      if (payload.filterFormula || payload.scoreFormula) {
        setReq((prev) => ({
          ...prev,
          mode: 'hybrid',
          conditions: [],
          filterFormula: payload.filterFormula || prev.filterFormula,
          scoreFormula: payload.scoreFormula || prev.scoreFormula,
          sortBy: payload.scoreFormula ? 'model_score' : prev.sortBy,
          sortOrder: 'DESC',
        }));
      }
      setMathRes({
        ok: true,
        elapsedMs: 1,
        compiledSql: payload.filterFormula
          ? `-- AI 实测落地公式\n-- Filter: ${payload.filterFormula}\n-- Score: ${payload.scoreFormula || '无'}`
          : '-- AI 实测 SQL 筛选结果',
        totalMatched: payload.totalMatched,
        rows: payload.rows,
        summary: computeRowsSummary(payload.rows),
      });
      setResultSource('ai');
      setAiSourceLabel(label || payload.filterFormula || 'AI 量化筛选实时落地');
    },
    [],
  );

  const refreshCatalogs = useCallback(() => {
    window.fdc.listMathModels().then(setModels);
    window.fdc.listSkills().then((r) => setSkills(r.skills.filter((s) => s.enabled)));
    window.fdc.getLlmRegistry().then(setLlmSnap);
  }, []);

  useEffect(() => {
    refreshCatalogs();
    if (initialFormula) {
      const parts = initialFormula.split('|').map((p) => p.trim());
      const nextReq: MathScreenerRequest = {
        mode: 'hybrid',
        logic: 'AND',
        conditions: [],
        filterFormula: parts[0] || initialFormula,
        scoreFormula: parts[1] || '',
        sortBy: parts[1] ? 'model_score' : 'roe',
        sortOrder: 'DESC',
        limit: 100,
        customSql: DEFAULT_SQL_EXAMPLE,
      };
      setReq(nextReq);
      void runMath(nextReq);
    } else {
      void runMath(BUILTIN_MATH_MODELS[0].request);
    }

    const unsubExt = window.fdc.onExtensionsChanged(() => {
      refreshCatalogs();
    });
    return unsubExt;
  }, [initialFormula, refreshCatalogs]);

  // Scoped AI stream listener that IMMEDIATELY lands executed screening rows onto the right-hand table!
  useEffect(() => {
    const unsub = window.fdc.onAiStream((evt) => {
      if (evt.sessionId !== copilotSessionId) return;

      if (evt.type === 'start') {
        setAiStreaming(true);
        setLiveReasoning('');
        setLiveContent('');
        setLiveTraces([]);
        setLiveDeliverable(null);
        setLiveExtensions([]);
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
      } else if (evt.type === 'executed-screening') {
        applyAiExecutedPayloadToWorkbench(evt.payload, 'AI 工具实测命中池');
      } else if (evt.type === 'extension-created') {
        setLiveExtensions((prev) => {
          const rest = prev.filter(
            (x) => !(x.kind === evt.artifact.kind && x.id === evt.artifact.id),
          );
          return [...rest, evt.artifact];
        });
      } else if (evt.type === 'deliverable') {
        setLiveDeliverable(evt.deliverable);
        if (evt.deliverable.generatedFormula) {
          const nextReq: MathScreenerRequest = {
            mode: 'hybrid',
            logic: 'AND',
            conditions: [],
            filterFormula: evt.deliverable.generatedFormula,
            scoreFormula: evt.deliverable.scoreFormula || '',
            sortBy: evt.deliverable.scoreFormula ? 'model_score' : 'roe',
            sortOrder: 'DESC',
            limit: 100,
            customSql: DEFAULT_SQL_EXAMPLE,
          };
          setReq(nextReq);
          setAiSourceLabel(evt.deliverable.title);
          void runMath(nextReq, 'ai');
        }
      } else if (evt.type === 'done') {
        setAiStreaming(false);
        setMessages((prev) => [...prev, evt.message]);
        if (evt.message.executedScreening && evt.message.executedScreening.rows.length > 0) {
          applyAiExecutedPayloadToWorkbench(
            evt.message.executedScreening,
            evt.message.deliverable?.title || 'AI 筛选实测结果',
          );
        }
        setLiveReasoning('');
        setLiveContent('');
        setLiveTraces([]);
        setLiveDeliverable(null);
        setLiveExtensions([]);
      } else if (evt.type === 'error') {
        setAiStreaming(false);
      }
    });
    return unsub;
  }, [copilotSessionId, applyAiExecutedPayloadToWorkbench]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, liveReasoning, liveContent, liveTraces, liveDeliverable, liveExtensions]);

  useEffect(() => {
    if (pendingAiPrompt) {
      setScreenerMode('ai');
      const { prompt, stockCode } = pendingAiPrompt;
      onClearPendingAiPrompt();
      void sendAiPrompt(prompt, stockCode);
    }
  }, [pendingAiPrompt]);

  const handleSelectModel = (model: SavedMathModel) => {
    setActiveModelId(model.id);
    const nextReq: MathScreenerRequest = {
      ...model.request,
      customSql: model.request.customSql || req.customSql || DEFAULT_SQL_EXAMPLE,
    };
    setReq(nextReq);
    void runMath(nextReq, 'math');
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

  const handleSaveModel = async (overrideName?: string) => {
    const finalName = (overrideName ?? saveName).trim();
    if (!finalName) return;
    const { saved, models: nextModels } = await window.fdc.saveMathModel({
      name: finalName,
      description:
        resultSource === 'ai'
          ? `由 AI 选股结果一键固化 · ${req.filterFormula || '自定义公式'}`
          : `自定义公式模型 · ${req.conditions.length} 项可视化条件`,
      request: req,
    });
    setModels(nextModels);
    setActiveModelId(saved.id);
    setSaveName('');
    setShowSaveBox(false);
    showToast(`已保存无 AI 数学模型「${saved.name}」`);
  };

  const handleDeleteCustomModel = async (id: string) => {
    const { models: nextModels } = await window.fdc.deleteMathModel(id);
    setModels(nextModels);
    if (activeModelId === id) {
      handleSelectModel(BUILTIN_MATH_MODELS[0]);
    }
  };

  const sendAiPrompt = async (
    rawPrompt?: string,
    explicitStock?: string | null,
    forceCreator?: boolean,
  ) => {
    const text = (rawPrompt ?? inputText).trim();
    if (!text || aiStreaming) return;
    setInputText('');
    setShowSlashPopup(false);

    const prior = messagesRef.current;
    const userMsg: AiChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: Date.now(),
    };
    const withUser = [...prior, userMsg];
    setMessages(withUser);

    try {
      await window.fdc.runAiChatTurn(
        prior.map((m) => ({ role: m.role, content: m.content })),
        text,
        explicitStock !== undefined ? explicitStock : selectedStock,
        {
          sessionId: copilotSessionId,
          creatorMode: forceCreator ?? creatorMode,
        },
      );
    } catch (err) {
      if (messagesRef.current.length === withUser.length) {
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
    }
  };

  const handleRouteChange = async (routeValue: string) => {
    const [provId, modId] = routeValue.split('::');
    if (!provId) return;
    const next = await window.fdc.selectLlmRoute(provId, modId);
    setLlmSnap(next);
  };

  const handleToggleThinking = async () => {
    if (!llmSnap) return;
    const next = await window.fdc.selectLlmRoute(
      llmSnap.activeProviderId,
      llmSnap.activeModel,
      !llmSnap.thinkingEnabled,
    );
    setLlmSnap(next);
  };

  const handleImportAiFormulaToMath = (filterFormula: string, scoreFormula?: string) => {
    const nextReq: MathScreenerRequest = {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [],
      filterFormula,
      scoreFormula: scoreFormula ?? req.scoreFormula,
      sortBy: scoreFormula || req.scoreFormula ? 'model_score' : 'roe',
      sortOrder: 'DESC',
      limit: 100,
      customSql: req.customSql,
    };
    setReq(nextReq);
    setScreenerMode('math');
    void runMath(nextReq, 'ai');
    showToast('已将 AI 筛选与打分公式载入左侧无 AI 数学模型编辑器，可直接微调参数！');
  };

  const handleBatchWatchlist = async (codes: string[]) => {
    if (codes.length === 0) return;
    await window.fdc.batchWatchlist(codes);
    await onRefreshGlobalStats();
    showToast(`已将 ${codes.length} 只股票批量加入自选股池`);
  };

  const currentRouteValue = llmSnap
    ? `${llmSnap.activeProviderId}::${llmSnap.activeModel}`
    : '';

  return (
    <div className="h-full flex flex-col overflow-hidden p-5 gap-4">
      {/* Top Dual-Mode Switcher Header */}
      <div className="flex items-center justify-between gap-4 shrink-0 flex-wrap">
        <div className="flex items-center gap-3 flex-wrap">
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
              <span>模式一：无 AI 数学模型编辑器</span>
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
              <span>模式二：AI 辅助选股 & 自然语言造工具</span>
            </button>
          </div>

          {statusBanner && (
            <span className="text-xs px-3 py-1 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] inline-flex items-center gap-1.5">
              <CheckCircle2 size={13} />
              <span>{statusBanner}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {screenerMode === 'math' ? (
            <>
              <button className="dsh-btn" onClick={() => setShowSaveBox((v) => !v)}>
                <Save size={13} />
                <span>保存当前模型</span>
              </button>
              <button
                className="dsh-btn dsh-btn-primary"
                disabled={runningMath}
                onClick={() => void runMath(undefined, 'math')}
              >
                <Play size={13} />
                <span>{runningMath ? '计算中...' : '立即运行筛选'}</span>
              </button>
            </>
          ) : (
            <>
              {messages.length > 0 && (
                <button
                  className="dsh-btn"
                  onClick={() => {
                    setMessages([]);
                    localStorage.removeItem(storageKey);
                  }}
                  title="清空左侧 AI 对话记录（右侧已落地的选股结果表保留）"
                >
                  <RotateCcw size={13} />
                  <span>清空对话</span>
                </button>
              )}
              <button className="dsh-btn" onClick={onNavigateSkills}>
                <Wand2 size={13} />
                <span>插件与 Skills ({skills.length})</span>
              </button>
              <button className="dsh-btn" onClick={onNavigateSettings}>
                <Settings size={13} />
                <span>模型与账号</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* ==================== UNIFIED SPLIT WORKBENCH (Left: Math OR AI Copilot | Right: Live Stock Results Table) ==================== */}
      <div className="flex-1 grid grid-cols-12 gap-4 min-h-0 overflow-hidden">
        {/* ==================== LEFT COLUMN (5 COLS): MODE 1 MATH EDITOR OR MODE 2 AI COPILOT ==================== */}
        {screenerMode === 'math' ? (
          <div className="col-span-5 dsh-card flex flex-col overflow-hidden min-h-0">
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
                        onClick={() => void handleDeleteCustomModel(m.id)}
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
                  <button
                    className="dsh-btn dsh-btn-primary"
                    onClick={() => void handleSaveModel()}
                  >
                    确认保存
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3.5 space-y-4">
              {req.mode === 'hybrid' ? (
                <>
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
                                  value={cond.compareField || 'vwap_20d'}
                                  onChange={(e) =>
                                    updateCondition(cond.id, { compareField: e.target.value })
                                  }
                                  className="dsh-input !h-7 !px-2 !text-xs w-32"
                                >
                                  {Object.entries(FACTOR_GROUPS).map(([grpKey, grpLabel]) => (
                                    <optgroup key={grpKey} label={grpLabel}>
                                      {FACTOR_CATALOG.filter((f) => f.group === grpKey).map((f) => (
                                        <option key={f.field} value={f.field}>
                                          {f.label}
                                        </option>
                                      ))}
                                    </optgroup>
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
                          当前使用下方数学公式表达式筛选（亦可点击「添加条件」叠加卡片条件）
                        </div>
                      )}
                    </div>
                  </div>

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
                      placeholder="例如: close > vwap_20d and peg_ratio <= 1.8 and rsi_14 >= 45"
                      className="w-full p-2.5 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] font-mono text-xs outline-none focus:border-[var(--dsw-brand)]"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-semibold">
                        3. 多因子横截面打分模型 (Composite Score DSL)
                      </span>
                      <span className="text-[11px] text-[var(--dsw-brand-text)]">
                        支持 rank_pct / zscore / ind_rank_pct
                      </span>
                    </div>
                    <textarea
                      rows={3}
                      value={req.scoreFormula}
                      onChange={(e) => setReq((p) => ({ ...p, scoreFormula: e.target.value }))}
                      placeholder="例如: 35 * ind_rank_pct(roe) + 30 * rank_pct(ep_yield_pct) + 35 * rank_pct(cmf_20d)"
                      className="w-full p-2.5 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] font-mono text-xs outline-none focus:border-[var(--dsw-brand)]"
                    />
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {[
                        'ind_rank_pct(roe)',
                        'rank_pct(ep_yield_pct)',
                        'rank_pct(cmf_20d)',
                        'rank_pct(vwap20_bias_pct)',
                        'zscore(net_profit_yoy)',
                        'rank_pct(sharpe_60d)',
                        'close > vwap_20d',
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
                <div className="space-y-2 h-full flex flex-col">
                  <div className="text-xs text-[var(--dsw-label-secondary)]">
                    直接对 <code className="font-mono text-[var(--dsw-brand-text)]">v_stock_factors</code>、
                    <code className="font-mono">daily_bars</code>、<code className="font-mono">income_statements</code>{' '}
                    执行只读分析 SQL：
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
        ) : (
          /* ==================== LEFT COLUMN IN MODE 2: AI COPILOT & CREATOR STREAM ==================== */
          <div className="col-span-5 dsh-card flex flex-col overflow-hidden min-h-0">
            <div className="flex-1 overflow-y-auto p-3.5 space-y-3.5">
              {messages.length === 0 && !aiStreaming && (
                <div className="space-y-3 py-2">
                  <div className="p-3 rounded-xl bg-[var(--dsw-brand-soft)]/45 border border-[var(--dsw-brand)]/30 space-y-1">
                    <div className="text-xs font-semibold flex items-center gap-1.5 text-[var(--dsw-brand-text)]">
                      <Sparkles size={13} />
                      <span>AI 选股实时联动右侧结果表</span>
                    </div>
                    <p className="text-[11.5px] text-[var(--dsw-label-secondary)] leading-relaxed">
                      AI 调用本地 DuckDB 筛选出的全部命中股票与量化公式会<strong>直接实时刷新到右侧选股结果表</strong>中，绝不丢失；也可开启下方「创造 Skill/插件」一句话构建新扩展。
                    </p>
                  </div>

                  <button
                    onClick={() => {
                      setCreatorMode(true);
                      setInputText(
                        '/creator 帮我创建一个筛选高ROE、低资产负债率且净利现金含量>100%的 Skill，顺便在当前库里实测运行一次',
                      );
                    }}
                    className="w-full text-left p-2.5 rounded-xl border border-purple-500/35 bg-purple-500/10 hover:border-purple-400 transition cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs font-semibold text-purple-300">
                      <span className="flex items-center gap-1.5">
                        <Sparkles size={12} />
                        <span>用自然语言构建新 Skill 或 Plugin 插件</span>
                      </span>
                      <span className="font-mono text-[10.5px]">/creator</span>
                    </div>
                    <div className="text-[11px] text-[var(--dsw-label-secondary)] mt-1">
                      自动校验公式语法、写入本地扩展目录并热挂载生效
                    </div>
                  </button>

                  <div className="grid grid-cols-1 gap-2">
                    {skills
                      .filter((sk) => sk.name !== 'dsh-extension-creator')
                      .map((sk) => (
                        <button
                          key={sk.name}
                          onClick={() => void sendAiPrompt(`${sk.slashCommand} `, undefined, false)}
                          className="text-left p-2.5 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] hover:border-[var(--dsw-brand)] hover:bg-[var(--dsw-bg-hover)] transition cursor-pointer group"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-xs group-hover:text-[var(--dsw-brand-text)] truncate">
                              {sk.title}
                            </span>
                            <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] shrink-0">
                              {sk.slashCommand}
                            </span>
                          </div>
                          <p className="text-[11.5px] text-[var(--dsw-label-secondary)] mt-1 line-clamp-2">
                            {sk.description}
                          </p>
                        </button>
                      ))}
                  </div>
                </div>
              )}

              {messages.map((msg) => (
                <div key={msg.id} className="space-y-2.5">
                  {msg.role === 'user' ? (
                    <div className="flex justify-end">
                      <div className="max-w-[88%] px-3 py-2 rounded-2xl bg-[var(--dsw-brand)] text-white text-xs whitespace-pre-wrap">
                        {msg.content}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {msg.activeSkill && (
                        <div className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                          <Wand2 size={11} />
                          <span>{msg.activeSkill}</span>
                        </div>
                      )}

                      {msg.reasoning && (
                        <div className="rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] overflow-hidden">
                          <button
                            onClick={() =>
                              setExpandedReasonings((p) => ({ ...p, [msg.id]: !p[msg.id] }))
                            }
                            className="w-full px-3 py-1.5 flex items-center justify-between text-[11.5px] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                          >
                            <span className="flex items-center gap-1.5 font-medium">
                              <BrainCircuit size={12} className="text-[var(--dsw-brand)]" />
                              <span>深度思考链</span>
                            </span>
                            {expandedReasonings[msg.id] ? (
                              <ChevronDown size={12} />
                            ) : (
                              <ChevronRight size={12} />
                            )}
                          </button>
                          {expandedReasonings[msg.id] && (
                            <div className="px-3 pb-2.5 pt-1 text-[11.5px] text-[var(--dsw-label-secondary)] whitespace-pre-wrap border-t border-[var(--dsw-border)]">
                              {msg.reasoning}
                            </div>
                          )}
                        </div>
                      )}

                      {msg.toolTraces && msg.toolTraces.length > 0 && (
                        <ExpandableToolTraceList traces={msg.toolTraces} />
                      )}

                      {msg.createdExtensions &&
                        msg.createdExtensions.map((ext) => (
                          <CreatedExtensionCard
                            key={`${ext.kind}-${ext.id}`}
                            artifact={ext}
                            onRunSkill={(cmd) => {
                              setCreatorMode(false);
                              void sendAiPrompt(`${cmd} `, undefined, false);
                            }}
                            onOpenPluginBoard={onOpenPluginBoardTab}
                            onOpenPluginsHub={onNavigateSkills}
                          />
                        ))}

                      {msg.deliverable && (
                        <CompactCopilotDeliverable
                          deliverable={msg.deliverable}
                          executed={msg.executedScreening}
                          selectedStock={selectedStock}
                          onSelectStock={onSelectStock}
                          onApplyToRightTable={() => {
                            if (msg.executedScreening && msg.executedScreening.rows.length > 0) {
                              applyAiExecutedPayloadToWorkbench(
                                msg.executedScreening,
                                msg.deliverable?.title,
                              );
                            } else if (msg.deliverable?.generatedFormula) {
                              handleImportAiFormulaToMath(
                                msg.deliverable.generatedFormula,
                                msg.deliverable.scoreFormula,
                              );
                            }
                          }}
                          onEditInMathMode={() => {
                            const f =
                              msg.deliverable?.generatedFormula ||
                              msg.executedScreening?.filterFormula ||
                              '';
                            const s =
                              msg.deliverable?.scoreFormula ||
                              msg.executedScreening?.scoreFormula;
                            if (f || s) handleImportAiFormulaToMath(f, s);
                          }}
                        />
                      )}

                      {msg.content && (
                        <div className="p-3 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] text-xs leading-relaxed whitespace-pre-wrap">
                          {msg.content}
                        </div>
                      )}

                      {msg.error && (
                        <div className="p-3 rounded-xl border border-red-500/30 bg-red-500/10 text-xs text-red-400 flex items-center justify-between gap-2">
                          <span>{msg.error}</span>
                          <button className="dsh-btn !h-7 shrink-0" onClick={onNavigateSettings}>
                            配置模型
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {aiStreaming && (
                <div className="space-y-2">
                  {liveSkill && (
                    <div className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                      <Wand2 size={11} />
                      <span>正在执行: {liveSkill}</span>
                    </div>
                  )}
                  {liveReasoning && (
                    <div className="rounded-xl border border-[var(--dsw-brand)]/40 bg-[var(--dsw-bg-base)] p-3 space-y-1">
                      <div className="text-[11.5px] font-medium text-[var(--dsw-brand-text)] flex items-center gap-1.5">
                        <BrainCircuit size={12} className="animate-pulse" />
                        <span>思考中...</span>
                      </div>
                      <div className="text-[11.5px] text-[var(--dsw-label-secondary)] whitespace-pre-wrap max-h-36 overflow-y-auto">
                        {liveReasoning}
                      </div>
                    </div>
                  )}
                  {liveTraces.length > 0 && <ExpandableToolTraceList traces={liveTraces} />}
                  {liveExtensions.map((ext) => (
                    <CreatedExtensionCard
                      key={`${ext.kind}-${ext.id}`}
                      artifact={ext}
                      onRunSkill={(cmd) => {
                        setCreatorMode(false);
                        void sendAiPrompt(`${cmd} `, undefined, false);
                      }}
                      onOpenPluginBoard={onOpenPluginBoardTab}
                      onOpenPluginsHub={onNavigateSkills}
                    />
                  ))}
                  {liveContent && (
                    <div className="p-3 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] text-xs leading-relaxed whitespace-pre-wrap">
                      {liveContent}
                    </div>
                  )}
                </div>
              )}

              <div ref={chatEndRef} />
            </div>

            {/* Compact Composer for Left Copilot Pane */}
            <div className="p-3 border-t border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] relative">
              {showSlashPopup && skills.length > 0 && (
                <div className="absolute bottom-full mb-2 left-3 right-3 max-h-60 overflow-y-auto rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-xl p-1.5 z-20">
                  {skills.map((sk) => (
                    <button
                      key={sk.name}
                      onClick={() => {
                        setInputText(`${sk.slashCommand} `);
                        if (sk.name === 'dsh-extension-creator') setCreatorMode(true);
                        setShowSlashPopup(false);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[var(--dsw-bg-hover)] flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="text-xs font-medium truncate">{sk.title}</span>
                      <span className="font-mono text-[11px] text-[var(--dsw-brand-text)] shrink-0">
                        {sk.slashCommand}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div
                className={`rounded-xl border bg-[var(--dsw-bg-layer-2)] p-2 transition ${
                  creatorMode
                    ? 'border-purple-500/65'
                    : 'border-[var(--dsw-border-strong)] focus-within:border-[var(--dsw-brand)]'
                }`}
              >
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
                      void sendAiPrompt();
                    }
                  }}
                  placeholder={
                    creatorMode
                      ? '用自然语言描述要创建的 Skill 或 Plugin 插件...'
                      : '输入选股要求（结果将自动填入右侧表格）或 / 调用技能...'
                  }
                  className="w-full bg-transparent resize-none outline-none text-xs px-1 py-0.5"
                />

                <div className="flex items-center justify-between pt-1.5 gap-1.5 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <select
                      value={currentRouteValue}
                      onChange={(e) => void handleRouteChange(e.target.value)}
                      className="h-6 px-2 rounded-full text-[11px] border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] max-w-[165px] outline-none cursor-pointer"
                    >
                      {(llmSnap?.selectableModels ?? []).map((opt) => (
                        <option key={opt.routeId} value={opt.routeId}>
                          {opt.usable ? '● ' : '○ '}
                          {opt.providerName} · {opt.modelId}
                        </option>
                      ))}
                    </select>

                    <button
                      onClick={() => void handleToggleThinking()}
                      className={`h-6 px-2 rounded-full text-[11px] flex items-center gap-1 cursor-pointer border ${
                        llmSnap?.thinkingEnabled
                          ? 'bg-[var(--dsw-brand-soft)] border-[var(--dsw-brand)] text-[var(--dsw-brand-text)]'
                          : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)]'
                      }`}
                    >
                      <BrainCircuit size={11} />
                      <span>思考</span>
                    </button>

                    <button
                      onClick={() => setCreatorMode((v) => !v)}
                      className={`h-6 px-2 rounded-full text-[11px] flex items-center gap-1 cursor-pointer border ${
                        creatorMode
                          ? 'bg-purple-500/20 border-purple-400 text-purple-300'
                          : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)]'
                      }`}
                    >
                      <Sparkles size={11} />
                      <span>造工具</span>
                    </button>

                    <button
                      onClick={() => setShowSlashPopup((v) => !v)}
                      className="h-6 px-2 rounded-full text-[11px] border border-[var(--dsw-border)] text-[var(--dsw-label-secondary)] cursor-pointer"
                    >
                      /Skills
                    </button>
                  </div>

                  {aiStreaming ? (
                    <button
                      onClick={() => window.fdc.abortAiChat()}
                      className="dsh-btn !h-7 !px-2.5 !bg-red-500 !border-red-500 !text-white !text-xs"
                    >
                      <Square size={11} />
                      <span>停止</span>
                    </button>
                  ) : (
                    <button
                      onClick={() => void sendAiPrompt()}
                      disabled={!inputText.trim()}
                      className="dsh-btn dsh-btn-primary !h-7 !px-3 !text-xs"
                    >
                      <Send size={12} />
                      <span>{creatorMode ? '构建' : '发送'}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== RIGHT COLUMN (7 COLS): LIVE STOCK RESULTS TABLE (SHARED BY MATH & AI!) ==================== */}
        <div className="col-span-7 dsh-card flex flex-col overflow-hidden min-h-0">
          {resultSource === 'ai' && (
            <div className="px-4 py-2 bg-emerald-500/12 border-b border-emerald-500/30 flex items-center justify-between gap-2 flex-wrap text-xs">
              <div className="flex items-center gap-2 text-emerald-300 min-w-0">
                <Sparkles size={13} className="shrink-0" />
                <span className="truncate">
                  <strong>AI 筛选结果已实时落地应用：</strong>
                  {aiSourceLabel}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {screenerMode === 'ai' && (req.filterFormula || req.scoreFormula) && (
                  <button
                    onClick={() => setScreenerMode('math')}
                    className="dsh-btn !h-6 !px-2 !text-[11px]"
                  >
                    <Calculator size={11} />
                    <span>切至模式一微调公式</span>
                  </button>
                )}
                {(req.filterFormula || req.scoreFormula) && (
                  <button
                    onClick={() => void handleSaveModel(aiSourceLabel.slice(0, 24) || 'AI量化模型')}
                    className="dsh-btn !h-6 !px-2 !text-[11px]"
                  >
                    <Save size={11} />
                    <span>一键固化保存</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {mathRes?.error ? (
            <div className="p-6 text-xs text-red-500 space-y-1">
              <div className="font-semibold text-sm">模型表达式校验未通过</div>
              <div className="font-mono">{mathRes.error}</div>
            </div>
          ) : (
            <>
              <div className="px-4 py-2.5 border-b border-[var(--dsw-border)] flex items-center justify-between gap-2 flex-wrap bg-[var(--dsw-bg-layer-3)]/40 tabular-nums">
                <div className="flex items-center gap-3 text-xs flex-wrap">
                  <span>
                    命中{' '}
                    <strong className="text-sm text-[var(--dsw-brand-text)]">
                      {mathRes?.totalMatched ?? 0}
                    </strong>{' '}
                    只股票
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
                  {(mathRes?.rows.length ?? 0) > 0 && (
                    <button
                      className="dsh-btn !h-7 !text-xs"
                      onClick={() =>
                        onOpenExplorerWithCodes(
                          (mathRes?.rows ?? []).map((r) => r.thscode),
                          resultSource === 'ai' ? aiSourceLabel || 'AI 筛选池' : '数学模型命中池',
                        )
                      }
                    >
                      <Compass size={12} />
                      <span>推入市场观察</span>
                    </button>
                  )}
                  <button
                    className="dsh-btn !h-7 !text-xs"
                    onClick={() =>
                      void handleBatchWatchlist((mathRes?.rows ?? []).map((r) => r.thscode))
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
                        `fdc-screener-${Date.now()}.csv`,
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
                          {fmtNum(r.close ?? r.last_price)}
                        </td>
                        <td
                          className={`py-2.5 px-2 text-right font-medium ${priceColorClass(
                            r.price_change_ratio_pct,
                          )}`}
                        >
                          {fmtSignedPct(r.price_change_ratio_pct)}
                        </td>
                        <td className="py-2.5 px-2 text-right text-[var(--dsw-label-secondary)]">
                          {fmtNum(r.vwap)}
                        </td>
                        <td className="py-2.5 px-2 text-right">
                          {fmtNum(r.turnover_rate_pct, 2, '%')}
                        </td>
                        <td className={`py-2.5 px-2 text-right ${priceColorClass(r.ret_20d)}`}>
                          {fmtSignedPct(r.ret_20d)}
                        </td>
                        <td className="py-2.5 px-2 text-right">{fmtNum(r.pe_ttm, 1)}</td>
                        <td className="py-2.5 px-2 text-right font-semibold">
                          {fmtNum(r.roe, 1, '%')}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right ${priceColorClass(
                            r.net_profit_yoy,
                          )}`}
                        >
                          {fmtSignedPct(r.net_profit_yoy, 1)}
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
    </div>
  );
};

const CompactCopilotDeliverable: React.FC<{
  deliverable: AiScreeningDeliverable;
  executed?: AiExecutedScreeningPayload;
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  onApplyToRightTable: () => void;
  onEditInMathMode: () => void;
}> = ({
  deliverable,
  executed,
  selectedStock,
  onSelectStock,
  onApplyToRightTable,
  onEditInMathMode,
}) => (
  <div className="rounded-xl border border-[var(--dsw-brand)]/45 bg-[var(--dsw-bg-base)] overflow-hidden">
    <div className="px-3 py-2.5 bg-[var(--dsw-brand-soft)]/50 border-b border-[var(--dsw-border)] space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold flex items-center gap-1.5">
          <Sparkles size={12} className="text-[var(--dsw-brand)]" />
          <span>{deliverable.title}</span>
        </span>
        <span className="dsh-badge bg-[var(--dsw-brand)] text-white">
          {executed?.totalMatched ?? deliverable.picks.length} 只
        </span>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap">
        <button onClick={onApplyToRightTable} className="dsh-btn dsh-btn-primary !h-6 !px-2 !text-[11px]">
          <span>同步刷新至右侧结果表</span>
        </button>
        {(deliverable.generatedFormula || executed?.filterFormula) && (
          <button onClick={onEditInMathMode} className="dsh-btn !h-6 !px-2 !text-[11px]">
            <Calculator size={11} />
            <span>在模式一打开公式</span>
          </button>
        )}
      </div>
    </div>
    <div className="divide-y divide-[var(--dsw-border)] max-h-60 overflow-y-auto">
      {deliverable.picks.map((p) => (
        <div
          key={p.thscode}
          onClick={() => onSelectStock(p.thscode)}
          className={`px-3 py-2 cursor-pointer text-xs transition ${
            selectedStock === p.thscode
              ? 'bg-[var(--dsw-bg-active)]'
              : 'hover:bg-[var(--dsw-bg-hover)]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold">
              {p.name}{' '}
              <span className="font-mono text-[11px] text-[var(--dsw-label-tertiary)]">
                {p.thscode}
              </span>
            </span>
            <span className="text-[11px] text-[var(--dsw-brand-text)]">{p.tag}</span>
          </div>
          {p.thesis && (
            <div className="text-[11px] text-[var(--dsw-label-secondary)] mt-0.5 line-clamp-2">
              {p.thesis}
            </div>
          )}
        </div>
      ))}
    </div>
  </div>
);
