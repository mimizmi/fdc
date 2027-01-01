import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FlaskConical,
  Loader2,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { formatScheduleSummary } from '../../shared/schedule';
import type {
  AutomationDryRunResult,
  AutomationPipelineStep,
  AutomationTaskRecord,
  FdcSkillSummary,
  SavedMathModel,
  WorkspaceFolder,
} from '../../shared/types';
import { ConfirmDialog } from '../components/Dialog';
import {
  PipelineStepEditor,
  STEP_KINDS,
  StepTraceLine,
  validateStep,
} from '../components/PipelineStepEditor';
import { fmtDateTime } from '../utils/format';

interface Props {
  workspaces: WorkspaceFolder[];
  onRefreshWorkspaces: () => Promise<void>;
  onBuildWithAi: () => void;
}

type Draft = Pick<
  AutomationTaskRecord,
  | 'name'
  | 'enabled'
  | 'frequency'
  | 'timeOfDay'
  | 'daysOfWeek'
  | 'intervalMinutes'
  | 'intervalHours'
  | 'onlyTradingHours'
> & { id?: string; description: string; steps: AutomationPipelineStep[] };

const NEW_DRAFT: Draft = {
  name: '',
  description: '',
  enabled: true,
  frequency: 'weekdays',
  timeOfDay: '15:35',
  daysOfWeek: [1, 3, 5],
  intervalMinutes: 30,
  intervalHours: 2,
  onlyTradingHours: true,
  steps: [],
};

const TIMES_PATTERN = /^\s*([01]?\d|2[0-3]):[0-5]\d(\s*[,，]\s*([01]?\d|2[0-3]):[0-5]\d)*\s*$/;
const WEEKDAYS: Array<[number, string]> = [
  [1, '一'],
  [2, '二'],
  [3, '三'],
  [4, '四'],
  [5, '五'],
  [6, '六'],
  [0, '日'],
];

const usesClock = (f: Draft['frequency']) => f === 'weekdays' || f === 'daily' || f === 'weekly_days';
const isInterval = (f: Draft['frequency']) => f === 'interval_minutes' || f === 'interval_hours';

function validateDraft(d: Draft): string | null {
  if (!d.name.trim()) return '请填写任务名称';
  if (usesClock(d.frequency) && !TIMES_PATTERN.test(d.timeOfDay)) return '触发时间格式应为 15:35 或 09:26, 15:35';
  if (d.frequency === 'weekly_days' && !d.daysOfWeek?.length) return '请至少选择一天';
  const active = d.steps.filter((s) => s.enabled);
  if (active.length === 0) return '请至少添加一个步骤';
  const bad = d.steps.findIndex((s) => s.enabled && validateStep(s));
  return bad >= 0 ? `步骤 ${bad + 1}：${validateStep(d.steps[bad])}` : null;
}

