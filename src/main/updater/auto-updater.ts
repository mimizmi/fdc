import { app, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { UpdaterState } from '../../shared/types';

export const GITHUB_REPO_OWNER = 'mimizmi';
export const GITHUB_REPO_NAME = 'fdc';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}`;

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) > (pb[i] ?? 0)) return 1;
    if ((pa[i] ?? 0) < (pb[i] ?? 0)) return -1;
  }
  return 0;
}

export class FdcAutoUpdater {
  private state: UpdaterState;
  private onStateChange?: (state: UpdaterState) => void;
  private latestReleaseHtmlUrl?: string;

  constructor(onStateChange?: (state: UpdaterState) => void) {
    this.onStateChange = onStateChange;
    this.state = {
      currentVersion: app.getVersion(),
      repoUrl: GITHUB_REPO_URL,
      status: 'idle',
    };
    this.setupPackagedUpdater();
  }

  getState(): UpdaterState {
    return this.state;
  }

  private emit(patch: Partial<UpdaterState>): UpdaterState {
    this.state = { ...this.state, ...patch };
    this.onStateChange?.(this.state);
    return this.state;
  }

  private setupPackagedUpdater(): void {
    if (!app.isPackaged) return;

    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on('checking-for-update', () => {
      this.emit({ status: 'checking', message: '正在连接 GitHub Releases 检测新版本...' });
    });

    autoUpdater.on('update-available', (info) => {
      const notes =
        typeof info.releaseNotes === 'string'
          ? info.releaseNotes
          : Array.isArray(info.releaseNotes)
            ? info.releaseNotes.map((n) => n.note).join('\n')
            : '';
      this.emit({
        status: 'available',
        latestVersion: info.version,
        releaseDate: info.releaseDate,
        releaseNotes: notes || `发现新版本 v${info.version}`,
        message: `检测到新版本 v${info.version}，可一键下载更新`,
      });
    });

    autoUpdater.on('update-not-available', (info) => {
      this.emit({
        status: 'not-available',
        latestVersion: info?.version || this.state.currentVersion,
        message: '当前已是最新正式版本',
      });
    });

    autoUpdater.on('download-progress', (prog) => {
      this.emit({
        status: 'downloading',
        downloadPercent: Number(prog.percent.toFixed(1)),
        bytesPerSecond: Math.round(prog.bytesPerSecond),
        message: `正在下载更新包 (${prog.percent.toFixed(1)}%)...`,
      });
    });

    autoUpdater.on('update-downloaded', (info) => {
      this.emit({
        status: 'downloaded',
        latestVersion: info.version,
        downloadPercent: 100,
        message: `v${info.version} 更新包已准备就绪，点击「立即重启并安装」完成升级`,
      });
    });

    autoUpdater.on('error', (err) => {
      this.emit({
        status: 'error',
        message: `更新检测异常: ${err?.message || String(err)}`,
      });
    });
  }

  async checkForUpdates(): Promise<UpdaterState> {
    this.emit({ status: 'checking', message: '正在查询 GitHub Releases 最新版本...' });

    if (app.isPackaged) {
      try {
        await autoUpdater.checkForUpdates();
        return this.state;
      } catch (err) {
        return this.emit({
          status: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Unpacked / Dev mode: query GitHub REST API directly so update detection works everywhere
    try {
      const resp = await fetch(
        `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'FDC-Desktop-Updater',
          },
        },
      );
      if (resp.status === 404) {
        return this.emit({
          status: 'not-available',
          latestVersion: this.state.currentVersion,
          message: '当前仓库尚未发布首个 GitHub Release（当前运行已是最新开发版）',
        });
      }
      if (!resp.ok) {
        throw new Error(`GitHub API HTTP ${resp.status}`);
      }
      const release = (await resp.json()) as {
        tag_name: string;
        body?: string;
        published_at?: string;
        html_url?: string;
      };
      const latestVer = (release.tag_name || '').replace(/^v/i, '');
      this.latestReleaseHtmlUrl = release.html_url;

      if (latestVer && compareSemver(latestVer, this.state.currentVersion) > 0) {
        return this.emit({
          status: 'available',
          latestVersion: latestVer,
          releaseDate: release.published_at,
          releaseNotes: release.body || `GitHub Release v${latestVer}`,
          message: `发现新版本 v${latestVer}（当前开发模式点击下载将打开 Release 安装包页；打包安装版支持应用内静默增量升级）`,
        });
      }

      return this.emit({
        status: 'not-available',
        latestVersion: latestVer || this.state.currentVersion,
        message: `当前版本 v${this.state.currentVersion} 已是最新`,
      });
    } catch (err) {
      return this.emit({
        status: 'error',
        message: `连接 GitHub Releases 失败: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  async downloadUpdate(): Promise<UpdaterState> {
    if (app.isPackaged) {
      this.emit({ status: 'downloading', downloadPercent: 0, message: '开始下载增量更新包...' });
      await autoUpdater.downloadUpdate();
      return this.state;
    }
    await shell.openExternal(this.latestReleaseHtmlUrl || `${GITHUB_REPO_URL}/releases`);
    return this.state;
  }

  quitAndInstall(): void {
    if (app.isPackaged) {
      autoUpdater.quitAndInstall(false, true);
    } else {
      shell.openExternal(this.latestReleaseHtmlUrl || `${GITHUB_REPO_URL}/releases`);
    }
  }
}
