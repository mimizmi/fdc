import React, { useEffect, useState } from 'react';
import {
  Clock,
  Plus,
  Play,
  Trash2,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Sparkles,
  Calculator,
} from 'lucide-react';
import type {
  AutomationTaskRecord,
  FdcSkillSummary,
  SavedMathModel,
  WorkspaceFolder,
} from '../../shared/types';
import { fmtDateTime } from '../utils/format';

interface Props {
  workspaces: WorkspaceFolder[];
  onRefreshWorkspaces: () => Promise<void>;
}

export const AutomationTasksView: React.FC<Props> = ({
  workspaces,
  onRefreshWorkspaces,
}) => {
  const [tasks, setTasks] = useState<AutomationTaskRecord[]>([]);
  const [mathModels, setMathModels] = useState<SavedMathModel[]>([]);
  const [skills, setSkills] = useState<FdcSkillSummary[]>([]);
  const [showCreator, setShowCreator] = useState(false);

  const [name, setName] = useState('');
  const [frequency, setFrequency] = useState<AutomationTaskRecord['frequency']>('weekdays');
  const [timeOfDay, setTimeOfDay] = useState('15:35');
  const [actionKind, setActionKind] =
    useState<AutomationTaskRecord['actionKind']>('sync_10d_parquet_and_math');
  const [mathModelId, setMathModelId] = useState('builtin-value-moat');
  const [skillCommand, setSkillCommand] = useState('/value-moat');
  const [prompt, setPrompt] = useState('请筛选估值合理且现金流健康的标的，输出前5只重点候选。');
  const [targetWorkspaceId, setTargetWorkspaceId] = useState('');
  const [autoAddWatchlist, setAutoAddWatchlist] = useState(false);

  useEffect(() => {
    window.fdc.listAutomationTasks().then(setTasks);
    window.fdc.listMathModels().then((m) => {
      setMathModels(m);
      if (m[0]) setMathModelId(m[0].id);
    });
    window.fdc.listSkills().then((r) => setSkills(r.skills));
    if (workspaces[0]) setTargetWorkspaceId(workspaces[0].id);

    const unsub = window.fdc.onAutomationChanged((next) => {
      setTasks(next);
      void onRefreshWorkspaces();
    });
    return unsub;
  }, []);

  const handleCreate = async () => {
    const next = await window.fdc.upsertAutomationTask({
      name: name.trim() || '盘后量化自动巡检任务',
      enabled: true,
      frequency,
      timeOfDay,
      actionKind,
      mathModelId,
      skillCommand,
      prompt,
      targetWorkspaceId: targetWorkspaceId || workspaces[0]?.id,
      autoAddWatchlist,
    });
    setTasks(next);
    setName('');
    setShowCreator(false);
  };

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="text-base font-semibold flex items-center gap-2">
              <Clock size={18} className="text-[var(--dsw-brand)]" />
              <span>自动化定时任务</span>
            </h1>
            <p className="text-xs text-[var(--dsw-label-secondary)] mt-0.5">
              模仿 DeepSeek Harness Schedule 体系：定时触发同花顺增量数据同步、无 AI 数学模型巡检或将 AI Skill 选股报告自动归档至指定工作目录。
            </p>
          </div>

          <button
            onClick={() => setShowCreator((v) => !v)}
            className="dsh-btn dsh-btn-primary"
          >
            <Plus size={14} />
            <span>新建自动化任务</span>
          </button>
        </div>

        {showCreator && (
          <div className="dsh-card p-5 space-y-4">
            <div className="text-sm font-semibold">配置新自动化流水线</div>
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                  任务名称
                </label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：每个交易日收盘 15:35 成长共振选股"
                  className="dsh-input w-full"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                    执行频率
                  </label>
                  <select
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value as any)}
                    className="dsh-input w-full"
                  >
                    <option value="weekdays">每个交易日(周一至五)</option>
                    <option value="daily">每天</option>
                    <option value="manual">仅手动触发</option>
                  </select>
                </div>
                <div>
                  <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                    触发时间
                  </label>
                  <input
                    type="time"
                    value={timeOfDay}
                    onChange={(e) => setTimeOfDay(e.target.value)}
                    className="dsh-input w-full tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                  执行动作类型
                </label>
                <select
                  value={actionKind}
                  onChange={(e) => setActionKind(e.target.value as any)}
                  className="dsh-input w-full"
                >
                  <option value="sync_10d_parquet_and_math">
                    同步近10日 Parquet 日K + 运行无AI数学模型
                  </option>
                  <option value="sync_snapshots_and_math">
                    多账号并发刷新行情估值快照 + 运行无AI数学模型
                  </option>
                  <option value="run_ai_skill_to_workspace">
                    调用 AI 投研 Skill 选股并归档至工作区会话
                  </option>
                </select>
              </div>

              {actionKind !== 'run_ai_skill_to_workspace' ? (
                <div>
                  <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                    绑定的无 AI 数学筛选模型
                  </label>
                  <select
                    value={mathModelId}
                    onChange={(e) => setMathModelId(e.target.value)}
                    className="dsh-input w-full"
                  >
                    {mathModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                      调用 Skill
                    </label>
                    <select
                      value={skillCommand}
                      onChange={(e) => setSkillCommand(e.target.value)}
                      className="dsh-input w-full"
                    >
                      {skills.map((s) => (
                        <option key={s.name} value={s.slashCommand}>
                          {s.title} ({s.slashCommand})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                      归档目标工作区
                    </label>
                    <select
                      value={targetWorkspaceId}
                      onChange={(e) => setTargetWorkspaceId(e.target.value)}
                      className="dsh-input w-full"
                    >
                      {workspaces.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            {actionKind === 'run_ai_skill_to_workspace' ? (
              <div>
                <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                  附加筛选指令
                </label>
                <input
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  className="dsh-input w-full"
                />
              </div>
            ) : (
              <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoAddWatchlist}
                  onChange={(e) => setAutoAddWatchlist(e.target.checked)}
                  className="accent-[var(--dsw-brand)]"
                />
                <span>每次巡检完成后自动将排名前 10 的命中股票并入自选股池</span>
              </label>
            )}

            <div className="flex justify-end gap-2">
              <button className="dsh-btn" onClick={() => setShowCreator(false)}>
                取消
              </button>
              <button className="dsh-btn dsh-btn-primary" onClick={handleCreate}>
                保存任务
              </button>
            </div>
          </div>
        )}

        {/* Tasks List */}
        <div className="space-y-3">
          {tasks.map((t) => (
            <div key={t.id} className="dsh-card p-4 flex items-start justify-between gap-4">
              <div className="space-y-1.5 min-w-0">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <span className="font-semibold text-sm">{t.name}</span>
                  <span className="dsh-badge bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] font-mono">
                    {t.frequency === 'weekdays'
                      ? `交易日 ${t.timeOfDay}`
                      : t.frequency === 'daily'
                        ? `每日 ${t.timeOfDay}`
                        : '手动触发'}
                  </span>
                  <span className="dsh-badge bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]">
                    {t.actionKind === 'run_ai_skill_to_workspace' ? (
                      <>
                        <Sparkles size={11} />
                        <span>AI Skill 归档</span>
                      </>
                    ) : (
                      <>
                        <Calculator size={11} />
                        <span>数据同步 + 数学筛选</span>
                      </>
                    )}
                  </span>
                </div>

                <div className="text-xs text-[var(--dsw-label-secondary)] flex items-center gap-2">
                  {t.lastRunStatus === 'running' && (
                    <Loader2 size={13} className="animate-spin text-[var(--dsw-brand)] shrink-0" />
                  )}
                  {t.lastRunStatus === 'success' && (
                    <CheckCircle2 size={13} className="text-emerald-500 shrink-0" />
                  )}
                  {t.lastRunStatus === 'error' && (
                    <AlertCircle size={13} className="text-red-400 shrink-0" />
                  )}
                  <span className="truncate">{t.lastRunSummary || '尚未执行'}</span>
                </div>

                <div className="text-[11px] text-[var(--dsw-label-tertiary)] tabular-nums">
                  上次运行: {fmtDateTime(t.lastRunAt)}
                  {t.nextRunAt ? ` · 下次计划: ${fmtDateTime(t.nextRunAt)}` : ''}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer mr-1">
                  <input
                    type="checkbox"
                    checked={t.enabled}
                    onChange={async (e) => {
                      const next = await window.fdc.toggleAutomationTask(t.id, e.target.checked);
                      setTasks(next);
                    }}
                    className="accent-[var(--dsw-brand)]"
                  />
                  <span>{t.enabled ? '已启用' : '已暂停'}</span>
                </label>

                <button
                  disabled={t.lastRunStatus === 'running'}
                  onClick={async () => {
                    const next = await window.fdc.runAutomationTaskNow(t.id);
                    setTasks(next);
                    await onRefreshWorkspaces();
                  }}
                  className="dsh-btn !h-7 !px-2.5 !text-xs"
                >
                  <Play size={12} />
                  <span>立即运行</span>
                </button>

                <button
                  onClick={async () => {
                    const next = await window.fdc.deleteAutomationTask(t.id);
                    setTasks(next);
                  }}
                  className="dsh-btn !h-7 !px-2 !text-red-400"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
