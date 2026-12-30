import crypto from 'node:crypto';
import type { ThsAccountStatus, ThsAccountView, ThsPoolSummary } from '../../shared/types';
import { JsonStateStore, SecretStore } from '../security/secret-store';

export const HITHINK_BASE_URL = 'https://fuyao.aicubes.cn';

export interface HiThinkApiEnvelope<T = unknown> {
  code: number;
  message: string;
  request_id?: string;
  data: T | null;
}

export class HiThinkApiError extends Error {
  readonly code: number;
  readonly httpStatus: number;
  readonly requestId?: string;

  constructor(message: string, code: number, httpStatus = 200, requestId?: string) {
    super(message);
    this.name = 'HiThinkApiError';
    this.code = code;
    this.httpStatus = httpStatus;
    this.requestId = requestId;
  }
}

interface PersistedAccountRecord {
  id: string;
  label: string;
  accountHint: string;
  partitionId: string;
  enabled: boolean;
  qpsLimit: number;
  concurrencyLimit: number;
  status: ThsAccountStatus;
  cooldownUntil: number | null;
  dailyExhaustedDate: string | null;
  todayDate: string;
  todayRequests: number;
  totalRequests: number;
  successCount: number;
  rateLimitHits: number;
  avgLatencyMs: number | null;
  lastCheckedAt: number | null;
  lastError: string | null;
  createdAt: number;
}

interface PersistedPoolState {
  accounts: PersistedAccountRecord[];
  totalFailovers: number;
}

function shanghaiDateString(nowMs = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs));
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('请求已取消'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('请求已取消'));
      },
      { once: true },
    );
  });
}

export class ThsAccountPool {
  private store: JsonStateStore<PersistedPoolState>;
  private secrets: SecretStore;
  private baseUrl: string;
  private inFlightMap = new Map<string, number>();
  private recentTimestamps = new Map<string, number[]>();
  private rrCursor = 0;

  constructor(dataDir: string, secrets: SecretStore, baseUrl?: string) {
    this.secrets = secrets;
    this.baseUrl = (baseUrl || process.env.HITHINK_BASE_URL || HITHINK_BASE_URL).replace(/\/+$/, '');
    this.store = new JsonStateStore<PersistedPoolState>(dataDir, 'ths-account-pool.json', {
      accounts: [],
      totalFailovers: 0,
    });
    this.refreshDailyCounters();
  }

  setBaseUrl(nextBaseUrl: string): void {
    this.baseUrl = (nextBaseUrl || HITHINK_BASE_URL).replace(/\/+$/, '');
  }

  private secretKeyOf(accountId: string): string {
    return `ths:apikey:${accountId}`;
  }

  private refreshDailyCounters(): void {
    const today = shanghaiDateString();
    const state = this.store.get();
    let dirty = false;
    for (const acc of state.accounts) {
      if (acc.todayDate !== today) {
        acc.todayDate = today;
        acc.todayRequests = 0;
        dirty = true;
      }
      if (acc.status === 'daily_limited' && acc.dailyExhaustedDate && acc.dailyExhaustedDate !== today) {
        acc.status = 'healthy';
        acc.dailyExhaustedDate = null;
        acc.lastError = null;
        dirty = true;
      }
      if (acc.status === 'rate_limited' && acc.cooldownUntil && Date.now() >= acc.cooldownUntil) {
        acc.status = 'healthy';
        acc.cooldownUntil = null;
        dirty = true;
      }
    }
    if (dirty) {
      this.store.update({ accounts: [...state.accounts] });
    }
  }

  listAccounts(): ThsAccountView[] {
    this.refreshDailyCounters();
    const { accounts } = this.store.get();
    return accounts.map((acc) => {
      const apiKey = this.secrets.getSecret(this.secretKeyOf(acc.id));
      const effectiveStatus: ThsAccountStatus = !acc.enabled
        ? 'disabled'
        : !apiKey
          ? 'unchecked'
          : acc.status;
      return {
        id: acc.id,
        label: acc.label,
        accountHint: acc.accountHint,
        maskedKey: SecretStore.maskSecret(apiKey),
        partitionId: acc.partitionId,
        enabled: acc.enabled,
        qpsLimit: acc.qpsLimit,
        concurrencyLimit: acc.concurrencyLimit,
        inFlight: this.inFlightMap.get(acc.id) ?? 0,
        status: effectiveStatus,
        cooldownUntil: acc.cooldownUntil,
        dailyExhaustedDate: acc.dailyExhaustedDate,
        todayRequests: acc.todayRequests,
        totalRequests: acc.totalRequests,
        successCount: acc.successCount,
        rateLimitHits: acc.rateLimitHits,
        avgLatencyMs: acc.avgLatencyMs,
        lastCheckedAt: acc.lastCheckedAt,
        lastError: acc.lastError,
        createdAt: acc.createdAt,
      };
    });
  }

