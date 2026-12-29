import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import type {
  DeepSeekAccountSignInPhase,
  DeepSeekAccountState,
  DeepSeekWalletItem,
} from '../../shared/types';
import { JsonStateStore, SecretStore } from '../security/secret-store';

const PLATFORM_ORIGIN = 'https://platform.deepseek.com';
const ACCOUNT_TOKEN_HEADER = 'x-dsh-auth-token';
const HARNESS_CLIENT_VERSION = '0.4.0';
const SECRET_ACCOUNT_TOKEN_KEY = 'deepseek:official-account:token';

function buildPlatformClientHeaders(): Record<string, string> {
  const plat = process.platform;
  const clientPlatform =
    plat === 'win32' ? 'desktop-win' : plat === 'darwin' ? 'desktop-mac' : 'desktop-linux';
  const tzOffsetSec = -new Date().getTimezoneOffset() * 60;
  return {
    'x-client-bundle-id': '',
    'x-client-platform': clientPlatform,
    'x-client-version': HARNESS_CLIENT_VERSION,
    'x-client-locale': 'zh_CN',
    'x-client-timezone-offset': String(tzOffsetSec),
  };
}

export function buildDeepSeekAccountInferenceHeaders(token: string): Record<string, string> {
  const plat = process.platform;
  const clientPlatform =
    plat === 'win32' ? 'desktop-win' : plat === 'darwin' ? 'desktop-mac' : 'desktop-linux';
  return {
    'x-client-platform': clientPlatform,
    'x-client-version': HARNESS_CLIENT_VERSION,
    [ACCOUNT_TOKEN_HEADER]: token,
  };
}

interface StoredDeviceState {
  deviceId: string;
  cachedProfile: DeepSeekAccountState['profile'];
  cachedBalance: DeepSeekAccountState['balance'];
}

/**
 * 1:1 implementation of DeepSeek Harness (`packages/account/deepseek-account`):
 * - PKCE S256 + Local Loopback HTTP `/oauth/callback` browser authorization against `https://platform.deepseek.com/auth-api/v0/dsh/auth_init` & `auth_exchange`
 * - Profile lookup via `/auth-api/v0/users/current`
 * - Wallet recharge & bonus balance lookup via `/api/v0/users/get_user_summary`
 * - Background revocation on sign-out via `/auth-api/v0/users/logout`
 */
export class DeepSeekOfficialAccountService {
  private secrets: SecretStore;
  private store: JsonStateStore<StoredDeviceState>;
  private openExternalUrl: (url: string) => Promise<void>;
  private onStateChanged?: (state: DeepSeekAccountState) => void;

  private phase: DeepSeekAccountSignInPhase = 'idle';
  private attemptId?: string;
  private authorizeUrl?: string;
  private lastError?: string;
  private activeAttempt: {
    id: string;
    controller: AbortController;
    server: http.Server;
    authorizeId?: string;
    verifier: string;
  } | null = null;

  constructor(deps: {
    dataDir: string;
    secrets: SecretStore;
    openExternalUrl: (url: string) => Promise<void>;
    onStateChanged?: (state: DeepSeekAccountState) => void;
  }) {
    this.secrets = deps.secrets;
    this.openExternalUrl = deps.openExternalUrl;
    this.onStateChanged = deps.onStateChanged;
    this.store = new JsonStateStore<StoredDeviceState>(deps.dataDir, 'deepseek-account-meta.json', {
      deviceId: crypto.randomUUID(),
      cachedProfile: null,
      cachedBalance: null,
    });
  }

  setListener(cb: (state: DeepSeekAccountState) => void): void {
    this.onStateChanged = cb;
  }

  getToken(): string | null {
    return this.secrets.getSecret(SECRET_ACCOUNT_TOKEN_KEY);
  }

  getState(): DeepSeekAccountState {
    const token = this.getToken();
    const meta = this.store.get();
    return {
      signedIn: Boolean(token),
      phase: token && this.phase === 'idle' ? 'succeeded' : this.phase,
      attemptId: this.attemptId,
      authorizeUrl: this.authorizeUrl,
      error: this.lastError,
      profile: token ? meta.cachedProfile : null,
      balance: token ? meta.cachedBalance : null,
      links: {
        accountUrl: `${PLATFORM_ORIGIN}/profile`,
        usageUrl: `${PLATFORM_ORIGIN}/usage`,
        topUpUrl: `${PLATFORM_ORIGIN}/top_up`,
      },
    };
  }

  private notify(): DeepSeekAccountState {
    const st = this.getState();
    this.onStateChanged?.(st);
    return st;
  }

