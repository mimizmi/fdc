import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BrainCircuit,
  Sparkles,
  Wand2,
  Send,
  Square,
  ChevronDown,
  ChevronRight,
  Wrench,
  Star,
  Calculator,
  Folder,
  FolderOpen,
  Blocks,
  Compass,
  Save,
  Download,
  Play,
  CheckCircle2,
  LayoutDashboard,
  Clock,
  Loader2,
} from 'lucide-react';
import type {
  AiChatMessage,
  AiCreatedExtensionArtifact,
  AiExecutedScreeningPayload,
  AiScreeningDeliverable,
  AiToolCallTrace,
  FdcSkillSummary,
  LlmRegistrySnapshot,
  WorkspaceFolder,
  WorkspaceSessionDetail,
} from '../../shared/types';
import { buildScreenerCsv, fmtNum, fmtSignedPct, priceColorClass } from '../utils/format';
import type { SettingsSectionId } from '../components/DshSettingsModal';
import { PinganInsightInline } from '../components/PinganInsight';
import { fillSkillCommand } from '../utils/skill-input';

interface Props {
  sessionId: string;
  workspace: WorkspaceFolder | undefined;
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  onOpenMathScreenerWithFormula: (formulaText: string) => void;
  onOpenExplorerWithCodes: (codes: string[], label: string) => void;
  onOpenPluginBoardTab: (pluginId: string, title?: string) => void;
  onOpenPluginsHub: () => void;
  onOpenAutomation: () => void;
  onOpenSettings: (section: SettingsSectionId) => void;
  onSessionUpdated: () => Promise<void>;
  onRefreshGlobalStats: () => Promise<void>;
  initialPrompt?: string | null;
  onConsumeInitialPrompt?: () => void;
}