  getSummary(): ThsPoolSummary {
    const list = this.listAccounts();
    const state = this.store.get();
    const enabled = list.filter((a) => a.enabled);
    const healthy = enabled.filter((a) => a.status === 'healthy' || a.status === 'unchecked');
    return {
      totalAccounts: list.length,
      enabledAccounts: enabled.length,
      healthyAccounts: healthy.length,
      rateLimitedAccounts: enabled.filter((a) => a.status === 'rate_limited').length,
      dailyLimitedAccounts: enabled.filter((a) => a.status === 'daily_limited').length,
      aggregateQpsCapacity: healthy.reduce((sum, a) => sum + a.qpsLimit, 0),
      activeInFlight: list.reduce((sum, a) => sum + a.inFlight, 0),
      todayTotalRequests: list.reduce((sum, a) => sum + a.todayRequests, 0),
      totalFailovers: state.totalFailovers,
    };
  }

  addAccount(input: {
    label: string;
    accountHint?: string;
    apiKey?: string;
    partitionId?: string;
    qpsLimit?: number;
    concurrencyLimit?: number;
  }): ThsAccountView {
    const id = crypto.randomUUID();
    const partitionId = input.partitionId || `persist:ths-account-${id.slice(0, 8)}`;
    const today = shanghaiDateString();
    const cleanKey = input.apiKey?.trim() ?? '';

    if (cleanKey) {
      this.secrets.setSecret(this.secretKeyOf(id), cleanKey);
    }

    const state = this.store.get();
    const record: PersistedAccountRecord = {
      id,
      label: input.label.trim() || `同花顺账号 #${state.accounts.length + 1}`,
      accountHint: input.accountHint?.trim() || '',
      partitionId,
      enabled: true,
      qpsLimit: Math.max(1, Math.min(20, input.qpsLimit ?? 3)),
      concurrencyLimit: Math.max(1, Math.min(16, input.concurrencyLimit ?? 3)),
      status: cleanKey ? 'unchecked' : 'unchecked',
      cooldownUntil: null,
      dailyExhaustedDate: null,
      todayDate: today,
      todayRequests: 0,
      totalRequests: 0,
      successCount: 0,
      rateLimitHits: 0,
      avgLatencyMs: null,
      lastCheckedAt: null,
      lastError: null,
      createdAt: Date.now(),
    };
    this.store.update({ accounts: [...state.accounts, record] });
    return this.listAccounts().find((a) => a.id === id)!;
  }

  batchImportKeys(rawText: string, defaultQps = 3): ThsAccountView[] {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'));

    const created: ThsAccountView[] = [];
    for (const line of lines) {
      // Supports "备注名 | API_KEY" or "备注名,API_KEY" or bare "API_KEY"
      let label = '';
      let apiKey = line;
      const sepMatch = line.match(/^([^|,:\t]+)[|,:\t]\s*(.+)$/);
      if (sepMatch && sepMatch[2].trim().length >= 10) {
        label = sepMatch[1].trim();
        apiKey = sepMatch[2].trim();
      }
      if (!apiKey) continue;
      created.push(
        this.addAccount({
          label: label || `扶摇账号 #${this.store.get().accounts.length + 1}`,
          apiKey,
          qpsLimit: defaultQps,
          concurrencyLimit: defaultQps,
        }),
      );
    }
    return created;
  }

