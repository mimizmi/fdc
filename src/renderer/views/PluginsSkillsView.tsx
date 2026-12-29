import React, { useCallback, useEffect, useState } from 'react';
import {
  Blocks,
  Wand2,
  FolderOpen,
  Plus,
  Save,
  Trash2,
  Play,
  Wrench,
  CheckCircle2,
  Sparkles,
  LayoutDashboard,
} from 'lucide-react';
import type {
  FdcPluginManifest,
  FdcSkillDetail,
  FdcSkillSummary,
} from '../../shared/types';

interface Props {
  onLaunchSkillInAi: (slashCommand: string) => void;
  onBuildWithAiCreator: (naturalLanguageSpec: string) => void;
  onOpenPluginBoardTab: (pluginId: string, title?: string) => void;
}

export const PluginsSkillsView: React.FC<Props> = ({
  onLaunchSkillInAi,
  onBuildWithAiCreator,
  onOpenPluginBoardTab,
}) => {
  const [subTab, setSubTab] = useState<'skills' | 'plugins'>('skills');
  const [plugins, setPlugins] = useState<FdcPluginManifest[]>([]);
  const [pluginsDir, setPluginsDir] = useState('');
  const [skills, setSkills] = useState<FdcSkillSummary[]>([]);
  const [skillsDir, setSkillsDir] = useState('');
  const [selectedSkill, setSelectedSkill] = useState<FdcSkillDetail | null>(null);

  // Natural-language AI Creator quick prompt bar
  const [creatorPrompt, setCreatorPrompt] = useState('');
  const [toolTestOutputs, setToolTestOutputs] = useState<Record<string, string>>({});
  const [testingToolName, setTestingToolName] = useState<string | null>(null);

  // Skill editor fields
  const [editName, setEditName] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editSlash, setEditSlash] = useState('');
  const [editBody, setEditBody] = useState('');
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3600);
  };

  const handleSelectSkill = useCallback(async (name: string) => {
    const detail = await window.fdc.getSkill(name);
    if (!detail) return;
    setIsCreatingNew(false);
    setSelectedSkill(detail);
    setEditName(detail.name);
    setEditTitle(detail.title);
    setEditDesc(detail.description);
    setEditTags(detail.tags.join(', '));
    setEditSlash(detail.slashCommand);
    setEditBody(detail.markdownBody);
  }, []);

  const loadAll = useCallback(async () => {
    const [pRes, sRes] = await Promise.all([
      window.fdc.listPlugins(),
      window.fdc.listSkills(),
    ]);
    setPlugins(pRes.plugins);
    setPluginsDir(pRes.userPluginsDir);
    setSkills(sRes.skills);
    setSkillsDir(sRes.userSkillsDir);
    if (sRes.skills.length > 0) {
      setSelectedSkill((prev) => {
        if (!prev) {
          void handleSelectSkill(sRes.skills[0].name);
        }
        return prev;
      });
    }
  }, [handleSelectSkill]);

  useEffect(() => {
    void loadAll();
    const unsub = window.fdc.onExtensionsChanged(() => {
      void loadAll();
    });
    return unsub;
  }, [loadAll]);

  const handleStartCreateSkill = () => {
    setIsCreatingNew(true);
    setSelectedSkill(null);
    setEditName('my-dividend-value');
    setEditTitle('红利高股息低波动选股');
    setEditDesc('筛选低市净率、高现金流与低波动的稳健红利防御股票。');
    setEditTags('红利, 低波, 现金奶牛');
    setEditSlash('/dividend-value');
    setEditBody(`# 红利高股息低波动选股

## 第一步：使用确定性数学筛选器初筛
调用 \`run_math_screener\` 工具执行：
- \`filterFormula\`: \`pe_ttm > 0 and pe_ttm <= 16 and pb_mrq <= 2.5 and roe >= 12 and volatility_20d <= 35\`
- \`scoreFormula\`: \`40 * rank_pct(net_profit_cash_content) + 30 * (1 - rank_pct(pb_mrq)) + 30 * (1 - rank_pct(volatility_20d))\`

## 第二步：核查分红现金支出与负债
调用 \`inspect_stock_financials\` 查看现金流量表中的 \`pay_dividends_profits_interest_cash\` 与经营现金流覆盖率。

## 第三步：输出选股交付卡
调用 \`publish_screening_result\` 输出最终精选红利股池。`);
  };

  const handleSaveSkill = async () => {
    const res = await window.fdc.saveSkill({
      name: editName,
      title: editTitle,
      description: editDesc,
      tags: editTags.split(',').map((t) => t.trim()).filter(Boolean),
      slashCommand: editSlash,
      markdownBody: editBody,
    });
    setSkills(res.skills);
    setSelectedSkill(res.detail);
    setIsCreatingNew(false);
    showToast(`已保存 Skill「${res.detail.title}」至 ${res.detail.filePath}`);
  };

  const handleSubmitCreatorBar = () => {
    const spec = creatorPrompt.trim();
    if (!spec) return;
    setCreatorPrompt('');
    onBuildWithAiCreator(`/creator ${spec}`);
  };

  const handleDryRunTool = async (toolName: string) => {
    setTestingToolName(toolName);
    try {
      const res = await window.fdc.invokePluginTool(toolName, {});
      setToolTestOutputs((p) => ({
        ...p,
        [toolName]: JSON.stringify(res.output, null, 2).slice(0, 1600),
      }));
    } catch (err) {
      setToolTestOutputs((p) => ({
        ...p,
        [toolName]: `执行异常: ${err instanceof Error ? err.message : String(err)}`,
      }));
    } finally {
      setTestingToolName(null);
    }
  };

  return (
    <div className="h-full flex flex-col overflow-hidden p-5 gap-4">
      {/* Top Natural-Language AI Creator Banner (1:1 DSH Creator Experience) */}
      <div className="dsh-card p-3.5 border-purple-500/35 bg-purple-500/6 space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-purple-500/20 text-purple-300 font-semibold">
              <Sparkles size={12} />
              <span>DSH Creator · 自然语言造扩展</span>
            </span>
            <span className="text-[var(--dsw-label-secondary)]">
              直接用一句话描述你的投研方法或监控需求，AI 将在本地数仓实测验证并热安装为新的{' '}
              <code className="font-mono">SKILL.md</code> 或带专属看板标签页的 <code className="font-mono">Plugin</code>。
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[11px]">
            <button
              onClick={() =>
                setCreatorPrompt(
                  '帮我构建一个「GARP 低PEG成长龙头」选股 Skill（要求 PE>0且PE<=35、净利同比>=18%、ROE>=14%），实测通过后热安装',
                )
              }
              className="px-2 py-0.5 rounded bg-[var(--dsw-bg-layer-3)] hover:bg-[var(--dsw-bg-hover)] text-[var(--dsw-label-secondary)] cursor-pointer"
            >
              示例：构建选股 Skill
            </button>
            <button
              onClick={() =>
                setCreatorPrompt(
                  '帮我开发一个「现金奶牛与高研发监控」插件，包含 AI 查询工具和独立可视化看板标签页（展示 ROE>=12% 且净利现金含量>=100% 的标的排行）',
                )
              }
              className="px-2 py-0.5 rounded bg-[var(--dsw-bg-layer-3)] hover:bg-[var(--dsw-bg-hover)] text-[var(--dsw-label-secondary)] cursor-pointer"
            >
              示例：构建带看板 Plugin
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <input
            value={creatorPrompt}
            onChange={(e) => setCreatorPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleSubmitCreatorBar();
            }}
            placeholder="例如：帮我做一个监控低资产负债率(<45%)、高ROE(>15%)且站上20日均线的插件，并生成专属监控看板标签页..."
            className="dsh-input flex-1 !h-8 text-xs"
          />
          <button
            onClick={handleSubmitCreatorBar}
            disabled={!creatorPrompt.trim()}
            className="dsh-btn dsh-btn-primary !h-8 shrink-0"
          >
            <Sparkles size={13} />
            <span>交由 AI 自动构建并热安装</span>
          </button>
        </div>
      </div>

      {/* Sub-navigation Bar */}
      <div className="flex items-center justify-between gap-3 shrink-0 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="flex items-center p-1 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)]">
            <button
              onClick={() => setSubTab('skills')}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                subTab === 'skills'
                  ? 'bg-[var(--dsw-brand)] text-white'
                  : 'text-[var(--dsw-label-secondary)]'
              }`}
            >
              <Wand2 size={14} />
              <span>渐进式 Skills 策略库 ({skills.length})</span>
            </button>
            <button
              onClick={() => setSubTab('plugins')}
              className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
                subTab === 'plugins'
                  ? 'bg-[var(--dsw-brand)] text-white'
                  : 'text-[var(--dsw-label-secondary)]'
              }`}
            >
              <Blocks size={14} />
              <span>插件微内核 Plugins ({plugins.length})</span>
            </button>
          </div>
          {toast && (
            <span className="text-xs px-3 py-1 rounded-full bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] flex items-center gap-1.5">
              <CheckCircle2 size={13} />
              <span>{toast}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {subTab === 'skills' ? (
            <>
              <button className="dsh-btn" onClick={() => window.fdc.openFolder(skillsDir)}>
                <FolderOpen size={13} />
                <span>打开本地 skills 目录</span>
              </button>
              <button className="dsh-btn dsh-btn-primary" onClick={handleStartCreateSkill}>
                <Plus size={13} />
                <span>手动新建 SKILL.md</span>
              </button>
            </>
          ) : (
            <button className="dsh-btn" onClick={() => window.fdc.openFolder(pluginsDir)}>
              <FolderOpen size={13} />
              <span>打开本地 plugins 目录</span>
            </button>
          )}
        </div>
      </div>

      {/* ==================== SKILLS HUB & EDITOR ==================== */}
      {subTab === 'skills' && (
        <div className="flex-1 grid grid-cols-12 gap-4 min-h-0 overflow-hidden">
          <div className="col-span-4 dsh-card overflow-y-auto p-3 space-y-2">
            <div className="px-1 pb-1 text-xs text-[var(--dsw-label-tertiary)]">
              参照 DeepSeek Harness <code className="font-mono">skill-filesystem</code> 架构：平时仅暴露轻量摘要，执行时按需渐进式载入完整{' '}
              <code className="font-mono">SKILL.md</code>。
            </div>
            {skills.map((sk) => {
              const active = !isCreatingNew && selectedSkill?.name === sk.name;
              return (
                <div
                  key={sk.name}
                  onClick={() => void handleSelectSkill(sk.name)}
                  className={`p-3 rounded-xl border cursor-pointer transition ${
                    active
                      ? 'border-[var(--dsw-brand)] bg-[var(--dsw-bg-active)]'
                      : 'border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] hover:bg-[var(--dsw-bg-hover)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-xs">{sk.title}</span>
                    <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                      <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                        {sk.slashCommand}
                      </span>
                      <input
                        type="checkbox"
                        checked={sk.enabled}
                        onChange={async (e) => {
                          const next = await window.fdc.toggleSkill(sk.name, e.target.checked);
                          setSkills(next);
                        }}
                        className="accent-[var(--dsw-brand)] cursor-pointer"
                      />
                    </div>
                  </div>
                  <p className="text-xs text-[var(--dsw-label-secondary)] mt-1.5 line-clamp-2">
                    {sk.description}
                  </p>
                  <div className="mt-2 flex items-center justify-between">
                    <div className="flex flex-wrap gap-1">
                      {sk.tags.slice(0, 3).map((t) => (
                        <span
                          key={t}
                          className="text-[10.5px] px-1.5 py-0.2 rounded bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-tertiary)]"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                    <span
                      className={`text-[10.5px] ${
                        sk.builtIn ? 'text-[var(--dsw-label-tertiary)]' : 'text-emerald-400 font-medium'
                      }`}
                    >
                      {sk.builtIn ? '内置预设' : 'AI / 用户构建'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="col-span-8 dsh-card p-4 flex flex-col overflow-hidden min-h-0 gap-3">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--dsw-border)] pb-3 flex-wrap">
              <div>
                <h3 className="text-sm font-semibold">
                  {isCreatingNew
                    ? '新建自定义 SKILL.md 投研规程'
                    : `编辑 / 定制技能：${selectedSkill?.title || ''}`}
                </h3>
                <p className="text-xs text-[var(--dsw-label-tertiary)] mt-0.5">
                  {selectedSkill?.builtIn
                    ? '修改内置技能并保存时，将在用户目录生成同名覆盖副本。'
                    : '保存后立即可在工作区会话与选股工作台通过 /斜杠命令 或自然语言调用。'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!isCreatingNew && selectedSkill && !selectedSkill.builtIn && (
                  <button
                    className="dsh-btn !text-red-500"
                    onClick={async () => {
                      const res = await window.fdc.deleteSkill(selectedSkill.name);
                      setSkills(res.skills);
                      if (res.skills[0]) void handleSelectSkill(res.skills[0].name);
                    }}
                  >
                    <Trash2 size={13} />
                    <span>删除自定义技能</span>
                  </button>
                )}
                {!isCreatingNew && selectedSkill && (
                  <button
                    className="dsh-btn dsh-btn-soft"
                    onClick={() => onLaunchSkillInAi(selectedSkill.slashCommand)}
                  >
                    <Play size={13} />
                    <span>在会话中运行此 Skill</span>
                  </button>
                )}
                <button className="dsh-btn dsh-btn-primary" onClick={() => void handleSaveSkill()}>
                  <Save size={13} />
                  <span>保存 SKILL.md</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="text-[11px] text-[var(--dsw-label-tertiary)]">
                  Skill 标识 ID (英文)
                </label>
                <input
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="dsh-input w-full mt-0.5 font-mono"
                />
              </div>
              <div>
                <label className="text-[11px] text-[var(--dsw-label-tertiary)]">中文标题</label>
                <input
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="dsh-input w-full mt-0.5"
                />
              </div>
              <div>
                <label className="text-[11px] text-[var(--dsw-label-tertiary)]">
                  Slash 快捷命令
                </label>
                <input
                  value={editSlash}
                  onChange={(e) => setEditSlash(e.target.value)}
                  className="dsh-input w-full mt-0.5 font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="col-span-2">
                <label className="text-[11px] text-[var(--dsw-label-tertiary)]">
                  轻量目录摘要（Progressive Summary）
                </label>
                <input
                  value={editDesc}
                  onChange={(e) => setEditDesc(e.target.value)}
                  className="dsh-input w-full mt-0.5"
                />
              </div>
              <div>
                <label className="text-[11px] text-[var(--dsw-label-tertiary)]">
                  分类标签 (逗号分隔)
                </label>
                <input
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  className="dsh-input w-full mt-0.5"
                />
              </div>
            </div>

            <div className="flex-1 flex flex-col min-h-0">
              <label className="text-[11px] text-[var(--dsw-label-tertiary)] mb-1">
                完整规程正文 (Markdown SOP)
              </label>
              <textarea
                value={editBody}
                onChange={(e) => setEditBody(e.target.value)}
                className="flex-1 w-full p-3 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] font-mono text-xs leading-relaxed outline-none focus:border-[var(--dsw-brand)] resize-none"
              />
            </div>
          </div>
        </div>
      )}

      {/* ==================== PLUGINS MICROKERNEL MANAGER ==================== */}
      {subTab === 'plugins' && (
        <div className="flex-1 overflow-y-auto grid grid-cols-2 gap-4 content-start">
          {plugins.map((pl) => (
            <div
              key={pl.id}
              className={`dsh-card p-4 space-y-3 ${
                !pl.builtIn ? 'border-purple-500/40' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-sm">{pl.name}</span>
                    <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)]">
                      {pl.id}
                    </span>
                    <span className="text-[11px] text-[var(--dsw-label-tertiary)]">
                      v{pl.version}
                    </span>
                    {!pl.builtIn && (
                      <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 font-medium">
                        AI / 用户自定义
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--dsw-label-secondary)] mt-1">{pl.description}</p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {pl.board && (
                    <button
                      onClick={() => onOpenPluginBoardTab(pl.id, pl.board?.title || pl.name)}
                      className="dsh-btn dsh-btn-primary !h-7 !px-2.5 !text-xs"
                    >
                      <LayoutDashboard size={12} />
                      <span>打开专属看板</span>
                    </button>
                  )}
                  {!pl.builtIn && (
                    <button
                      onClick={async () => {
                        const next = await window.fdc.deletePlugin(pl.id);
                        setPlugins(next);
                        showToast(`已卸载自定义插件 ${pl.name}`);
                      }}
                      className="dsh-btn !h-7 !px-2 !text-red-400"
                      title="卸载此自定义插件"
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                  <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pl.enabled}
                      onChange={async (e) => {
                        const next = await window.fdc.togglePlugin(pl.id, e.target.checked);
                        setPlugins(next);
                      }}
                      className="accent-[var(--dsw-brand)]"
                    />
                    <span>{pl.enabled ? '已挂载' : '已停用'}</span>
                  </label>
                </div>
              </div>

              <div className="border-t border-[var(--dsw-border)] pt-2.5 space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--dsw-label-tertiary)]">
                  向 AI 暴露的工具契约 ({pl.tools.length})：
                </div>
                {pl.tools.map((t) => (
                  <div
                    key={t.name}
                    className="p-2 rounded-lg bg-[var(--dsw-bg-base)] border border-[var(--dsw-border)] text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-mono text-[var(--dsw-brand-text)] font-medium">
                        <Wrench size={11} />
                        <span>{t.name}()</span>
                      </div>
                      {!pl.builtIn && (
                        <button
                          onClick={() => void handleDryRunTool(t.name)}
                          disabled={testingToolName === t.name}
                          className="dsh-btn !h-6 !px-2 !text-[11px]"
                        >
                          <Play size={10} />
                          <span>{testingToolName === t.name ? '运行中...' : '试跑工具'}</span>
                        </button>
                      )}
                    </div>
                    <div className="text-[11.5px] text-[var(--dsw-label-secondary)]">
                      {t.description}
                    </div>
                    {toolTestOutputs[t.name] && (
                      <pre className="p-2 rounded bg-[var(--dsw-bg-layer-2)] border border-[var(--dsw-border)] font-mono text-[10.5px] text-[var(--dsw-label-secondary)] max-h-40 overflow-y-auto whitespace-pre-wrap">
                        {toolTestOutputs[t.name]}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
