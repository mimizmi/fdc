import React, { useEffect, useState } from 'react';
import {
  BrainCircuit,
  RefreshCw,
  Github,
  DownloadCloud,
  CheckCircle2,
  Database,
  ExternalLink,
  KeyRound,
} from 'lucide-react';
import type {
  DbCoverageStats,
  DeepSeekSettings,
  UpdaterState,
} from '../../shared/types';

interface Props {
  updaterState: UpdaterState | null;
  dbStats: DbCoverageStats | null;
  onUpdaterStateChanged: (st: UpdaterState) => void;
}

export const SettingsUpdaterView: React.FC<Props> = ({
  updaterState,
  dbStats,
  onUpdaterStateChanged,
}) => {
  const [settings, setSettings] = useState<DeepSeekSettings | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState('https://api.deepseek.com');
  const [modelInput, setModelInput] = useState('deepseek-chat');
  const [thinkingEnabled, setThinkingEnabled] = useState(true);
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([
    'deepseek-chat',
    'deepseek-reasoner',
  ]);
  const [testingConn, setTestingConn] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    window.fdc.getAiSettings().then((s) => {
      setSettings(s);
      setBaseUrlInput(s.baseURL);
      setModelInput(s.model);
      setThinkingEnabled(s.thinkingEnabled);
    });
  }, []);

  const handleSaveAi = async () => {
    const updated = await window.fdc.updateAiSettings({
      baseURL: baseUrlInput,
      model: modelInput,
      thinkingEnabled,
      ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
    });
    setSettings(updated);
    setApiKeyInput('');
    setMsg('DeepSeek 模型接入配置已加密保存');
    setTimeout(() => setMsg(null), 3500);
  };

  const handleDiscoverModels = async () => {
    if (apiKeyInput.trim()) {
      await handleSaveAi();
    }
    setTestingConn(true);
    try {
      const res = await window.fdc.discoverAiModels();
      setDiscoveredModels(res.models);
      if (res.ok) {
        setMsg(`连接成功！官方端点在线可用模型: ${res.models.join(', ')}`);
      } else {
        setMsg(`探测提示: ${res.error}`);
      }
    } finally {
      setTestingConn(false);
    }
  };

  const handleCheckUpdate = async () => {
    const next = await window.fdc.checkForUpdates();
    onUpdaterStateChanged(next);
  };

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto space-y-5">
        {msg && (
          <div className="px-4 py-2.5 rounded-xl bg-[var(--dsw-brand-soft)] text-[var(--dsw-brand-text)] text-xs flex items-center gap-2">
            <CheckCircle2 size={14} />
            <span>{msg}</span>
          </div>
        )}

        {/* DeepSeek Official Model Configuration */}
        <div className="dsh-card p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <BrainCircuit size={16} className="text-[var(--dsw-brand)]" />
                <span>DeepSeek 官方模型与兼容 API 接入配置</span>
              </h2>
              <p className="text-xs text-[var(--dsw-label-secondary)] mt-0.5">
                参照 DeepSeek Harness <code className="font-mono">llm-deepseek-api-key</code>{' '}
                路由实现，默认直连 DeepSeek 官方平台，支持{' '}
                <code className="font-mono">deepseek-reasoner</code> 思考链与多轮插件工具调用。
              </p>
            </div>
            <button
              className="dsh-btn !text-xs"
              onClick={() => window.fdc.openExternal('https://platform.deepseek.com/api_keys')}
            >
              <ExternalLink size={12} />
              <span>获取 DeepSeek 官方 Key</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                API Base URL（默认官方 <code className="font-mono">https://api.deepseek.com</code>）
              </label>
              <input
                value={baseUrlInput}
                onChange={(e) => setBaseUrlInput(e.target.value)}
                className="dsh-input w-full font-mono"
              />
            </div>

            <div>
              <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                API Key（当前状态:{' '}
                <span className="font-mono text-[var(--dsw-brand-text)]">
                  {settings?.maskedApiKey || '未配置'}
                </span>
                ）
              </label>
              <div className="relative">
                <KeyRound
                  size={13}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--dsw-label-tertiary)]"
                />
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="粘贴 sk-... 更新密钥（留空保持原密钥不变）"
                  className="dsh-input w-full !pl-8 font-mono"
                />
              </div>
            </div>

            <div>
              <label className="text-xs text-[var(--dsw-label-secondary)] block mb-1">
                默认对话模型
              </label>
              <div className="flex gap-2">
                <input
                  list="deepseek-models-list"
                  value={modelInput}
                  onChange={(e) => setModelInput(e.target.value)}
                  className="dsh-input flex-1 font-mono"
                />
                <datalist id="deepseek-models-list">
                  {discoveredModels.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
                <button
                  className="dsh-btn"
                  disabled={testingConn}
                  onClick={handleDiscoverModels}
                >
                  <RefreshCw size={12} className={testingConn ? 'animate-spin' : ''} />
                  <span>连通测速 & 拉取模型</span>
                </button>
              </div>
            </div>

            <div className="flex items-end pb-1">
              <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={thinkingEnabled}
                  onChange={(e) => setThinkingEnabled(e.target.checked)}
                  className="accent-[var(--dsw-brand)]"
                />
                <span>默认开启深度思考模式（自动路由至 deepseek-reasoner 展示完整推理链）</span>
              </label>
            </div>
          </div>

          <div className="flex justify-end pt-1">
            <button className="dsh-btn dsh-btn-primary" onClick={handleSaveAi}>
              保存 AI 模型设置
            </button>
          </div>
        </div>

        {/* GitHub Auto-Update & Release Distribution */}
        <div className="dsh-card p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Github size={16} className="text-[var(--dsw-brand)]" />
                <span>GitHub 自动更新检测与安装分发</span>
              </h2>
              <p className="text-xs text-[var(--dsw-label-secondary)] mt-0.5">
                已绑定公开仓库 <code className="font-mono">mimizmi/fdc</code>，基于{' '}
                <code className="font-mono">electron-updater</code> + GitHub Releases 实现增量差量检测与一键升级。
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                className="dsh-btn"
                onClick={() =>
                  window.fdc.openExternal(
                    updaterState?.repoUrl || 'https://github.com/mimizmi/fdc',
                  )
                }
              >
                <ExternalLink size={12} />
                <span>打开 GitHub 仓库</span>
              </button>
              <button
                className="dsh-btn dsh-btn-primary"
                disabled={updaterState?.status === 'checking'}
                onClick={handleCheckUpdate}
              >
                <RefreshCw
                  size={13}
                  className={updaterState?.status === 'checking' ? 'animate-spin' : ''}
                />
                <span>检查更新</span>
              </button>
            </div>
          </div>

          <div className="p-4 rounded-xl border border-[var(--dsw-border)] bg-[var(--dsw-bg-base)] space-y-3">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-3">
                <span>
                  当前版本:{' '}
                  <strong className="font-mono text-sm">
                    v{updaterState?.currentVersion || '0.1.0'}
                  </strong>
                </span>
                {updaterState?.latestVersion && (
                  <span className="text-[var(--dsw-label-secondary)]">
                    远端最新: <strong className="font-mono">v{updaterState.latestVersion}</strong>
                  </span>
                )}
              </div>

              {updaterState?.status === 'available' && (
                <button
                  className="dsh-btn dsh-btn-primary"
                  onClick={async () => {
                    const st = await window.fdc.downloadUpdate();
                    onUpdaterStateChanged(st);
                  }}
                >
                  <DownloadCloud size={13} />
                  <span>下载新版本 v{updaterState.latestVersion}</span>
                </button>
              )}

              {updaterState?.status === 'downloaded' && (
                <button
                  className="dsh-btn dsh-btn-primary"
                  onClick={() => window.fdc.installUpdate()}
                >
                  <DownloadCloud size={13} />
                  <span>立即重启并安装更新</span>
                </button>
              )}
            </div>

            {updaterState?.status === 'downloading' && (
              <div className="w-full h-2 rounded-full bg-[var(--dsw-bg-layer-3)] overflow-hidden">
                <div
                  className="h-full bg-[var(--dsw-brand)] transition-all"
                  style={{ width: `${updaterState.downloadPercent ?? 0}%` }}
                />
              </div>
            )}

            <div className="text-xs text-[var(--dsw-label-secondary)]">
              {updaterState?.message || '点击右上角「检查更新」查询 GitHub Releases 最新发行版。'}
            </div>

            {updaterState?.releaseNotes && (
              <pre className="p-3 rounded-lg bg-[var(--dsw-bg-layer-2)] border border-[var(--dsw-border)] text-xs whitespace-pre-wrap font-sans text-[var(--dsw-label-secondary)]">
                {updaterState.releaseNotes}
              </pre>
            )}
          </div>
        </div>

        {/* Local DuckDB Storage Info */}
        <div className="dsh-card p-5 space-y-2">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Database size={15} className="text-[var(--dsw-brand)]" />
            <span>本地 DuckDB 数仓存储位置</span>
          </h2>
          <div className="text-xs font-mono text-[var(--dsw-label-secondary)] break-all">
            {dbStats?.dbPath || '--'}
          </div>
        </div>
      </div>
    </div>
  );
};