  updateAccount(
    id: string,
    patch: {
      label?: string;
      accountHint?: string;
      apiKey?: string;
      enabled?: boolean;
      qpsLimit?: number;
      concurrencyLimit?: number;
    },
  ): ThsAccountView {
    const state = this.store.get();
    const idx = state.accounts.findIndex((a) => a.id === id);
    if (idx === -1) throw new Error('未找到对应的同花顺账号');
    const acc = { ...state.accounts[idx] };

    if (patch.label !== undefined) acc.label = patch.label.trim() || acc.label;
    if (patch.accountHint !== undefined) acc.accountHint = patch.accountHint.trim();
    if (patch.enabled !== undefined) acc.enabled = patch.enabled;
    if (patch.qpsLimit !== undefined) acc.qpsLimit = Math.max(1, Math.min(30, patch.qpsLimit));
    if (patch.concurrencyLimit !== undefined) {
      acc.concurrencyLimit = Math.max(1, Math.min(20, patch.concurrencyLimit));
    }
    if (patch.apiKey !== undefined && patch.apiKey.trim()) {
      this.secrets.setSecret(this.secretKeyOf(id), patch.apiKey.trim());
      acc.status = 'unchecked';
      acc.lastError = null;
      acc.cooldownUntil = null;
      acc.dailyExhaustedDate = null;
    }

    const next = [...state.accounts];
    next[idx] = acc;
    this.store.update({ accounts: next });
    return this.listAccounts().find((a) => a.id === id)!;
  }

  removeAccount(id: string): void {
    const state = this.store.get();
    this.secrets.deleteSecret(this.secretKeyOf(id));
    this.store.update({
      accounts: state.accounts.filter((a) => a.id !== id),
    });
  }

  async checkAccountHealth(id: string): Promise<ThsAccountView> {
    const apiKey = this.secrets.getSecret(this.secretKeyOf(id));
    if (!apiKey) {
      throw new Error('该账号槽位尚未绑定 API Key，请先扫码签发并填入 Key');
    }
    const started = Date.now();
    try {
      await this.rawFetchWithKey(
        apiKey,
        '/api/meta/tickers/search',
        { q: '600519', limit: 1 },
        id,
        started,
      );
      return this.listAccounts().find((a) => a.id === id)!;
    } catch (err) {
      const view = this.listAccounts().find((a) => a.id === id);
      if (view) return view;
      throw err;
    }
  }

  async checkAllAccounts(): Promise<ThsAccountView[]> {
    const accounts = this.listAccounts().filter((a) => a.enabled && a.maskedKey !== '未配置');
    await Promise.allSettled(accounts.map((a) => this.checkAccountHealth(a.id)));
    return this.listAccounts();
  }

  hasUsableAccount(): boolean {
    this.refreshDailyCounters();
    const { accounts } = this.store.get();
    return accounts.some((acc) => {
      if (!acc.enabled) return false;
      const key = this.secrets.getSecret(this.secretKeyOf(acc.id));
      if (!key) return false;
      return acc.status !== 'invalid' && acc.status !== 'daily_limited';
    });
  }

  getRecommendedConcurrency(): number {
    const summary = this.getSummary();
    return Math.max(1, Math.min(24, summary.healthyAccounts * 3));
  }

  /**
   * Core concurrent dispatcher across the multi-account pool:
   * - Respects per-account token-bucket QPS and max in-flight concurrency
   * - Automatically rotates across healthy accounts (least loaded + round-robin)
   * - On HTTP 429 / code=4001 `rate_limited`, puts that account in cooldown and fails over immediately
   * - On HTTP 429 / code=4001 `daily_limited`, suspends that account until 00:00 Asia/Shanghai and fails over
   */
  async request<T = unknown>(
    endpointPath: string,
    query: Record<string, string | number | boolean | undefined | null> = {},
    options: { signal?: AbortSignal; maxAttempts?: number } = {},
  ): Promise<T> {
    const maxAttempts = options.maxAttempts ?? 6;
    let lastError: Error | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (options.signal?.aborted) throw new Error('请求已取消');

      const picked = await this.acquireAccountSlot(options.signal);
      const startedAt = Date.now();
      try {
        const result = await this.rawFetchWithKey<T>(
          picked.apiKey,
          endpointPath,
          query,
          picked.record.id,
          startedAt,
          options.signal,
        );
        return result;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (err instanceof HiThinkApiError) {
          // Non-retryable client parameter errors (1xxx, 3xxx)
          if ((err.code >= 1000 && err.code < 2000) || (err.code >= 3000 && err.code < 4000)) {
            throw err;
          }
          // Account-specific auth or rate-limit errors -> increment failover counter and retry on another account!
          if (err.code === 4001 || err.httpStatus === 429 || err.code === 2001 || err.code === 2003) {
            const st = this.store.get();
            this.store.update({ totalFailovers: st.totalFailovers + 1 });
            await sleep(Math.min(1500, 180 * attempt), options.signal);
            continue;
          }
        }
        // Transient 5xxx or network failure -> bounded backoff
        if (attempt < maxAttempts) {
          await sleep(Math.min(3000, 350 * Math.pow(1.7, attempt - 1)), options.signal);
          continue;
        }
      } finally {
        const cur = this.inFlightMap.get(picked.record.id) ?? 1;
        this.inFlightMap.set(picked.record.id, Math.max(0, cur - 1));
      }
    }

