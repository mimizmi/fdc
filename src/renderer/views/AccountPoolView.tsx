import React, { useEffect, useState } from 'react';
import {
  Plus,
  QrCode,
  KeyRound,
  RefreshCw,
  Trash2,
  Activity,
  Zap,
  HardDriveDownload,
  FileSpreadsheet,
  Square,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type {
  DbCoverageStats,
  SyncProgressEvent,
  SyncTaskKind,
  ThsAccountStatus,
  ThsAccountView,
  ThsPoolSummary,
} from '../../shared/types';

function fmtYmd(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '--';
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

interface Props {
  accounts: ThsAccountView[];
  summary: ThsPoolSummary | null;
  activeJob: SyncProgressEvent | null;
  onRefreshAccounts: () => Promise<void>;
  onRefreshStats: () => Promise<void>;
}

const STATUS_BADGE: Record<ThsAccountStatus, { label: string; cls: string }> = {
  healthy: { label: '健康就绪', cls: 'bg-emerald-500/15 text-emerald-500' },
  rate_limited: { label: '秒限退避冷却', cls: 'bg-amber-500/15 text-amber-500' },
  daily_limited: { label: '今日额度耗尽', cls: 'bg-red-500/15 text-red-400' },
  invalid: { label: 'Key 无效/过期', cls: 'bg-red-500/15 text-red-500' },
  unchecked: { label: '待检测/待填Key', cls: 'bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)]' },
  disabled: { label: '已停用', cls: 'bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-tertiary)]' },
};

export const AccountPoolView: React.FC<Props> = ({
  accounts,
  summary,
  activeJob,
  onRefreshAccounts,
  onRefreshStats,
}) => {
  const [newLabel, setNewLabel] = useState('');
  const [newApiKey, setNewApiKey] = useState('');
  const [newQps, setNewQps] = useState(3);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [batchText, setBatchText] = useState('');
  const [editingKeyId, setEditingKeyId] = useState<string | null>(null);
  const [editingKeyVal, setEditingKeyVal] = useState('');
  const [checkingAll, setCheckingAll] = useState(false);
  const [finScope, setFinScope] = useState<'watchlist' | 'top200' | 'all'>('watchlist');
  const [notice, setNotice] = useState<string | null>(null);
  const [localStats, setLocalStats] = useState<DbCoverageStats | null>(null);

  const refreshLocalWarehouseStats = async () => {
    try {
      const st = await window.fdc.getDbStats();
      setLocalStats(st);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    onRefreshAccounts();
    void refreshLocalWarehouseStats();
  }, []);

  useEffect(() => {
    if (activeJob?.status === 'completed') {
      void refreshLocalWarehouseStats();
    }
  }, [activeJob?.status]);

  const flash = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const handleCreateIsolatedSlotAndOpenQr = async () => {
    const label = newLabel.trim() || `同花顺账号 #${accounts.length + 1}`;
    const res = await window.fdc.addAccount({
      label,
      apiKey: newApiKey.trim() || undefined,
      qpsLimit: newQps,
      concurrencyLimit: newQps,
    });
    setNewLabel('');
    setNewApiKey('');
    await onRefreshAccounts();
    await window.fdc.openIsolatedThsPortal({
      accountId: res.created.id,
      label: res.created.label,
      partitionId: res.created.partitionId,
    });
    flash(
      `已开启「${res.created.label}」独立隔离扫码窗口（与其他账号 Cookie 完全隔离），在网页内扫码签发 API Key 后复制粘贴至该槽位即可！`,
    );
  };

  const handleDirectAdd = async () => {
    if (!newApiKey.trim()) {
      flash('直接添加时请填入 API Key，或点击右侧「新建隔离会话并扫码签发」');
      return;
    }
    const label = newLabel.trim() || `同花顺账号 #${accounts.length + 1}`;
    const res = await window.fdc.addAccount({
      label,
      apiKey: newApiKey.trim(),
      qpsLimit: newQps,
      concurrencyLimit: newQps,
    });
    setNewLabel('');
    setNewApiKey('');
    await window.fdc.checkAccount(res.created.id).catch(() => undefined);
    await onRefreshAccounts();
    flash(`已添加并测速校验账号「${res.created.label}」`);
  };

  const handleBatchImport = async () => {
    if (!batchText.trim()) return;
    const res = await window.fdc.batchImportAccounts(batchText, 3);
    setBatchText('');
    setShowBatchModal(false);
    await onRefreshAccounts();
    flash(`成功批量导入 ${res.count} 个同花顺 API Key 账号槽位`);
  };

  const handleSaveInlineKey = async (id: string) => {
    if (!editingKeyVal.trim()) return;
    await window.fdc.updateAccount(id, { apiKey: editingKeyVal.trim() });
    setEditingKeyId(null);
    setEditingKeyVal('');
    await window.fdc.checkAccount(id).catch(() => undefined);
    await onRefreshAccounts();
    flash('API Key 已加密保存并完成在线校验');
  };

  const handleCheckAll = async () => {
    setCheckingAll(true);
    try {
      await window.fdc.checkAllAccounts();
      await onRefreshAccounts();
      flash('已完成全部启用账号的连通性与延迟测速');
    } finally {
      setCheckingAll(false);
    }
  };

  const triggerSync = async (kind: SyncTaskKind) => {
    try {
      await window.fdc.startSyncTask(kind, { scope: finScope });
      await onRefreshStats();
      await onRefreshAccounts();
      await refreshLocalWarehouseStats();
    } catch (err) {
      flash(err instanceof Error ? err.message : String(err));
    }
  };

  const isRunning = activeJob?.status === 'running';

  return (
    <div className="h-full overflow-y-auto p-5 space-y-5">
      {/* Pool Summary Metrics */}
      <div className="grid grid-cols-5 gap-3 tabular-nums">
        {[
          { label: '账号池总槽位', val: summary?.totalAccounts ?? 0, sub: `启用中 ${summary?.enabledAccounts ?? 0}` },
          {
            label: '健康并发就绪',
            val: summary?.healthyAccounts ?? 0,
            sub: `秒限冷却 ${summary?.rateLimitedAccounts ?? 0} · 日限 ${summary?.dailyLimitedAccounts ?? 0}`,
          },
          {
            label: '聚合并发吞吐容量',
            val: `${summary?.aggregateQpsCapacity ?? 0} QPS`,
            sub: `当前在途请求 ${summary?.activeInFlight ?? 0}`,
          },
          { label: '今日累计调度请求', val: summary?.todayTotalRequests?.toLocaleString() ?? 0, sub: 'Asia/Shanghai 00:00 重置' },
          { label: '429 自动故障转移', val: summary?.totalFailovers ?? 0, sub: '触发限流毫秒级无缝切号' },
        ].map((card) => (
          <div key={card.label} className="dsh-card px-4 py-3">
            <div className="text-xs text-[var(--dsw-label-tertiary)]">{card.label}</div>
            <div className="text-xl font-bold mt-1">{card.val}</div>
            <div className="text-[11px] text-[var(--dsw-label-secondary)] mt-0.5">{card.sub}</div>
          </div>
        ))}
      </div>

      {notice && (
        <div className="px-4 py-2.5 rounded-xl bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] text-xs font-medium">
          {notice}
        </div>
      )}

      {/* Account Pool Manager Card */}
      <div className="dsh-card overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--dsw-border)] flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <ShieldCheck size={16} className="text-[var(--dsw-brand)]" />
              <span>同花顺官方 API 多账号并发池（Windows DPAPI 本地加密存储）</span>
            </h2>
            <p className="text-xs text-[var(--dsw-label-secondary)] mt-0.5">
              每个账号槽拥有独立的 Chromium Session Partition，支持同时扫码登录多个同花顺账号打开{' '}
              <code className="font-mono">fuyao.aicubes.cn/admin/</code> 签发 Key，彻底告别多号串号覆盖。
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button className="dsh-btn" onClick={() => setShowBatchModal((v) => !v)}>
              <Upload size={13} />
              <span>批量导入 Key</span>
            </button>
            <button className="dsh-btn" disabled={checkingAll} onClick={handleCheckAll}>
              <Activity size={13} className={checkingAll ? 'animate-spin' : ''} />
              <span>全池健康测速</span>
            </button>
          </div>
        </div>

        {/* Add Account Bar */}
        <div className="p-4 border-b border-[var(--dsw-border)] bg-[var(--dsw-bg-base)]/60 flex items-center gap-2.5 flex-wrap">
          <input
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder="账号备注（如：主号A / 小号B）"
            className="dsh-input w-48"
          />
          <input
            type="password"
            value={newApiKey}
            onChange={(e) => setNewApiKey(e.target.value)}
            placeholder="粘贴已有扶摇 X-api-key（或留空直接开启隔离窗口扫码签发）"
            className="dsh-input flex-1 min-w-[260px] font-mono"
          />
          <div className="flex items-center gap-1.5 text-xs text-[var(--dsw-label-secondary)]">
            <span>单号QPS上限</span>
            <input
              type="number"
              min={1}
              max={20}
              value={newQps}
              onChange={(e) => setNewQps(Number(e.target.value) || 3)}
              className="dsh-input w-16 text-center tabular-nums"
            />
          </div>
          <button className="dsh-btn" onClick={handleDirectAdd}>
            <Plus size={13} />
            <span>直接保存 Key</span>
          </button>
          <button className="dsh-btn dsh-btn-primary" onClick={handleCreateIsolatedSlotAndOpenQr}>
            <QrCode size={13} />
            <span>新建隔离会话并扫码签发</span>
          </button>
        </div>

        {showBatchModal && (
          <div className="p-4 border-b border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-3)]/40 space-y-2">
            <div className="text-xs font-medium">
              批量导入 API Key（每行一条，支持 <code className="font-mono">备注名 | API_KEY</code> 或纯{' '}
              <code className="font-mono">API_KEY</code>）：
            </div>
            <textarea
              rows={4}
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              placeholder={'主号1 | sk-xxxx...\n备用号2 | sk-yyyy...'}
              className="w-full p-2.5 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] font-mono text-xs outline-none"
            />
            <div className="flex justify-end gap-2">
              <button className="dsh-btn" onClick={() => setShowBatchModal(false)}>
                取消
              </button>
              <button className="dsh-btn dsh-btn-primary" onClick={handleBatchImport}>
                确认批量导入
              </button>
            </div>
          </div>
        )}

        {/* Accounts Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums border-collapse">
            <thead className="bg-[var(--dsw-bg-layer-3)] text-[var(--dsw-label-secondary)] border-b border-[var(--dsw-border)]">
              <tr>
                <th className="py-2.5 px-4 text-left font-medium">启用</th>
                <th className="py-2.5 px-3 text-left font-medium">账号名称 / 隔离分区</th>
                <th className="py-2.5 px-3 text-left font-medium">加密凭证掩码</th>
                <th className="py-2.5 px-3 text-left font-medium">状态</th>
                <th className="py-2.5 px-3 text-right font-medium">QPS配额</th>
                <th className="py-2.5 px-3 text-right font-medium">平均延迟</th>
                <th className="py-2.5 px-3 text-right font-medium">今日请求 / 限流</th>
                <th className="py-2.5 px-4 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((acc) => {
                const badge = STATUS_BADGE[acc.status];
                return (
                  <tr
                    key={acc.id}
                    className="border-b border-[var(--dsw-border)] last:border-b-0 hover:bg-[var(--dsw-bg-hover)]"
                  >
                    <td className="py-3 px-4">
                      <input
                        type="checkbox"
                        checked={acc.enabled}
                        onChange={async (e) => {
                          await window.fdc.updateAccount(acc.id, { enabled: e.target.checked });
                          await onRefreshAccounts();
                        }}
                        className="accent-[var(--dsw-brand)] cursor-pointer"
                      />
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-semibold">{acc.label}</div>
                      <div className="text-[11px] font-mono text-[var(--dsw-label-tertiary)]">
                        {acc.partitionId}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono">
                      {editingKeyId === acc.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="password"
                            value={editingKeyVal}
                            onChange={(e) => setEditingKeyVal(e.target.value)}
                            placeholder="粘贴新的 X-api-key"
                            className="dsh-input !h-7 w-44 font-mono"
                          />
                          <button
                            className="dsh-btn dsh-btn-primary !h-7 !px-2"
                            onClick={() => handleSaveInlineKey(acc.id)}
                          >
                            保存
                          </button>
                          <button
                            className="dsh-btn !h-7 !px-2"
                            onClick={() => setEditingKeyId(null)}
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <span className="text-[var(--dsw-label-secondary)]">{acc.maskedKey}</span>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <span className={`dsh-badge ${badge.cls}`}>{badge.label}</span>
                      {acc.lastError && (
                        <div className="text-[10.5px] text-red-400 mt-0.5 max-w-[220px] truncate" title={acc.lastError}>
                          {acc.lastError}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right">
                      <input
                        type="number"
                        min={1}
                        max={25}
                        value={acc.qpsLimit}
                        onChange={async (e) => {
                          const q = Number(e.target.value) || 3;
                          await window.fdc.updateAccount(acc.id, {
                            qpsLimit: q,
                            concurrencyLimit: q,
                          });
                          await onRefreshAccounts();
                        }}
                        className="dsh-input !h-7 w-14 text-center"
                      />
                    </td>
                    <td className="py-3 px-3 text-right text-[var(--dsw-label-secondary)]">
                      {acc.avgLatencyMs !== null ? `${acc.avgLatencyMs} ms` : '--'}
                    </td>
                    <td className="py-3 px-3 text-right">
                      <span>{acc.todayRequests}</span>
                      <span className="text-[var(--dsw-label-tertiary)]"> / {acc.rateLimitHits}</span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          className="dsh-btn !h-7 !px-2 !text-xs"
                          onClick={() =>
                            window.fdc.openIsolatedThsPortal({
                              accountId: acc.id,
                              label: acc.label,
                              partitionId: acc.partitionId,
                            })
                          }
                          title="打开该账号专属隔离 Cookie 的同花顺扶摇后台"
                        >
                          <QrCode size={12} />
                          <span>扫码后台</span>
                        </button>
                        <button
                          className="dsh-btn !h-7 !px-2 !text-xs"
                          onClick={() => {
                            setEditingKeyId(acc.id);
                            setEditingKeyVal('');
                          }}
                        >
                          <KeyRound size={12} />
                          <span>填Key</span>
                        </button>
                        <button
                          className="dsh-btn !h-7 !px-2 !text-xs"
                          onClick={async () => {
                            await window.fdc.checkAccount(acc.id).catch((e) => flash(e.message));
                            await onRefreshAccounts();
                          }}
                        >
                          <RefreshCw size={12} />
                          <span>测速</span>
                        </button>
                        <button
                          className="dsh-btn !h-7 !px-2 !text-red-500"
                          onClick={async () => {
                            await window.fdc.removeAccount(acc.id);
                            await onRefreshAccounts();
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}

              {accounts.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-[var(--dsw-label-tertiary)]">
                    账号池暂为空。点击上方「新建隔离会话并扫码签发」可免串号扫码获取多个同花顺官方 API Key。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Multi-Concurrent Data Sync Tasks Workbench */}
      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-7 dsh-card p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h3 className="text-sm font-semibold flex items-center gap-2">
              <Zap size={15} className="text-[var(--dsw-brand)]" />
              <span>多并发数据采集与本地 DuckDB 同步任务</span>
            </h3>
            {localStats && (
              <span className="text-[11px] text-[var(--dsw-label-secondary)] tabular-nums">
                日K跨度: <strong>{fmtYmd(localStats.earliestBarDateMs)}</strong> ~{' '}
                <strong>{fmtYmd(localStats.latestBarDateMs)}</strong> · 最新就绪{' '}
                <strong>{localStats.upToDateBarStocks.toLocaleString()}</strong> /{' '}
                {localStats.dailyBarStocks.toLocaleString()} 股 · 复权事件{' '}
                <strong>{localStats.adjustmentEventCount.toLocaleString()}</strong> 条
              </span>
            )}
          </div>

          {localStats &&
            !localStats.isDemoData &&
            (localStats.mixedAdjustBarCount > 0 ||
              localStats.adjustmentEventCount === 0 ||
              (localStats.dailyBarStocks > 0 && localStats.dailyBarStocks < 1000)) && (
              <div className="px-3 py-2 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs flex items-center justify-between gap-2 flex-wrap">
                <span className="text-amber-400">
                  数仓完整性提示：
                  {localStats.mixedAdjustBarCount > 0
                    ? `检测到 ${localStats.mixedAdjustBarCount.toLocaleString()} 条历史混杂复权日K；`
                    : ''}
                  {localStats.adjustmentEventCount === 0 ? '尚未入库全市场除权除息复权事件；' : ''}
                  {localStats.dailyBarStocks > 0 && localStats.dailyBarStocks < 1000
                    ? `当前仅 ${localStats.dailyBarStocks} 只股票含日K；`
                    : ''}
                  建议运行一次「智能日K自动同步」完成无断层校准。
                </span>
                <button
                  disabled={isRunning}
                  onClick={() => triggerSync('auto_kline_sync')}
                  className="dsh-btn !h-7 !px-2.5 !text-xs"
                >
                  <span>一键校准自愈</span>
                </button>
              </div>
            )}

          <div className="grid grid-cols-2 gap-3">
            <div className="p-3 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] flex flex-col justify-between gap-2">
              <div>
                <div className="font-semibold text-xs">① 全市场实时行情 + 估值 + 竞价流通市值</div>
                <p className="text-[11.5px] text-[var(--dsw-label-secondary)] mt-1">
                  自动分片（100只/批）并发拉取全 A 最新价、VWAP、PE/PB/PS/PCF 估值以及公开集合竞价流通市值与真实换手率。
                </p>
              </div>
              <button
                disabled={isRunning}
                onClick={() => triggerSync('snapshots')}
                className="dsh-btn dsh-btn-primary w-full"
              >
                <Zap size={13} />
                <span>启动多并发快照采集</span>
              </button>
            </div>

            <div className="p-3 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] flex flex-col justify-between gap-2">
              <div>
                <div className="font-semibold text-xs">② 智能日 K 自动同步 (增量 + 断层保护 + 复权)</div>
                <p className="text-[11.5px] text-[var(--dsw-label-secondary)] mt-1">
                  对标官方 marketdb auto-sync：落后 &le;7 交易日走 10 日增量无缝合并，&gt;7 日或检测到断层自动升级 10 年全量并刷新复权因子。
                </p>
              </div>
              <button
                disabled={isRunning}
                onClick={() => triggerSync('auto_kline_sync')}
                className="dsh-btn dsh-btn-soft w-full"
              >
                <HardDriveDownload size={13} />
                <span>智能日 K 与复权同步 (推荐)</span>
              </button>
            </div>

            <div className="p-3 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] flex flex-col justify-between gap-2">
              <div>
                <div className="font-semibold text-xs">③ 全市场 10 年历史日 K + 复权建库</div>
                <p className="text-[11.5px] text-[var(--dsw-label-secondary)] mt-1">
                  首次完整建库专用：直拉全市场 10 年 ~945 万行 Parquet 历史日 K 及除权除息复权事件入库。
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  disabled={isRunning}
                  onClick={() => triggerSync('market_dump_full')}
                  className="dsh-btn flex-1"
                >
                  <span>10年全量日K</span>
                </button>
                <button
                  disabled={isRunning}
                  onClick={() => triggerSync('adjustment_factors')}
                  className="dsh-btn"
                >
                  <span>复权事件</span>
                </button>
              </div>
            </div>

            <div className="p-3 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] flex flex-col justify-between gap-2">
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-xs">④ 财务三表与五维指标并发采集</span>
                  <select
                    value={finScope}
                    onChange={(e) => setFinScope(e.target.value as any)}
                    className="text-[11px] px-1.5 py-0.5 rounded border border-[var(--dsw-border)] bg-[var(--dsw-bg-layer-2)]"
                  >
                    <option value="watchlist">自选股池</option>
                    <option value="top200">成交额前200股</option>
                    <option value="all">全市场 A 股</option>
                  </select>
                </div>
                <p className="text-[11.5px] text-[var(--dsw-label-secondary)] mt-1">
                  多账号并发批量拉取合并利润表、资产负债表、现金流量表（10只/批）及最新24项五维能力指标。
                </p>
              </div>
              <button
                disabled={isRunning}
                onClick={() => triggerSync('financials_batch')}
                className="dsh-btn w-full"
              >
                <FileSpreadsheet size={13} />
                <span>并发采集财报与五维指标</span>
              </button>
            </div>

            <div className="p-3 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] flex flex-col justify-between gap-2">
              <div>
                <div className="font-semibold text-xs">⑤ 公开特色盘面数据 (涨跌停/龙虎榜/热榜)</div>
                <p className="text-[11.5px] text-[var(--dsw-label-secondary)] mt-1">
                  同步涨停/跌停/炸板池、连板高度与封单额、公开龙虎榜机构/游资净买、同花顺热榜飙升榜及盘面异动池。
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  disabled={isRunning}
                  onClick={() => triggerSync('special_market_data')}
                  className="dsh-btn dsh-btn-soft flex-1"
                >
                  <Activity size={13} />
                  <span>同步特色盘面榜单</span>
                </button>
                <button
                  disabled={isRunning}
                  onClick={() => triggerSync('auction_snapshot')}
                  className="dsh-btn"
                  title="仅快速重刷全市场 9:15-9:25 集合竞价与流通市值快照"
                >
                  <span>竞价专项</span>
                </button>
              </div>
            </div>

            <div className="p-3 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] flex flex-col justify-between gap-2">
              <div>
                <div className="font-semibold text-xs">⑥ 同花顺行业与概念指数同步</div>
                <p className="text-[11.5px] text-[var(--dsw-label-secondary)] mt-1">
                  同步公开同花顺行业/概念指数目录、板块最新涨跌幅及行业成分股映射，赋能同行业中性化因子打分。
                </p>
              </div>
              <button
                disabled={isRunning}
                onClick={() => triggerSync('ths_indices_sectors')}
                className="dsh-btn w-full"
              >
                <RefreshCw size={13} />
                <span>同步行业/概念指数与成分归属</span>
              </button>
            </div>
          </div>
        </div>

        {/* Live Sync Job Telemetry Console */}
        <div className="col-span-5 dsh-card p-4 flex flex-col justify-between">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold">并发调度实时遥测日志</span>
              {isRunning && (
                <button
                  onClick={() => window.fdc.cancelSyncTask()}
                  className="dsh-btn !h-7 !px-2.5 !bg-red-500 !border-red-500 !text-white"
                >
                  <Square size={11} />
                  <span>中止任务</span>
                </button>
              )}
            </div>

            {activeJob ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium truncate">{activeJob.title}</span>
                  <span className="tabular-nums font-semibold text-[var(--dsw-brand-text)]">
                    {activeJob.percent}% ({activeJob.requestsPerSec} units/s)
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-[var(--dsw-bg-layer-3)] overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      activeJob.status === 'failed'
                        ? 'bg-red-500'
                        : activeJob.status === 'completed'
                          ? 'bg-emerald-500'
                          : 'bg-[var(--dsw-brand)]'
                    }`}
                    style={{ width: `${activeJob.percent}%` }}
                  />
                </div>
                <div className="text-[11.5px] text-[var(--dsw-label-secondary)]">
                  {activeJob.message}
                </div>
              </div>
            ) : (
              <div className="text-xs text-[var(--dsw-label-tertiary)]">
                当前空闲中。选择左侧任意采集任务后，账号池调度器会自动分配多账号并发通道并在此实时打印吞吐与故障转移日志。
              </div>
            )}
          </div>

          <div className="mt-3 h-48 rounded-lg border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] p-2.5 font-mono text-[11px] overflow-y-auto text-[var(--dsw-label-secondary)] space-y-1">
            {(activeJob?.logs ?? ['[系统就绪] 等待启动多账号并发采集任务...']).map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