export const WorkspaceSessionView: React.FC<Props> = ({
  sessionId,
  workspace,
  selectedStock,
  onSelectStock,
  onOpenMathScreenerWithFormula,
  onOpenExplorerWithCodes,
  onOpenPluginBoardTab,
  onOpenPluginsHub,
  onOpenAutomation,
  onOpenSettings,
  onSessionUpdated,
  onRefreshGlobalStats,
  initialPrompt,
  onConsumeInitialPrompt,
}) => {
  const [session, setSession] = useState<WorkspaceSessionDetail | null>(null);
  const [messages, setMessages] = useState<AiChatMessage[]>([]);
  const [skills, setSkills] = useState<FdcSkillSummary[]>([]);
  const [llmSnap, setLlmSnap] = useState<LlmRegistrySnapshot | null>(null);

  const [inputText, setInputText] = useState('');
  const [creatorMode, setCreatorMode] = useState(false);
  const [showSlashPopup, setShowSlashPopup] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [liveReasoning, setLiveReasoning] = useState('');
  const [liveContent, setLiveContent] = useState('');
  const [liveTraces, setLiveTraces] = useState<AiToolCallTrace[]>([]);
  const [liveDeliverable, setLiveDeliverable] = useState<AiScreeningDeliverable | null>(null);
  const [liveExecutedScreening, setLiveExecutedScreening] =
    useState<AiExecutedScreeningPayload | null>(null);
  const [liveExtensions, setLiveExtensions] = useState<AiCreatedExtensionArtifact[]>([]);
  const [liveSkill, setLiveSkill] = useState<string | undefined>(undefined);
  const [expandedReasonings, setExpandedReasonings] = useState<Record<string, boolean>>({});
  const [banner, setBanner] = useState<string | null>(null);

  const endRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesRef = useRef<AiChatMessage[]>([]);
  messagesRef.current = messages;

  const refreshSkillsCatalog = useCallback(() => {
    window.fdc.listSkills().then((r) => setSkills(r.skills.filter((s) => s.enabled)));
  }, []);

  useEffect(() => {
    window.fdc.getWorkspaceSession(sessionId).then((detail) => {
      if (detail) {
        setSession(detail);
        setMessages(detail.messages || []);
      }
    });
    refreshSkillsCatalog();
    window.fdc.getLlmRegistry().then(setLlmSnap);

    const unsubExt = window.fdc.onExtensionsChanged(() => {
      refreshSkillsCatalog();
    });
    return unsubExt;
  }, [sessionId, refreshSkillsCatalog]);

  useEffect(() => {
    const unsub = window.fdc.onAiStream((evt) => {
      if (evt.sessionId !== sessionId) return;

      if (evt.type === 'start') {
        setStreaming(true);
        setLiveReasoning('');
        setLiveContent('');
        setLiveTraces([]);
        setLiveDeliverable(null);
        setLiveExecutedScreening(null);
        setLiveExtensions([]);
        setLiveSkill(evt.activeSkill);
      } else if (evt.type === 'reasoning-delta') {
        setLiveReasoning((p) => p + evt.delta);
      } else if (evt.type === 'content-delta') {
        setLiveContent((p) => p + evt.delta);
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
      } else if (evt.type === 'executed-screening') {
        setLiveExecutedScreening(evt.payload);
      } else if (evt.type === 'extension-created') {
        setLiveExtensions((prev) => {
          const filtered = prev.filter(
            (x) => !(x.kind === evt.artifact.kind && x.id === evt.artifact.id),
          );
          return [...filtered, evt.artifact];
        });
      } else if (evt.type === 'done') {
        setStreaming(false);
        const nextMsgs = [...messagesRef.current, evt.message];
        setMessages(nextMsgs);
        setLiveReasoning('');
        setLiveContent('');
        setLiveTraces([]);
        setLiveDeliverable(null);
        setLiveExecutedScreening(null);
        setLiveExtensions([]);
        void window.fdc
          .saveWorkspaceSessionMessages(sessionId, nextMsgs, selectedStock)
          .then((r) => {
            setSession(r.session);
            void onSessionUpdated();
          });
      } else if (evt.type === 'error') {
        setStreaming(false);
      }
    });
    return unsub;
  }, [sessionId, selectedStock, onSessionUpdated]);

  useEffect(() => {
    if (initialPrompt && session) {
      const p = initialPrompt;
      onConsumeInitialPrompt?.();
      if (p.trim().startsWith('/creator')) {
        setCreatorMode(true);
      }
      if (p.endsWith(' ')) {
        setInputText(p);
      } else {
        void handleSend(p, p.trim().startsWith('/creator'));
      }
    }
  }, [initialPrompt, session]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [
    messages,
    liveReasoning,
    liveContent,
    liveTraces,
    liveDeliverable,
    liveExecutedScreening,
    liveExtensions,
  ]);

  const showToast = (text: string) => {
    setBanner(text);
    setTimeout(() => setBanner(null), 3600);
  };

  /** Picking a skill only prepares the composer; the user reviews, completes and sends it. */
  const handlePickSkill = (slashCommand: string, example = '') => {
    setCreatorMode(slashCommand === '/creator');
    setInputText((prev) => fillSkillCommand(prev, slashCommand, example));
    setShowSlashPopup(false);
    requestAnimationFrame(() => {
      const el = composerRef.current;
      el?.focus();
      el?.setSelectionRange(el.value.length, el.value.length);
    });
  };

  const handleSend = async (explicitText?: string, forceCreator?: boolean) => {
    const text = (explicitText ?? inputText).trim();
    if (!text || streaming) return;
    setInputText('');
    setShowSlashPopup(false);

    const userMsg: AiChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: Date.now(),
    };
    const prior = messagesRef.current;
    const withUser = [...prior, userMsg];
    setMessages(withUser);
    await window.fdc.saveWorkspaceSessionMessages(sessionId, withUser, selectedStock);
    await onSessionUpdated();

    try {
      await window.fdc.runAiChatTurn(
        prior.map((m) => ({ role: m.role, content: m.content })),
        text,
        selectedStock,
        {
          sessionId,
          workspace: workspace
            ? { name: workspace.name, folderPath: workspace.folderPath }
            : undefined,
          creatorMode: forceCreator ?? creatorMode,
        },
      );
    } catch (err) {
      // Only append standalone error bubble if `done` did not already persist a partial turn
      if (messagesRef.current.length === withUser.length) {
        const errMsg: AiChatMessage = {
          id: `err-${Date.now()}`,
          role: 'assistant',
          content: '',
          error: err instanceof Error ? err.message : String(err),
          createdAt: Date.now(),
        };
        const withErr = [...withUser, errMsg];
        setMessages(withErr);
        await window.fdc.saveWorkspaceSessionMessages(sessionId, withErr, selectedStock);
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

  const handleBatchWatchlist = async (codes: string[]) => {
    if (!codes.length) return;
    await window.fdc.batchWatchlist(codes);
    await onRefreshGlobalStats();
    showToast(`已将 ${codes.length} 只精选股票加入自选股池`);
  };

  const handleSaveAsMathModel = async (
    title: string,
    filterFormula?: string,
    scoreFormula?: string,
  ) => {
    if (!filterFormula && !scoreFormula) return;
    const cleanName = title.replace(/（.*?）|\(.*?\)/g, '').trim() || 'AI 生成量化模型';
    const { saved } = await window.fdc.saveMathModel({
      name: cleanName.slice(0, 28),
      description: '由工作区 AI 投研会话实测并一键固化的无 AI 数学模型',
      category: 'custom',
      request: {
        mode: 'hybrid',
        logic: 'AND',
        conditions: [],
        filterFormula: filterFormula || '',
        scoreFormula: scoreFormula || '',
        sortBy: scoreFormula ? 'model_score' : 'roe',
        sortOrder: 'DESC',
        limit: 100,
      },
    });
    showToast(`已固化保存为无 AI 数学模型「${saved.name}」，可随时离线秒级复用`);
  };

  const handleExportDeliverableCsv = async (
    deliverable: AiScreeningDeliverable,
    executed?: AiExecutedScreeningPayload,
  ) => {
    if (executed && executed.rows.length > 0) {
      const out = await window.fdc.exportCsv(
        buildScreenerCsv(executed.rows),
        `fdc-ai-screening-${Date.now()}.csv`,
      );
      if (out.saved) showToast(`已导出 ${executed.rows.length} 只实测命中股票至 ${out.filePath}`);
      return;
    }
    const lines = [
      '代码,名称,标签,评级,核心逻辑,风险提示',
      ...deliverable.picks.map((p) =>
        [p.thscode, p.name, p.tag, p.conviction, p.thesis, p.riskNote]
          .map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`)
          .join(','),
      ),
    ];
    const out = await window.fdc.exportCsv(
      lines.join('\n'),
      `fdc-ai-picks-${Date.now()}.csv`,
    );
    if (out.saved) showToast(`已导出 ${deliverable.picks.length} 只精选股票至 ${out.filePath}`);
  };

  const currentRouteValue = llmSnap
    ? `${llmSnap.activeProviderId}::${llmSnap.activeModel}`
    : '';

  return (
    <div className="h-full flex flex-col overflow-hidden bg-[var(--dsw-bg-base)]">
      {/* Workspace Session Context Sub-header */}
      <div className="px-5 py-2 border-b border-[var(--dsw-border)] flex items-center justify-between text-xs text-[var(--dsw-label-secondary)] shrink-0 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Folder size={13} className="text-[var(--dsw-brand)] shrink-0" />
          <span className="font-medium text-[var(--dsw-label-primary)] shrink-0">
            {workspace?.name || '默认工作区'}
          </span>
          <span className="text-[var(--dsw-label-tertiary)]">/</span>
          <span className="truncate">{session?.title || '新投研会话'}</span>
          {banner && (
            <span className="ml-2 px-2.5 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] inline-flex items-center gap-1 shrink-0">
              <CheckCircle2 size={12} />
              <span>{banner}</span>
            </span>
          )}
        </div>

        {workspace && (
          <button
            onClick={() => window.fdc.openFolder(workspace.folderPath)}
            className="text-[11.5px] text-[var(--dsw-label-tertiary)] hover:text-[var(--dsw-label-primary)] flex items-center gap-1 cursor-pointer shrink-0"
            title={workspace.folderPath}
          >
            <FolderOpen size={12} />
            <span>打开工作目录</span>
          </button>
        )}
      </div>

      {/* Conversation Stream */}
      <div className="flex-1 overflow-y-auto px-6 py-6 space-y-5">
        {messages.length === 0 && !streaming && (
          <div className="max-w-3xl mx-auto py-6 space-y-6">
            <div className="text-center space-y-2">
              <div className="inline-flex items-center justify-center w-11 h-11 rounded-2xl bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand)]">
                <BrainCircuit size={24} />
              </div>
              <h2 className="text-lg font-semibold">
                {workspace ? `「${workspace.name}」投研与扩展创造台` : '新建 AI 投研与扩展创造会话'}
              </h2>
              <p className="text-xs text-[var(--dsw-label-secondary)] max-w-xl mx-auto">
                复刻 DeepSeek Harness：既支持调用本地 DuckDB 执行<strong>实盘零幻觉选股并一键推入工作台落地使用</strong>，也支持直接用<strong>自然语言构建并热安装新的 <code className="font-mono text-[var(--dsw-brand-text)]">SKILL.md</code> 技能与带专属看板的 <code className="font-mono text-purple-400">Plugin</code> 插件</strong>。
              </p>
            </div>

            {/* Natural-Language Creator Starter Banner Cards */}
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => {
                  setCreatorMode(true);
                  setInputText(
                    '/creator 帮我构建一个「高股息现金奶牛低波选股」Skill（要求 PE<18、ROE>=12%、净利现金含量>=100%、20日波动率<=35%），实测通过后热安装',
                  );
                }}
                className="text-left p-3.5 rounded-xl border border-purple-500/35 bg-purple-500/8 hover:border-purple-400 hover:bg-purple-500/14 transition cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-xs text-purple-300 flex items-center gap-1.5">
                    <Sparkles size={13} />
                    <span>自然语言构建新选股 Skill</span>
                  </span>
                  <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300">
                    Creator
                  </span>
                </div>
                <p className="text-xs text-[var(--dsw-label-secondary)] mt-1.5">
                  自动在 DuckDB 试跑校验公式语法与命中率，一键写入本地 SKILL.md 并注册 /斜杠指令。
                </p>
              </button>

              <button
                onClick={() => {
                  setCreatorMode(true);
                  setInputText(
                    '/creator 帮我开发一个「现金流质量与研发强度监控」插件，包含 AI 查询工具和一个独立可视化看板标签页（展示 ROE>12% 且净利现金含量>95% 的股票排行）',
                  );
                }}
                className="text-left p-3.5 rounded-xl border border-sky-500/35 bg-sky-500/8 hover:border-sky-400 hover:bg-sky-500/14 transition cursor-pointer group"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-xs text-sky-300 flex items-center gap-1.5">
                    <Blocks size={13} />
                    <span>自然语言构建 Plugin 插件与专属看板</span>
                  </span>
                  <span className="font-mono text-[10.5px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300">
                    热挂载 UI+Tool
                  </span>
                </div>
                <p className="text-xs text-[var(--dsw-label-secondary)] mt-1.5">
                  一句话生成新 AI 工具与居中多标签可视化监控看板，即装即用无需重启。
                </p>
              </button>
            </div>

            {/* Active Skills Grid */}
            <div className="space-y-2">
              <div className="text-[11.5px] font-medium text-[var(--dsw-label-tertiary)] px-0.5">
                已安装渐进式投研 Skills（点击填入输入框）：
              </div>
              <div className="grid grid-cols-2 gap-3">
                {skills
                  .filter((sk) => sk.name !== 'dsh-extension-creator')
                  .map((sk) => (
                    <button
                      key={sk.name}
                      onClick={() => handlePickSkill(sk.slashCommand)}
                      className="text-left p-3.5 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] hover:border-[var(--dsw-brand)] hover:bg-[var(--dsw-bg-hover)] transition cursor-pointer group"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-xs group-hover:text-[var(--dsw-brand-text)] truncate">
                          {sk.title}
                        </span>
                        <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] shrink-0">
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
          </div>
        )}

        {messages.map((msg) => (
          <div key={msg.id} className="max-w-4xl mx-auto">
            {msg.role === 'user' ? (
              <div className="flex justify-end">
                <div className="max-w-[78%] px-4 py-2.5 rounded-2xl bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-primary)] text-[13px] whitespace-pre-wrap">
                  {msg.content}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-2 flex-wrap">
                  {msg.providerLabel && (
                    <span className="text-[11px] text-[var(--dsw-label-tertiary)] font-mono">
                      {msg.providerLabel}
                    </span>
                  )}
                  {msg.activeSkill && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                      <Wand2 size={11} />
                      <span>{msg.activeSkill}</span>
                    </span>
                  )}
                </div>

                {msg.reasoning && (
                  <div className="rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] overflow-hidden">
                    <button
                      onClick={() =>
                        setExpandedReasonings((p) => ({ ...p, [msg.id]: !p[msg.id] }))
                      }
                      className="w-full px-3.5 py-2 flex items-center justify-between text-xs text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2 font-medium">
                        <BrainCircuit size={13} className="text-[var(--dsw-brand)]" />
                        <span>深度思考过程</span>
                      </span>
                      {expandedReasonings[msg.id] ? (
                        <ChevronDown size={13} />
                      ) : (
                        <ChevronRight size={13} />
                      )}
                    </button>
                    {expandedReasonings[msg.id] && (
                      <div className="px-3.5 pb-3 pt-1.5 text-xs text-[var(--dsw-label-secondary)] whitespace-pre-wrap border-t border-[var(--dsw-border)] leading-relaxed">
                        {msg.reasoning}
                      </div>
                    )}
                  </div>
                )}

                {/* Expandable Tool Execution Traces */}
                {msg.toolTraces && msg.toolTraces.length > 0 && (
                  <ExpandableToolTraceList traces={msg.toolTraces} />
                )}

                {/* Newly Built Skills / Plugins Hot-Mounted Artifacts */}
                {msg.createdExtensions && msg.createdExtensions.length > 0 && (
                  <div className="space-y-2.5">
                    {msg.createdExtensions.map((ext) => (
                      <CreatedExtensionCard
                        key={`${ext.kind}-${ext.id}`}
                        artifact={ext}
                        onUseSkill={handlePickSkill}
                        onOpenAutomation={onOpenAutomation}
                        onOpenPluginBoard={onOpenPluginBoardTab}
                        onOpenPluginsHub={onOpenPluginsHub}
                      />
                    ))}
                  </div>
                )}

                {/* Stock Screening Deliverable Card with Workbench Landing Actions */}
                {msg.deliverable && (
                  <SessionDeliverableCard
                    deliverable={msg.deliverable}
                    executed={msg.executedScreening}
                    selectedStock={selectedStock}
                    onSelectStock={onSelectStock}
                    onBatchWatchlist={handleBatchWatchlist}
                    onImportFormula={(filterF, scoreF) =>
                      onOpenMathScreenerWithFormula(
                        scoreF ? `${filterF} | ${scoreF}` : filterF,
                      )
                    }
                    onOpenInExplorer={(codes, title) => onOpenExplorerWithCodes(codes, title)}
                    onSaveAsMathModel={handleSaveAsMathModel}
                    onExportCsv={() =>
                      void handleExportDeliverableCsv(msg.deliverable!, msg.executedScreening)
                    }
                  />
                )}

                {msg.content && (
                  <div className="p-4 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] text-[13px] leading-relaxed whitespace-pre-wrap">
                    {msg.content}
                  </div>
                )}

                {msg.error && (
                  <div className="p-3.5 rounded-xl border border-red-500/30 bg-red-500/10 text-xs text-red-400 flex items-center justify-between gap-3">
                    <span>{msg.error}</span>
                    <button
                      className="dsh-btn !h-7 shrink-0"
                      onClick={() => onOpenSettings('models')}
                    >
                      打开模型与账号设置
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

        {/* Live Streaming Turn */}
        {streaming && (
          <div className="max-w-4xl mx-auto space-y-3">
            {liveSkill && (
              <div className="inline-flex items-center gap-1.5 text-[11px] px-2.5 py-0.5 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                <Wand2 size={11} />
                <span>正在执行技能: {liveSkill}</span>
              </div>
            )}
            {liveReasoning && (
              <div className="rounded-xl border border-[var(--dsw-brand)]/40 bg-[var(--dsw-bg-layer-2)] p-3.5 space-y-1.5">
                <div className="text-xs font-medium text-[var(--dsw-brand-text)] flex items-center gap-2">
                  <BrainCircuit size={13} className="animate-pulse" />
                  <span>正在深度思考...</span>
                </div>
                <div className="text-xs text-[var(--dsw-label-secondary)] whitespace-pre-wrap max-h-48 overflow-y-auto">
                  {liveReasoning}
                </div>
              </div>
            )}
            {liveTraces.length > 0 && <ExpandableToolTraceList traces={liveTraces} />}

            {liveExtensions.length > 0 && (
              <div className="space-y-2.5">
                {liveExtensions.map((ext) => (
                  <CreatedExtensionCard
                    key={`${ext.kind}-${ext.id}`}
                    artifact={ext}
                    onUseSkill={handlePickSkill}
                    onOpenAutomation={onOpenAutomation}
                    onOpenPluginBoard={onOpenPluginBoardTab}
                    onOpenPluginsHub={onOpenPluginsHub}
                  />
                ))}
              </div>
            )}

            {liveDeliverable ? (
              <SessionDeliverableCard
                deliverable={liveDeliverable}
                executed={liveExecutedScreening ?? undefined}
                selectedStock={selectedStock}
                onSelectStock={onSelectStock}
                onBatchWatchlist={handleBatchWatchlist}
                onImportFormula={(filterF, scoreF) =>
                  onOpenMathScreenerWithFormula(scoreF ? `${filterF} | ${scoreF}` : filterF)
                }
                onOpenInExplorer={(codes, title) => onOpenExplorerWithCodes(codes, title)}
                onSaveAsMathModel={handleSaveAsMathModel}
                onExportCsv={() =>
                  void handleExportDeliverableCsv(
                    liveDeliverable,
                    liveExecutedScreening ?? undefined,
                  )
                }
              />
            ) : (
              liveExecutedScreening &&
              liveExecutedScreening.rows.length > 0 && (
                <div className="px-3.5 py-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 text-xs flex items-center justify-between gap-3">
                  <span className="text-emerald-300">
                    ✓ 已在本地 DuckDB 实测命中{' '}
                    <strong>{liveExecutedScreening.totalMatched}</strong> 只股票，正在整理解析...
                  </span>
                  <button
                    onClick={() =>
                      onOpenExplorerWithCodes(
                        liveExecutedScreening.rows.map((r) => r.thscode),
                        'AI 实时筛选池',
                      )
                    }
                    className="dsh-btn !h-7 !text-xs"
                  >
                    <Compass size={12} />
                    <span>抢先在市场观察打开</span>
                  </button>
                </div>
              )
            )}

            {liveContent && (
              <div className="p-4 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] text-[13px] leading-relaxed whitespace-pre-wrap">
                {liveContent}
              </div>
            )}
          </div>
        )}

        <div ref={endRef} />
      </div>

      {/* Bottom DSH Composer with Multi-Provider Selector, Creator Mode Toggle & /Skill Trigger */}
      <div className="p-4 border-t border-[var(--dsw-border)] bg-[var(--dsw-bg-base)]">
        <div className="max-w-4xl mx-auto relative">
          {showSlashPopup && skills.length > 0 && (
            <div className="absolute bottom-full mb-2 left-0 w-96 max-h-72 overflow-y-auto rounded-xl border border-[var(--dsw-border-strong)] bg-[var(--dsw-bg-elevated)] shadow-2xl p-1.5 z-20">
              <div className="px-2.5 py-1 text-[11px] text-[var(--dsw-label-tertiary)]">
                选择渐进式投研或扩展构建 Skill
              </div>
              {skills.map((sk) => (
                <button
                  key={sk.name}
                  onClick={() => handlePickSkill(sk.slashCommand)}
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

          <div
            className={`rounded-2xl border bg-[var(--dsw-bg-layer-2)] p-2.5 transition ${
              creatorMode
                ? 'border-purple-500/65 focus-within:border-purple-400'
                : 'border-[var(--dsw-border-strong)] focus-within:border-[var(--dsw-brand)]'
            }`}
          >
            <textarea
              ref={composerRef}
              rows={2}
              value={inputText}
              onChange={(e) => {
                const v = e.target.value;
                setInputText(v);
                setShowSlashPopup(v === '/' || (v.startsWith('/') && !v.includes(' ')));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={
                creatorMode
                  ? '【✨ 创造模式已开启】用自然语言描述你想构建的选股 Skill 或带看板的 Plugin 插件（AI 将自动实测公式并热安装）...'
                  : '输入 / 触发投研技能，直接描述选股需求，或开启下方「创造 Skill/插件」用自然语言扩展功能...'
              }
              className="w-full bg-transparent resize-none outline-none text-[13px] px-1.5 py-1 field-sizing-content min-h-12 max-h-48"
            />

            <div className="flex items-center justify-between pt-1.5 px-1 gap-2 flex-wrap">
              <div className="flex items-center gap-2 flex-wrap">
                {/* Multi-Provider Model Selector */}
                <select
                  value={currentRouteValue}
                  onChange={(e) => handleRouteChange(e.target.value)}
                  className="h-7 px-2.5 rounded-full text-xs border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] text-[var(--dsw-label-primary)] outline-none cursor-pointer max-w-[230px]"
                >
                  {(llmSnap?.selectableModels ?? []).map((opt) => (
                    <option key={opt.routeId} value={opt.routeId}>
                      {opt.usable ? '● ' : '○ '}
                      {opt.providerName} · {opt.modelId}
                    </option>
                  ))}
                </select>

                <button
                  onClick={handleToggleThinking}
                  className={`h-7 px-2.5 rounded-full text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer border transition ${
                    llmSnap?.thinkingEnabled
                      ? 'bg-[var(--dsw-brand-soft)] border-[var(--dsw-brand)] text-[var(--dsw-brand-text)]'
                      : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)]'
                  }`}
                >
                  <BrainCircuit size={12} />
                  <span>深度思考</span>
                </button>

                <button
                  onClick={() => setCreatorMode((v) => !v)}
                  className={`h-7 px-2.5 rounded-full text-[11.5px] font-medium flex items-center gap-1.5 cursor-pointer border transition ${
                    creatorMode
                      ? 'bg-purple-500/20 border-purple-400 text-purple-300'
                      : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)]'
                  }`}
                  title="开启后，AI 将按 DeepSeek Harness Creator 规程把你的自然语言需求构建为持久化 SKILL.md 或热挂载 Plugin 插件"
                >
                  <Sparkles size={12} />
                  <span>创造 Skill/插件</span>
                </button>

                <button
                  onClick={() => setShowSlashPopup((v) => !v)}
                  className="h-7 px-2.5 rounded-full text-[11.5px] border border-[var(--dsw-border)] text-[var(--dsw-label-secondary)] hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
                >
                  / Skills ({skills.length})
                </button>

                {selectedStock && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] font-mono">
                    焦点: {selectedStock}
                  </span>
                )}
              </div>

              {streaming ? (
                <button
                  onClick={() => window.fdc.abortAiChat()}
                  className="dsh-btn !h-8 !px-3 !bg-red-500 !border-red-500 !text-white"
                >
                  <Square size={12} />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  onClick={() => void handleSend()}
                  disabled={!inputText.trim()}
                  className="dsh-btn dsh-btn-primary !h-8 !px-3.5 !rounded-xl"
                >
                  <Send size={13} />
                  <span>{creatorMode ? '开始构建' : '发送'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export const ExpandableToolTraceList: React.FC<{ traces: AiToolCallTrace[] }> = ({ traces }) => {
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({});
  return (
    <div className="space-y-1.5">
      {traces.map((t) => {
        const open = Boolean(openMap[t.id]);
        const hasDetail = Boolean(t.rawPreviewJson || t.argsPreview);
        return (
          <div
            key={t.id}
            className="rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)] overflow-hidden text-[11.5px]"
          >
            <button
              type="button"
              onClick={() => {
                if (hasDetail) setOpenMap((p) => ({ ...p, [t.id]: !p[t.id] }));
              }}
              className="w-full px-3 py-1.5 flex items-center justify-between gap-3 text-left hover:bg-[var(--dsw-bg-hover)] cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Wrench
                  size={12}
                  className={
                    t.status === 'running'
                      ? 'text-[var(--dsw-brand)] animate-spin shrink-0'
                      : t.status === 'error'
                        ? 'text-red-500 shrink-0'
                        : 'text-emerald-500 shrink-0'
                  }
                />
                <span className="font-mono text-[var(--dsw-brand-text)] shrink-0">
                  {t.toolName}
                </span>
                <span className="text-[var(--dsw-label-secondary)] truncate">
                  {t.resultSummary || t.argsPreview}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {t.durationMs !== undefined && (
                  <span className="text-[10.5px] text-[var(--dsw-label-tertiary)] tabular-nums">
                    {t.durationMs} ms
                  </span>
                )}
                {hasDetail &&
                  (open ? (
                    <ChevronDown size={12} className="text-[var(--dsw-label-tertiary)]" />
                  ) : (
                    <ChevronRight size={12} className="text-[var(--dsw-label-tertiary)]" />
                  ))}
              </div>
            </button>
            {open && (
              <div className="px-3 py-2 border-t border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] space-y-1.5 font-mono text-[11px]">
                {t.argsPreview && (
                  <div className="text-[var(--dsw-label-tertiary)] break-all">
                    <span className="text-[var(--dsw-label-secondary)] font-semibold">调用参数: </span>
                    {t.argsPreview}
                  </div>
                )}
                {t.rawPreviewJson && (
                  <pre className="text-[var(--dsw-label-secondary)] whitespace-pre-wrap break-all max-h-56 overflow-y-auto">
                    {t.rawPreviewJson}
                  </pre>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

export const CreatedExtensionCard: React.FC<{
  artifact: AiCreatedExtensionArtifact;
  onUseSkill: (slashCommand: string) => void;
  onOpenPluginBoard: (pluginId: string, title?: string) => void;
  onOpenPluginsHub: () => void;
  onOpenAutomation: () => void;
}> = ({ artifact, onUseSkill, onOpenPluginBoard, onOpenPluginsHub, onOpenAutomation }) => {
  if (artifact.kind === 'automation') {
    return <CreatedAutomationCard artifact={artifact} onOpenAutomation={onOpenAutomation} />;
  }
  const isPlugin = artifact.kind === 'plugin';
  return (
    <div
      className={`rounded-xl border p-4 space-y-2.5 ${
        isPlugin
          ? 'border-purple-500/45 bg-purple-500/10'
          : 'border-emerald-500/45 bg-emerald-500/10'
      }`}
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap">
            {isPlugin ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-purple-500/25 text-purple-300 text-[11px] font-semibold">
                <Blocks size={12} />
                <span>已热挂载新 Plugin 插件</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/25 text-emerald-300 text-[11px] font-semibold">
                <Wand2 size={12} />
                <span>已热安装新 SKILL.md 技能</span>
              </span>
            )}
            <span className="text-sm font-bold text-[var(--dsw-label-primary)]">
              {artifact.title}
            </span>
            <span className="font-mono text-xs text-[var(--dsw-label-secondary)]">
              {artifact.slashCommand || artifact.id}
            </span>
          </div>
          <p className="text-xs text-[var(--dsw-label-secondary)]">{artifact.description}</p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {!isPlugin && artifact.slashCommand && (
            <button
              onClick={() => onUseSkill(artifact.slashCommand!)}
              className="dsh-btn dsh-btn-primary !h-7 !text-xs"
            >
              <Play size={12} />
              <span>填入输入框 {artifact.slashCommand}</span>
            </button>
          )}
          {isPlugin && artifact.hasBoard && (
            <button
              onClick={() => onOpenPluginBoard(artifact.id, artifact.title)}
              className="dsh-btn dsh-btn-primary !h-7 !text-xs"
            >
              <LayoutDashboard size={12} />
              <span>打开插件专属看板标签页</span>
            </button>
          )}
          <button onClick={onOpenPluginsHub} className="dsh-btn !h-7 !text-xs">
            <span>在插件与 Skills 中心查看</span>
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-[var(--dsw-label-tertiary)] pt-1 border-t border-[var(--dsw-border)]">
        <span>
          {artifact.dryRunSummary && (
            <strong className="text-emerald-400 mr-2">✓ {artifact.dryRunSummary}</strong>
          )}
          {artifact.toolNames && artifact.toolNames.length > 0 && (
            <span className="font-mono">注册工具: {artifact.toolNames.join(', ')}</span>
          )}
        </span>
        <span className="font-mono truncate max-w-md" title={artifact.filePath}>
          {artifact.filePath}
        </span>
      </div>
    </div>
  );
};

const CreatedAutomationCard: React.FC<{
  artifact: AiCreatedExtensionArtifact;
  onOpenAutomation: () => void;
}> = ({ artifact, onOpenAutomation }) => {
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);

  const runNow = async () => {
    setRunning(true);
    setOutcome(null);
    try {
      const tasks = await window.fdc.runAutomationTaskNow(artifact.id);
      const task = tasks.find((t) => t.id === artifact.id);
      setOutcome({ ok: task?.lastRunStatus === 'success', text: task?.lastRunSummary ?? '运行结束' });
    } catch (err) {
      setOutcome({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="rounded-xl border border-[var(--dsw-brand)]/45 bg-[var(--dsw-brand-soft)] p-4 space-y-2 text-xs">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <Clock size={13} className="text-[var(--dsw-brand)]" />
            <span className="text-sm font-bold">{artifact.title}</span>
            <span className="text-[var(--dsw-label-secondary)]">
              {artifact.scheduleSummary} · {artifact.stepCount ?? 0} 个步骤
            </span>
          </div>
          <p className="text-[var(--dsw-label-secondary)]">{artifact.description}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="dsh-btn dsh-btn-primary !h-7 !text-xs"
            disabled={running}
            onClick={() => void runNow()}
          >
            {running ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
            <span>{running ? '运行中...' : '立即运行'}</span>
          </button>
          <button className="dsh-btn !h-7 !text-xs" onClick={onOpenAutomation}>
            在自动化任务中编辑
          </button>
        </div>
      </div>
      {(outcome || artifact.dryRunSummary) && (
        <p className={outcome && !outcome.ok ? 'text-red-500' : 'text-[var(--dsw-label-secondary)]'}>
          {outcome ? outcome.text : `试跑：${artifact.dryRunSummary}`}
        </p>
      )}
    </div>
  );
};

const SessionDeliverableCard: React.FC<{
  deliverable: AiScreeningDeliverable;
  executed?: AiExecutedScreeningPayload;
  selectedStock: string | null;
  onSelectStock: (thscode: string) => void;
  onBatchWatchlist: (codes: string[]) => void;
  onImportFormula: (filterFormula: string, scoreFormula?: string) => void;
  onOpenInExplorer: (codes: string[], label: string) => void;
  onSaveAsMathModel: (title: string, filterFormula?: string, scoreFormula?: string) => void;
  onExportCsv: () => void;
}> = ({
  deliverable,
  executed,
  selectedStock,
  onSelectStock,
  onBatchWatchlist,
  onImportFormula,
  onOpenInExplorer,
  onSaveAsMathModel,
  onExportCsv,
}) => {
  const allCodes =
    executed && executed.rows.length > 0
      ? executed.rows.map((r) => r.thscode)
      : deliverable.picks.map((p) => p.thscode);

  const filterFormula = deliverable.generatedFormula || executed?.filterFormula || '';
  const scoreFormula = deliverable.scoreFormula || executed?.scoreFormula || '';

  return (
    <div className="rounded-xl border border-[var(--dsw-brand)]/45 bg-[var(--dsw-bg-layer-2)] overflow-hidden shadow-xs">
      <div className="px-4 py-3 bg-[var(--dsw-brand-soft)]/50 border-b border-[var(--dsw-border)] space-y-2.5">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Sparkles size={14} className="text-[var(--dsw-brand)]" />
              <h3 className="text-sm font-semibold">{deliverable.title}</h3>
              <span className="dsh-badge bg-[var(--dsw-brand)] text-white">
                {deliverable.picks.length} 只精选展示
                {deliverable.totalMatched && deliverable.totalMatched > deliverable.picks.length
                  ? ` / 全池命中 ${deliverable.totalMatched} 只`
                  : ''}
              </span>
            </div>
            <p className="text-xs text-[var(--dsw-label-secondary)] mt-1">
              {deliverable.methodology}
            </p>
          </div>
        </div>

        {/* Actionable Workbench Landing Toolbar */}
        <div className="flex items-center gap-2 flex-wrap pt-1">
          {allCodes.length > 0 && (
            <button
              className="dsh-btn dsh-btn-primary !h-7 !text-xs"
              onClick={() => onOpenInExplorer(allCodes, deliverable.title)}
              title="新建市场观察与研究标签页，直接聚焦展示这批命中标的的四大财务视角数据"
            >
              <Compass size={12} />
              <span>推入市场观察标签页 ({allCodes.length})</span>
            </button>
          )}

          {(filterFormula || scoreFormula) && (
            <>
              <button
                className="dsh-btn !h-7 !text-xs"
                onClick={() => onImportFormula(filterFormula, scoreFormula)}
                title="带入过滤与打分公式打开选股工作台继续微调参数"
              >
                <Calculator size={12} />
                <span>导入选股工作台调优</span>
              </button>
              <button
                className="dsh-btn !h-7 !text-xs"
                onClick={() => onSaveAsMathModel(deliverable.title, filterFormula, scoreFormula)}
                title="直接保存为无 AI 数学模型预设，后续无需消耗 Token 秒级复用"
              >
                <Save size={12} />
                <span>固化为数学模型</span>
              </button>
            </>
          )}

          <button
            className="dsh-btn !h-7 !text-xs"
            onClick={() => onBatchWatchlist(allCodes)}
          >
            <Star size={12} />
            <span>全加自选</span>
          </button>

          <button className="dsh-btn !h-7 !text-xs" onClick={onExportCsv}>
            <Download size={12} />
            <span>导出 CSV</span>
          </button>
        </div>
      </div>

      <div className="divide-y divide-[var(--dsw-border)]">
        {deliverable.picks.map((pick) => {
          const snap = pick.metricsSnapshot;
          return (
            <div
              key={pick.thscode}
              onClick={() => onSelectStock(pick.thscode)}
              className={`p-3.5 cursor-pointer transition ${
                selectedStock === pick.thscode
                  ? 'bg-[var(--dsw-bg-active)]'
                  : 'hover:bg-[var(--dsw-bg-hover)]'
              }`}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-sm">{pick.name}</span>
                  <span className="font-mono text-xs text-[var(--dsw-label-tertiary)]">
                    {pick.thscode}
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
              {pick.thesis && (
                <div className="mt-1.5 text-xs leading-relaxed">
                  <strong>核心逻辑：</strong>
                  {pick.thesis}
                </div>
              )}
              {pick.riskNote && (
                <div className="mt-1 text-[11.5px] text-[var(--dsw-label-tertiary)]">
                  <strong>风险跟踪：</strong>
                  {pick.riskNote}
                </div>
              )}
              <PinganInsightInline thscode={pick.thscode} />
            </div>
          );
        })}
      </div>
    </div>
  );
};