    throw lastError ?? new Error('同花顺账号池暂无可用健康账号完成请求');
  }

  /**
   * Acquires a presigned Parquet Market Dump URL and streams the Parquet file to disk.
   */
  async downloadMarketDumpParquet(
    dumpType: 'daily-k' | 'daily-k-10d' | 'adjustment-factors',
    destPath: string,
    onProgress?: (downloadedBytes: number, totalBytes: number | null) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const fs = await import('node:fs');
    const signed = await this.request<{ presigned_url: string; presigned_url_expires_at: string }>(
      `/api/dump/market-dumps/${dumpType}/download-url`,
      {},
      { signal },
    );
    if (!signed?.presigned_url) {
      throw new Error(`未获取到 ${dumpType} 的预签名下载链接`);
    }

    const resp = await fetch(signed.presigned_url, { signal });
    if (!resp.ok || !resp.body) {
      throw new Error(`Parquet 下载失败 (HTTP ${resp.status})`);
    }
    const totalHeader = resp.headers.get('content-length');
    const totalBytes = totalHeader ? Number(totalHeader) : null;

    const fileStream = fs.createWriteStream(destPath);
    const reader = resp.body.getReader();
    let downloaded = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          downloaded += value.byteLength;
          fileStream.write(Buffer.from(value));
          onProgress?.(downloaded, totalBytes);
        }
      }
      await new Promise<void>((resolve, reject) => {
        fileStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
      });
    } catch (err) {
      fileStream.destroy();
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  private async acquireAccountSlot(
    signal?: AbortSignal,
  ): Promise<{ record: PersistedAccountRecord; apiKey: string }> {
    for (let waitRound = 0; waitRound < 120; waitRound++) {
      this.refreshDailyCounters();
      const { accounts } = this.store.get();
      const now = Date.now();

      const eligible: Array<{ record: PersistedAccountRecord; apiKey: string }> = [];
      let anyConfigured = false;
      let earliestCooldown = Infinity;

      for (const acc of accounts) {
        if (!acc.enabled) continue;
        const apiKey = this.secrets.getSecret(this.secretKeyOf(acc.id));
        if (!apiKey) continue;
        anyConfigured = true;

        if (acc.status === 'invalid' || acc.status === 'daily_limited') continue;
        if (acc.status === 'rate_limited' && acc.cooldownUntil && acc.cooldownUntil > now) {
          earliestCooldown = Math.min(earliestCooldown, acc.cooldownUntil - now);
          continue;
        }
        eligible.push({ record: acc, apiKey });
      }

      if (!anyConfigured) {
        throw new Error('同花顺账号池为空或尚未配置有效的 API Key，请先在「账号池」页面添加或扫码签发。');
      }

      if (eligible.length === 0) {
        if (earliestCooldown < Infinity) {
          await sleep(Math.min(1000, Math.max(120, earliestCooldown)), signal);
          continue;
        }
        throw new Error('账号池中的所有启用账号均已触发今日配额上限 (daily_limited) 或凭证失效。');
      }

      // Check QPS window & in-flight concurrency across eligible accounts
      const ordered = eligible
        .map((item, idx) => ({
          ...item,
          orderScore:
            (this.inFlightMap.get(item.record.id) ?? 0) * 100 +
            ((idx + this.rrCursor) % eligible.length),
        }))
        .sort((a, b) => a.orderScore - b.orderScore);

      for (const candidate of ordered) {
        const id = candidate.record.id;
        const inFlight = this.inFlightMap.get(id) ?? 0;
        if (inFlight >= candidate.record.concurrencyLimit) continue;

        const history = (this.recentTimestamps.get(id) ?? []).filter((t) => now - t < 1000);
        if (history.length >= candidate.record.qpsLimit) {
          this.recentTimestamps.set(id, history);
          continue;
        }

        history.push(now);
        this.recentTimestamps.set(id, history);
        this.inFlightMap.set(id, inFlight + 1);
        this.rrCursor = (this.rrCursor + 1) % Math.max(1, eligible.length);
        return candidate;
      }

      // All eligible accounts are currently at QPS/concurrency cap — wait briefly for next 100ms slot
      await sleep(110, signal);
    }

    throw new Error('等待同花顺账号池并发槽位超时，请稍后重试');
  }

  private async rawFetchWithKey<T>(
    apiKey: string,
    endpointPath: string,
    query: Record<string, string | number | boolean | undefined | null>,
    accountId: string,
    startedAt: number,
    signal?: AbortSignal,
  ): Promise<T> {
    const url = new URL(endpointPath, this.baseUrl);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }

    const resp = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'X-api-key': apiKey,
        Accept: 'application/json',
      },
      signal,
    });

    const latency = Date.now() - startedAt;
    let body: HiThinkApiEnvelope<T> | null = null;
    try {
      body = (await resp.json()) as HiThinkApiEnvelope<T>;
    } catch {
      body = null;
    }

    const code = body?.code ?? (resp.ok ? 0 : resp.status);
    const msg = body?.message ?? `HTTP ${resp.status}`;

    if (resp.ok && code === 0) {
      this.recordOutcome(accountId, { ok: true, latency });
      return body!.data as T;
    }

    // Classify account-level state according to official Financial-API error contract
    const lowerMsg = msg.toLowerCase();
    if (resp.status === 429 || code === 4001) {
      if (lowerMsg.includes('daily_limited')) {
        this.recordOutcome(accountId, {
          ok: false,
          latency,
          newStatus: 'daily_limited',
          errorMsg: '今日额度已达上限 (daily_limited)，已自动熔断至次日 00:00',
        });
      } else {
        this.recordOutcome(accountId, {
          ok: false,
          latency,
          newStatus: 'rate_limited',
          cooldownMs: 3500,
          errorMsg: '触发秒级限流 (rate_limited)，冷却退避中',
        });
      }
    } else if (code === 2001 || code === 2003 || resp.status === 401 || resp.status === 403) {
      this.recordOutcome(accountId, {
        ok: false,
        latency,
        newStatus: 'invalid',
        errorMsg: `API Key 认证失败 (code=${code}): ${msg}`,
      });
    } else {
      this.recordOutcome(accountId, {
        ok: false,
        latency,
        errorMsg: `请求异常 (code=${code}): ${msg}`,
      });
    }

    throw new HiThinkApiError(msg, code, resp.status, body?.request_id);
  }

  private recordOutcome(
    accountId: string,
    outcome: {
      ok: boolean;
      latency: number;
      newStatus?: ThsAccountStatus;
      cooldownMs?: number;
      errorMsg?: string;
    },
  ): void {
    const state = this.store.get();
    const idx = state.accounts.findIndex((a) => a.id === accountId);
    if (idx === -1) return;

    const acc = { ...state.accounts[idx] };
    const now = Date.now();
    acc.todayDate = shanghaiDateString(now);
    acc.todayRequests += 1;
    acc.totalRequests += 1;
    acc.lastCheckedAt = now;
    acc.avgLatencyMs =
      acc.avgLatencyMs === null
        ? outcome.latency
        : Math.round(acc.avgLatencyMs * 0.75 + outcome.latency * 0.25);

    if (outcome.ok) {
      acc.successCount += 1;
      acc.status = 'healthy';
      acc.cooldownUntil = null;
      acc.lastError = null;
    } else {
      if (outcome.newStatus === 'rate_limited') {
        acc.status = 'rate_limited';
        acc.rateLimitHits += 1;
        acc.cooldownUntil = now + (outcome.cooldownMs ?? 3500);
      } else if (outcome.newStatus === 'daily_limited') {
        acc.status = 'daily_limited';
        acc.rateLimitHits += 1;
        acc.dailyExhaustedDate = shanghaiDateString(now);
      } else if (outcome.newStatus === 'invalid') {
        acc.status = 'invalid';
      }
      if (outcome.errorMsg) {
        acc.lastError = outcome.errorMsg;
      }
    }

    const next = [...state.accounts];
    next[idx] = acc;
    this.store.update({ accounts: next });
  }
}