  private async platformPost(
    method: 'auth_init' | 'auth_exchange' | 'auth_cancel',
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<any> {
    const resp = await fetch(`${PLATFORM_ORIGIN}/auth-api/v0/dsh/${method}`, {
      method: 'POST',
      headers: {
        ...buildPlatformClientHeaders(),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });
    if (!resp.ok) {
      throw new Error(`DeepSeek 平台授权接口异常 (HTTP ${resp.status})`);
    }
    const json = (await resp.json()) as {
      code: number;
      msg?: string;
      data?: { biz_code: number; biz_msg?: string; biz_data: any };
    };
    if (json.code !== 0 || !json.data || json.data.biz_code !== 0) {
      throw new Error(json.data?.biz_msg || json.msg || 'DeepSeek 授权协议校验失败');
    }
    return json.data.biz_data;
  }

  private async platformAccountGet(
    endpointPath: '/auth-api/v0/users/current' | '/api/v0/users/get_user_summary',
    token: string,
  ): Promise<any> {
    const resp = await fetch(`${PLATFORM_ORIGIN}${endpointPath}`, {
      method: 'GET',
      headers: {
        ...buildPlatformClientHeaders(),
        [ACCOUNT_TOKEN_HEADER]: token,
      },
    });
    if (resp.status === 401) {
      this.secrets.deleteSecret(SECRET_ACCOUNT_TOKEN_KEY);
      this.store.update({ cachedProfile: null, cachedBalance: null });
      this.phase = 'expired';
      this.lastError = 'DeepSeek 登录凭证已过期，请重新登录';
      this.notify();
      throw new Error('登录状态已过期');
    }
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const json = (await resp.json()) as {
      code: number;
      data?: { biz_code: number; biz_data: any };
    };
    if (json.code === 40003) {
      this.secrets.deleteSecret(SECRET_ACCOUNT_TOKEN_KEY);
      this.store.update({ cachedProfile: null, cachedBalance: null });
      this.phase = 'expired';
      this.notify();
      throw new Error('登录凭证已失效');
    }
    if (json.code !== 0 || !json.data || json.data.biz_code !== 0) {
      throw new Error('读取账号详情失败');
    }
    return json.data.biz_data;
  }

  async refreshDetails(): Promise<DeepSeekAccountState> {
    const token = this.getToken();
    if (!token) return this.getState();

    const [profRes, balRes] = await Promise.allSettled([
      this.platformAccountGet('/auth-api/v0/users/current', token),
      this.platformAccountGet('/api/v0/users/get_user_summary', token),
    ]);

    const patch: Partial<StoredDeviceState> = {};
    if (profRes.status === 'fulfilled' && profRes.value) {
      const u = profRes.value;
      patch.cachedProfile = {
        id: u.id ?? null,
        name: u.id_profile?.name || u.email || u.mobile || 'DeepSeek 用户',
        contact: u.mobile || u.mobile_number || u.email || null,
        avatarUrl: u.id_profile?.picture || null,
      };
    }
    if (balRes.status === 'fulfilled' && balRes.value) {
      const b = balRes.value;
      const mapWallets = (arr: any[]): DeepSeekWalletItem[] =>
        Array.isArray(arr)
          ? arr
              .filter((w) => (w.currency === 'CNY' || w.currency === 'USD') && typeof w.balance === 'string')
              .map((w) => ({ currency: w.currency, balance: w.balance }))
          : [];
      patch.cachedBalance = {
        normalWallets: mapWallets(b.normal_wallets),
        bonusWallets: mapWallets(b.bonus_wallets),
      };
    }
    if (Object.keys(patch).length > 0) {
      this.store.update(patch);
    }
    return this.notify();
  }

  async startSignIn(): Promise<DeepSeekAccountState> {
    if (
      this.activeAttempt &&
      (this.phase === 'initializing' || this.phase === 'waiting-browser' || this.phase === 'exchanging')
    ) {
      if (this.authorizeUrl) {
        await this.openExternalUrl(this.authorizeUrl);
      }
      return this.getState();
    }

    const attemptId = crypto.randomUUID();
    const verifier = crypto.randomBytes(32).toString('base64url');
    const stateParam = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const controller = new AbortController();

    this.phase = 'initializing';
    this.attemptId = attemptId;
    this.authorizeUrl = undefined;
    this.lastError = undefined;

    const callbackHolder: { res: http.ServerResponse | null } = { res: null };
    let resolveCode!: (code: string) => void;
    let rejectCode!: (err: Error) => void;
    const codePromise = new Promise<string>((res, rej) => {
      resolveCode = res;
      rejectCode = rej;
    });
    void codePromise.catch(() => undefined);

    const server = http.createServer((req, res) => {
      try {
        const u = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
        if (req.method !== 'GET' || u.pathname !== '/oauth/callback') {
          res.writeHead(404).end();
          return;
        }
        const receivedCode = u.searchParams.get('code') || '';
        const receivedState = u.searchParams.get('state') || '';
        const stateMatch =
          Buffer.byteLength(receivedState) === Buffer.byteLength(stateParam) &&
          crypto.timingSafeEqual(Buffer.from(receivedState), Buffer.from(stateParam));

        if (!stateMatch || !receivedCode) {
          res.writeHead(400, { 'cache-control': 'no-store' }).end('Invalid OAuth state or code');
          return;
        }
        callbackHolder.res = res;
        resolveCode(receivedCode);
      } catch {
        res.writeHead(400).end();
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const callbackOrigin = `http://127.0.0.1:${port}`;
    const redirectUri = `${callbackOrigin}/oauth/callback`;

    this.activeAttempt = {
      id: attemptId,
      controller,
      server,
      verifier,
    };
    this.notify();

    // Run async browser authorization & token exchange in background
    void (async () => {
      const timeoutTimer = setTimeout(() => {
        controller.abort();
        rejectCode(new Error('浏览器登录授权超时，请重试'));
      }, 10 * 60 * 1000);

      controller.signal.addEventListener(
        'abort',
        () => rejectCode(new Error('已取消登录')),
        { once: true },
      );

      try {
        const initData = await this.platformPost(
          'auth_init',
          {
            code_challenge: challenge,
            code_challenge_method: 'S256',
            state: stateParam,
            redirect_uri: redirectUri,
            locale: 'zh_CN',
            login_source: 'desktop',
          },
          controller.signal,
        );

        const authUrl = String(initData.authorize_url || '');
        if (!authUrl.startsWith(`${PLATFORM_ORIGIN}/dsh/authorize`)) {
          throw new Error('返回的授权地址不在官方白名单内');
        }
        if (this.activeAttempt) {
          this.activeAttempt.authorizeId = String(initData.authorize_id || '');
        }

        this.phase = 'waiting-browser';
        this.authorizeUrl = authUrl;
        this.notify();

        await this.openExternalUrl(authUrl);

        const code = await codePromise;
        controller.signal.throwIfAborted();

        this.phase = 'exchanging';
        this.notify();

        let deviceId = this.store.get().deviceId;
        if (!deviceId) {
          deviceId = crypto.randomUUID();
          this.store.update({ deviceId });
        }

        const exch = await this.platformPost(
          'auth_exchange',
          {
            code,
            code_verifier: verifier,
            redirect_uri: redirectUri,
            device_id: deviceId,
            device_model: `${os.platform()}-${os.arch()}`,
            os_version: `${os.platform()} ${os.release()}`,
          },
          controller.signal,
        );

        const token = String(exch.token || '');
        if (!token) throw new Error('未获取到有效授权凭证');

        const completionUrl = new URL(
          String(exch.authorized_url || `${PLATFORM_ORIGIN}/dsh/authorized`),
        );
        completionUrl.searchParams.set('login_source', 'desktop');

        if (callbackHolder.res && !callbackHolder.res.writableEnded) {
          callbackHolder.res.writeHead(302, {
            location: completionUrl.href,
            'cache-control': 'no-store',
          });
          callbackHolder.res.end();
        }

        this.secrets.setSecret(SECRET_ACCOUNT_TOKEN_KEY, token);
        if (exch.user) {
          const u = exch.user;
          this.store.update({
            cachedProfile: {
              id: u.id ?? null,
              name: u.id_profile?.name || u.email || u.mobile || 'DeepSeek 用户',
              contact: u.mobile || u.mobile_number || u.email || null,
              avatarUrl: u.id_profile?.picture || null,
            },
          });
        }

        this.phase = 'succeeded';
        this.authorizeUrl = undefined;
        this.lastError = undefined;
        this.notify();
        await this.refreshDetails();
      } catch (err) {
        if (callbackHolder.res && !callbackHolder.res.writableEnded) {
          callbackHolder.res.writeHead(204, { 'cache-control': 'no-store' }).end();
        }
        if (controller.signal.aborted) {
          this.phase = 'cancelled';
        } else {
          this.phase = 'failed';
          this.lastError = err instanceof Error ? err.message : String(err);
        }
        this.authorizeUrl = undefined;
        this.notify();
      } finally {
        clearTimeout(timeoutTimer);
        try {
          server.close();
        } catch {
          // ignore
        }
        if (this.activeAttempt?.id === attemptId) {
          this.activeAttempt = null;
        }
      }
    })();

    return this.getState();
  }

  async cancelSignIn(): Promise<DeepSeekAccountState> {
    if (this.activeAttempt) {
      const { controller, server, authorizeId, verifier } = this.activeAttempt;
      controller.abort();
      try {
        server.close();
      } catch {
        // ignore
      }
      if (authorizeId) {
        void this.platformPost('auth_cancel', {
          authorize_id: authorizeId,
          code_verifier: verifier,
        }).catch(() => undefined);
      }
      this.activeAttempt = null;
    }
    this.phase = 'idle';
    this.authorizeUrl = undefined;
    return this.notify();
  }

  async signOut(): Promise<DeepSeekAccountState> {
    await this.cancelSignIn();
    const token = this.getToken();
    this.secrets.deleteSecret(SECRET_ACCOUNT_TOKEN_KEY);
    this.store.update({ cachedProfile: null, cachedBalance: null });
    this.phase = 'idle';
    this.lastError = undefined;

    if (token) {
      void fetch(`${PLATFORM_ORIGIN}/auth-api/v0/users/logout`, {
        method: 'POST',
        headers: {
          ...buildPlatformClientHeaders(),
          [ACCOUNT_TOKEN_HEADER]: token,
        },
      }).catch(() => undefined);
    }
    return this.notify();
  }
}
