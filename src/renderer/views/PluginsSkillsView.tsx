import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';
import type {
  FdcPluginManifest,
  FdcSkillDetail,
  FdcSkillSummary,
} from '../../shared/types';

interface Props {
  onLaunchSkillInAi: (slashCommand: string) => void;
}

export const PluginsSkillsView: React.FC<Props> = ({ onLaunchSkillInAi }) => {
  const [subTab, setSubTab] = useState<'skills' | 'plugins'>('skills');
  const [plugins, setPlugins] = useState<FdcPluginManifest[]>([]);
  const [pluginsDir, setPluginsDir] = useState('');
  const [skills, setSkills] = useState<FdcSkillSummary[]>([]);
  const [skillsDir, setSkillsDir] = useState('');
  const [selectedSkill, setSelectedSkill] = useState<FdcSkillDetail | null>(null);

  // Skill editor fields
  const [editName, setEditName] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editSlash, setEditSlash] = useState('');
  const [editBody, setEditBody] = useState('');
  const [isCreatingNew, setIsCreatingNew] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const loadAll = async () => {
    const [pRes, sRes] = await Promise.all([
      window.fdc.listPlugins(),
      window.fdc.listSkills(),
    ]);
    setPlugins(pRes.plugins);
    setPluginsDir(pRes.userPluginsDir);
    setSkills(sRes.skills);
    setSkillsDir(sRes.userSkillsDir);
    if (!selectedSkill && sRes.skills.length > 0) {
      handleSelectSkill(sRes.skills[0].name);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleSelectSkill = async (name: string) => {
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
  };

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
    setToast(`已保存 Skill「${res.detail.title}」至本地 ${res.detail.filePath}`);
    setTimeout(() => setToast(null), 3500);
  };

  return (
    <div className="h-full flex flex-col overflow-hidden p-5 gap-4">
      <div className="flex items-center justify-between gap-3 shrink-0">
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
                <span>新建 SKILL.md 投研技能</span>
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
              参照 DeepSeek Harness <code className="font-mono">skill-filesystem</code> 架构：平时仅向模型提供轻量目录摘要，执行时按需渐进式载入完整{' '}
              <code className="font-mono">SKILL.md</code>。
            </div>
            {skills.map((sk) => {
              const active = !isCreatingNew && selectedSkill?.name === sk.name;
              return (
                <div
                  key={sk.name}
                  onClick={() => handleSelectSkill(sk.name)}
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
                    <span className="text-[10.5px] text-[var(--dsw-label-tertiary)]">
                      {sk.builtIn ? '内置预设' : '用户自定义'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="col-span-8 dsh-card p-4 flex flex-col overflow-hidden min-h-0 gap-3">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--dsw-border)] pb-3">
              <div>
                <h3 className="text-sm font-semibold">
                  {isCreatingNew
                    ? '新建自定义 SKILL.md 投研规程'
                    : `编辑 / 定制技能：${selectedSkill?.title || ''}`}
                </h3>
                <p className="text-xs text-[var(--dsw-label-tertiary)] mt-0.5">
                  {selectedSkill?.builtIn
                    ? '修改内置技能并点击保存时，将在用户目录生成同名覆盖副本（遵循 DSH 用户层覆盖优先级）。'
                    : '保存后立即可在 AI 选股台通过 /斜杠命令 或自然语言自动触发。'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {!isCreatingNew && selectedSkill && !selectedSkill.builtIn && (
                  <button
                    className="dsh-btn !text-red-500"
                    onClick={async () => {
                      const res = await window.fdc.deleteSkill(selectedSkill.name);
                      setSkills(res.skills);
                      if (res.skills[0]) handleSelectSkill(res.skills[0].name);
                    }}
                  >
                    <Trash2 size={13} />
                    <span>删除自定义副本</span>
                  </button>
                )}
                {!isCreatingNew && selectedSkill && (
                  <button
                    className="dsh-btn dsh-btn-soft"
                    onClick={() => onLaunchSkillInAi(selectedSkill.slashCommand)}
                  >
                    <Play size={13} />
                    <span>用此 Skill 开始选股</span>
                  </button>
                )}
                <button className="dsh-btn dsh-btn-primary" onClick={handleSaveSkill}>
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
                  轻量目录摘要（平时暴露给模型的 Progressive Summary）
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
                完整规程正文 (Markdown SOP — 仅在激活时注入模型上下文)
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
            <div key={pl.id} className="dsh-card p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm">{pl.name}</span>
                    <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)]">
                      {pl.id}
                    </span>
                    <span className="text-[11px] text-[var(--dsw-label-tertiary)]">
                      v{pl.version}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--dsw-label-secondary)] mt-1">{pl.description}</p>
                </div>

                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={pl.enabled}
                    onChange={async (e) => {
                      const next = await window.fdc.togglePlugin(pl.id, e.target.checked);
                      setPlugins(next);
                    }}
                    className="accent-[var(--dsw-brand)]"
                  />
                  <span>{pl.enabled ? '已挂载' : '已卸载'}</span>
                </label>
              </div>

              <div className="border-t border-[var(--dsw-border)] pt-2.5 space-y-1.5">
                <div className="text-[11px] font-medium text-[var(--dsw-label-tertiary)]">
                  向 AI 暴露的工具契约 ({pl.tools.length})：
                </div>
                {pl.tools.map((t) => (
                  <div
                    key={t.name}
                    className="p-2 rounded-lg bg-[var(--dsw-bg-base)] border border-[var(--dsw-border)] text-xs"
                  >
                    <div className="flex items-center gap-1.5 font-mono text-[var(--dsw-brand-text)] font-medium">
                      <Wrench size={11} />
                      <span>{t.name}()</span>
                    </div>
                    <div className="text-[11.5px] text-[var(--dsw-label-secondary)] mt-0.5">
                      {t.description}
                    </div>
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