export const AutomationTasksView: React.FC<Props> = ({ workspaces, onRefreshWorkspaces, onBuildWithAi }) => {
  const [tasks, setTasks] = useState<AutomationTaskRecord[]>([]);
  const [models, setModels] = useState<SavedMathModel[]>([]);
  const [skills, setSkills] = useState<FdcSkillSummary[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dryRun, setDryRun] = useState<AutomationDryRunResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<AutomationTaskRecord | null>(null);

  useEffect(() => {
    void window.fdc.listAutomationTasks().then(setTasks);
    return window.fdc.onAutomationChanged((next) => {
      setTasks(next);
      void onRefreshWorkspaces();
    });
  }, [onRefreshWorkspaces]);

  const openEditor = (task?: AutomationTaskRecord) => {
    // Models and skills may have changed in other tabs since this view was mounted.
    void window.fdc.listMathModels().then(setModels);
    void window.fdc.listSkills().then((r) => setSkills(r.skills.filter((s) => s.enabled)));
    setDryRun(null);
    setDraft(
      task
        ? {
            ...NEW_DRAFT,
            id: task.id,
            name: task.name,
            description: task.description ?? '',
            enabled: task.enabled,
            frequency: task.frequency,
            timeOfDay: task.timeOfDay,
            daysOfWeek: task.daysOfWeek ?? NEW_DRAFT.daysOfWeek,
            intervalMinutes: task.intervalMinutes ?? NEW_DRAFT.intervalMinutes,
            intervalHours: task.intervalHours ?? NEW_DRAFT.intervalHours,
            onlyTradingHours: task.onlyTradingHours ?? false,
            steps: (task.steps ?? []).map((s) => ({ ...s })),
          }
        : NEW_DRAFT,
    );
  };

  const update = (p: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...p } : d));

  const handleDryRun = async () => {
    if (!draft) return;
    setTesting(true);
    setDryRun(null);
    try {
      setDryRun(await window.fdc.dryRunAutomationSteps(draft.name || '试跑', draft.steps));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      setDryRun({ ok: false, traces: [], finalCodes: [], summary: error, error });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    if (!draft) return;
    setTasks(await window.fdc.upsertAutomationTask(draft));
    setDraft(null);
  };

  const problem = draft ? validateDraft(draft) : null;

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-5xl mx-auto space-y-5">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div>
            <h1 className="text-base font-semibold flex items-center gap-2">
              <Clock size={18} className="text-[var(--dsw-brand)]" />
              <span>自动化任务</span>
            </h1>
            <p className="text-xs text-[var(--dsw-label-secondary)] mt-0.5">
              把同步、筛选、AI 分析和导出串成多个步骤，按计划或手动运行。应用需保持打开，定时任务才会触发。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={onBuildWithAi} className="dsh-btn">
              <Sparkles size={14} />
              <span>用自然语言创建</span>
            </button>
            <button onClick={() => openEditor()} className="dsh-btn dsh-btn-primary">
              <Plus size={14} />
              <span>新建任务</span>
            </button>
          </div>
        </div>

        {draft && (
          <div className="dsh-card p-5 space-y-4 text-xs">
            <div className="text-sm font-semibold">{draft.id ? '编辑任务' : '新建任务'}</div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[var(--dsw-label-secondary)]">任务名称</span>
                <input
                  autoFocus
                  value={draft.name}
                  onChange={(e) => update({ name: e.target.value })}
                  placeholder="例如：收盘后白马与资金共振选股"
                  className="dsh-input w-full"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[var(--dsw-label-secondary)]">说明（可选）</span>
                <input
                  value={draft.description}
                  onChange={(e) => update({ description: e.target.value })}
                  className="dsh-input w-full"
                />
              </label>
            </div>

            <div className="flex items-end gap-3 flex-wrap">
              <label className="block space-y-1">
                <span className="text-[var(--dsw-label-secondary)]">执行频率</span>
                <select
                  value={draft.frequency}
                  onChange={(e) => update({ frequency: e.target.value as Draft['frequency'] })}
                  className="dsh-input block"
                >
                  <option value="weekdays">周一至周五</option>
                  <option value="daily">每天</option>
                  <option value="weekly_days">每周指定日期</option>
                  <option value="interval_minutes">每隔几分钟</option>
                  <option value="interval_hours">每隔几小时</option>
                  <option value="manual">仅手动运行</option>
                </select>
              </label>

              {draft.frequency === 'weekly_days' && (
                <div className="flex items-center gap-1 h-8">
                  {WEEKDAYS.map(([d, label]) => {
                    const on = draft.daysOfWeek?.includes(d) ?? false;
                    return (
                      <button
                        key={d}
                        aria-pressed={on}
                        aria-label={`周${label}`}
                        onClick={() => {
                          const cur = draft.daysOfWeek ?? [];
                          update({ daysOfWeek: on ? cur.filter((x) => x !== d) : [...cur, d].sort() });
                        }}
                        className={`w-7 h-7 rounded-full border cursor-pointer ${
                          on
                            ? 'bg-[var(--dsw-brand)] border-[var(--dsw-brand)] text-white'
                            : 'border-[var(--dsw-border)] text-[var(--dsw-label-secondary)]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}

              {usesClock(draft.frequency) && (
                <label className="block space-y-1">
                  <span className="text-[var(--dsw-label-secondary)]">触发时间（多个用逗号分隔）</span>
                  <input
                    value={draft.timeOfDay}
                    onChange={(e) => update({ timeOfDay: e.target.value })}
                    placeholder="09:26, 15:35"
                    className="dsh-input block w-44 tabular-nums"
                  />
                </label>
              )}

              {isInterval(draft.frequency) && (
                <>
                  <label className="block space-y-1">
                    <span className="text-[var(--dsw-label-secondary)]">
                      间隔（{draft.frequency === 'interval_minutes' ? '分钟' : '小时'}）
                    </span>
                    <input
                      type="number"
                      min={1}
                      value={draft.frequency === 'interval_minutes' ? draft.intervalMinutes : draft.intervalHours}
                      onChange={(e) => {
                        const v = Math.max(1, Number(e.target.value));
                        update(draft.frequency === 'interval_minutes' ? { intervalMinutes: v } : { intervalHours: v });
                      }}
                      className="dsh-input block w-24 tabular-nums"
                    />
                  </label>
                  <label className="flex items-center gap-1.5 h-8 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.onlyTradingHours)}
                      onChange={(e) => update({ onlyTradingHours: e.target.checked })}
                      className="accent-[var(--dsw-brand)]"
                    />
                    <span>仅工作日 09:15–15:10 运行</span>
                  </label>
                </>
              )}
            </div>

            <div className="space-y-2">
              <div className="font-semibold">步骤</div>
              {draft.steps.length === 0 && (
                <p className="text-[var(--dsw-label-tertiary)]">
                  按顺序添加步骤。筛选步骤得到的候选股会传给下一步。
                </p>
              )}
              <PipelineStepEditor
                steps={draft.steps}
                traces={dryRun?.traces ?? []}
                models={models}
                skills={skills}
                workspaces={workspaces}
                onChange={(steps) => {
                  update({ steps });
                  setDryRun(null);
                }}
              />
            </div>

            {dryRun && (
              <p className={dryRun.ok ? 'text-[var(--dsw-label-secondary)]' : 'text-red-500'}>
                {dryRun.ok ? `试跑通过：${dryRun.summary}` : `试跑未通过：${dryRun.error ?? dryRun.summary}`}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              {problem && <span className="text-[11.5px] text-amber-500 mr-auto">{problem}</span>}
              <button className="dsh-btn" onClick={() => setDraft(null)}>
                取消
              </button>
              <button
                className="dsh-btn"
                disabled={testing || draft.steps.length === 0}
                onClick={() => void handleDryRun()}
                title="用本地数据计算每一步的命中数，不会同步数据、调用 AI、修改自选股或写文件"
              >
                {testing ? <Loader2 size={13} className="animate-spin" /> : <FlaskConical size={13} />}
                <span>{testing ? '试跑中...' : '试跑'}</span>
              </button>
              <button className="dsh-btn dsh-btn-primary" disabled={problem !== null} onClick={() => void handleSave()}>
                保存任务
              </button>
            </div>
          </div>
        )}

        <div className="space-y-3">
          {tasks.map((t) => {
            const steps = t.steps ?? [];
            const open = openTaskId === t.id;
            const running = t.lastRunStatus === 'running';
            return (
              <div key={t.id} className="dsh-card p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm">{t.name}</span>
                      <span className="text-xs text-[var(--dsw-label-secondary)] tabular-nums">
                        {formatScheduleSummary(t)}
                      </span>
                    </div>
                    {t.description && (
                      <p className="text-xs text-[var(--dsw-label-secondary)]">{t.description}</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {t.frequency !== 'manual' && (
                      <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer mr-1">
                        <input
                          type="checkbox"
                          checked={t.enabled}
                          onChange={async (e) =>
                            setTasks(await window.fdc.toggleAutomationTask(t.id, e.target.checked))
                          }
                          className="accent-[var(--dsw-brand)]"
                        />
                        <span>{t.enabled ? '已启用' : '已暂停'}</span>
                      </label>
                    )}
                    <button
                      disabled={running}
                      onClick={() => void window.fdc.runAutomationTaskNow(t.id).then(setTasks)}
                      className="dsh-btn !h-7 !px-2.5 !text-xs"
                    >
                      {running ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
                      <span>{running ? '运行中' : '立即运行'}</span>
                    </button>
                    <button
                      disabled={running}
                      onClick={() => openEditor(t)}
                      title="编辑"
                      aria-label="编辑"
                      className="dsh-btn !h-7 !px-2"
                    >
                      <Pencil size={12} />
                    </button>
                    <button
                      disabled={running}
                      onClick={() => setDeleting(t)}
                      title="删除"
                      aria-label="删除"
                      className="dsh-btn !h-7 !px-2 !text-red-500"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-1 flex-wrap text-[11.5px]">
                  {steps.map((s, i) => (
                    <React.Fragment key={s.id}>
                      {i > 0 && <ChevronRight size={11} className="text-[var(--dsw-label-tertiary)]" />}
                      <span
                        title={s.name}
                        className={`px-2 py-0.5 rounded border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] ${
                          s.enabled ? '' : 'line-through opacity-50'
                        }`}
                      >
                        {STEP_KINDS[s.kind]?.label ?? s.kind}
                      </span>
                    </React.Fragment>
                  ))}
                </div>

                <div className="text-xs text-[var(--dsw-label-secondary)] space-y-1">
                  <div className="flex items-center gap-2 min-w-0">
                    {t.lastRunStatus === 'success' && <CheckCircle2 size={13} className="text-emerald-500 shrink-0" />}
                    {t.lastRunStatus === 'error' && <AlertCircle size={13} className="text-red-400 shrink-0" />}
                    <span className="truncate" title={t.lastRunSummary ?? undefined}>
                      {t.lastRunSummary || '尚未执行'}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-[var(--dsw-label-tertiary)] tabular-nums">
                    <span>上次运行: {fmtDateTime(t.lastRunAt)}</span>
                    {t.nextRunAt && <span>下次计划: {fmtDateTime(t.nextRunAt)}</span>}
                    {t.lastStepTraces && t.lastStepTraces.length > 0 && (
                      <button
                        onClick={() => setOpenTaskId(open ? null : t.id)}
                        aria-expanded={open}
                        className="inline-flex items-center gap-0.5 hover:text-[var(--dsw-label-primary)] cursor-pointer"
                      >
                        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                        每步结果
                      </button>
                    )}
                  </div>
                </div>

                {open && t.lastStepTraces && (
                  <ol className="space-y-1.5 border-t border-[var(--dsw-border)] pt-2.5">
                    {t.lastStepTraces.map((trace, i) => (
                      <li key={trace.stepId} className="space-y-0.5">
                        <div className="text-xs font-medium">
                          {i + 1}. {trace.stepName}
                        </div>
                        <StepTraceLine trace={trace} />
                        {trace.outputFiles?.map((f) => (
                          <button
                            key={f}
                            onClick={() => void window.fdc.openFolder(f)}
                            className="block pl-[18px] text-[11px] font-mono text-[var(--dsw-brand-text)] hover:underline cursor-pointer text-left break-all"
                          >
                            {f}
                          </button>
                        ))}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            );
          })}
          {tasks.length === 0 && !draft && (
            <div className="dsh-card py-14 text-center text-xs text-[var(--dsw-label-tertiary)]">
              还没有自动化任务，可新建任务或用自然语言创建。
            </div>
          )}
        </div>
      </div>

      {deleting && (
        <ConfirmDialog
          title={`删除任务「${deleting.name}」？`}
          message="任务和它的运行记录会被删除，已导出的文件会保留。此操作不可撤销。"
          confirmLabel="删除"
          danger
          onConfirm={() => void window.fdc.deleteAutomationTask(deleting.id).then(setTasks)}
          onClose={() => setDeleting(null)}
        />
      )}
    </div>
  );
};
