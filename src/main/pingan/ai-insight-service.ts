import crypto from 'node:crypto';
import type {
  PinganAiInsight,
  PinganAiSection,
  PinganInsightFetchResult,
} from '../../shared/types';
import { FdcDuckDB } from '../db/duckdb-engine';
import { JsonStateStore } from '../security/secret-store';
import { buildParam, T2_HOSTS, T2_PORT, T2Client, type T2ClientIdentity } from './t2-client';

const GATEWAY_AI = 1031000;
const FUNC_SYMBOL_ANALYSIS = 1031027;
const FUNC_BATCH_VERSIONS = 1031043;
const VERSION_CHUNK = 50;

export const PINGAN_MAX_BATCH = 50;

/** `300308.SZ` -> `SZ300308` */
export function toPinganSymbol(thscode: string): string {
  const m = thscode.trim().toUpperCase().match(/^(\d{6})\.(SH|SZ|BJ)$/);
  if (!m) throw new Error(`不支持的股票代码: ${thscode}`);
  return `${m[2]}${m[1]}`;
}

function parseSection(raw: any): PinganAiSection {
  const list = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
  return { tags: list(raw?.tagList), points: list(raw?.expList) };
}

export function parseInsight(
  thscode: string,
  envelope: Record<string, any>,
  fetchedAtMs: number,
): PinganAiInsight {
  const r = envelope.results ?? {};
  const base: PinganAiInsight = {
    thscode,
    name: typeof r.name === 'string' ? r.name : null,
    status: 'ok',
    star: null,
    summary: null,
    news: parseSection(r.news),
    capital: parseSection(r.capital),
    skill: parseSection(r.skill),
    sourceUpdatedMs: Number(r.time) > 0 ? Number(r.time) : null,
    fetchedAtMs,
  };
  if (envelope.status === 403) return { ...base, status: 'restricted' };
  if (envelope.status !== 1) {
    throw new Error(`平安接口返回 ${envelope.status}: ${envelope.errmsg || '未知错误'}`);
  }
  const summary = typeof r.exp === 'string' && r.exp.trim() ? r.exp.trim() : null;
  const hasDetail = [base.news, base.capital, base.skill].some(
    (s) => s.points.length > 0 || s.tags.length > 0,
  );
  if (!summary && !hasDetail) return { ...base, status: 'empty' };
  return { ...base, summary, star: Number.isFinite(Number(r.star)) ? Number(r.star) : null };
}

/** Fetches Ping An Securities' per-stock AI analysis on explicit user request and caches it locally. */
export class PinganAiInsightService {
  private readonly identity: JsonStateStore<T2ClientIdentity>;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly db: FdcDuckDB,
    dataDir: string,
    private readonly endpoint: { hosts: string[]; port: number } = { hosts: T2_HOSTS, port: T2_PORT },
  ) {
    // Random per-install identity, so no real handset's device id ships with the source.
    this.identity = new JsonStateStore<T2ClientIdentity>(dataDir, 'pingan-client.json', {
      deviceId: '',
      pushId: '',
    });
    if (!this.identity.get().deviceId) {
      const hex33 = () => crypto.randomBytes(17).toString('hex').slice(0, 33);
      this.identity.update({ deviceId: hex33(), pushId: `n${hex33().slice(1)}` });
    }
  }

  getCached(thscodes: string[]): Promise<PinganAiInsight[]> {
    return this.db.getPinganInsights(thscodes);
  }

  remove(thscodes: string[]): Promise<void> {
    return this.db.deletePinganInsights(thscodes);
  }

  /** Serialized so that rapid clicks reuse one connection at a time. */
  fetch(thscodes: string[]): Promise<PinganInsightFetchResult> {
    const run = this.queue.then(() => this.fetchNow(thscodes));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async fetchNow(rawCodes: string[]): Promise<PinganInsightFetchResult> {
    const codes = [...new Set(rawCodes.map((c) => c.trim().toUpperCase()))];
    if (codes.length > PINGAN_MAX_BATCH) {
      throw new Error(`单次最多获取 ${PINGAN_MAX_BATCH} 只股票的平安 AI 分析`);
    }
    const result: PinganInsightFetchResult = { insights: [], unchanged: 0, failed: [] };
    const symbols = new Map<string, string>();
    for (const code of codes) {
      try {
        symbols.set(code, toPinganSymbol(code));
      } catch (err) {
        result.failed.push({ thscode: code, error: (err as Error).message });
      }
    }
    if (symbols.size === 0) return result;

    const cached = new Map(
      (await this.db.getPinganInsights([...symbols.keys()]))
        .filter((c) => c.status === 'ok' && c.sourceUpdatedMs)
        .map((c) => [c.thscode, c]),
    );

    const client = new T2Client(this.identity.get(), this.endpoint.hosts, this.endpoint.port);
    await client.connect();
    try {
      const unchanged = await this.findUnchanged(client, cached, symbols);
      const now = Date.now();
      for (const code of unchanged) {
        result.insights.push({ ...cached.get(code)!, fetchedAtMs: now });
      }
      result.unchanged = unchanged.size;

      const pending = [...symbols.keys()].filter((c) => !unchanged.has(c));
      const replies = await client.requestMany(
        pending.map((c) => ({
          func: FUNC_SYMBOL_ANALYSIS,
          gateway: GATEWAY_AI,
          param: buildParam({ code: symbols.get(c)! }),
        })),
      );
      replies.forEach((reply, i) => {
        const thscode = pending[i];
        try {
          if (reply.status === 'rejected') throw reply.reason;
          result.insights.push(parseInsight(thscode, reply.value, Date.now()));
        } catch (err) {
          result.failed.push({ thscode, error: err instanceof Error ? err.message : String(err) });
        }
      });
    } finally {
      client.close();
    }

    await this.db.upsertPinganInsights(result.insights);
    return result;
  }

  /** The batch endpoint echoes only symbols whose server version is newer than ours. */
  private async findUnchanged(
    client: T2Client,
    cached: Map<string, PinganAiInsight>,
    symbols: Map<string, string>,
  ): Promise<Set<string>> {
    const unchanged = new Set<string>();
    const codes = [...cached.keys()];
    const chunks: string[][] = [];
    for (let i = 0; i < codes.length; i += VERSION_CHUNK) chunks.push(codes.slice(i, i + VERSION_CHUNK));
    const replies = await client.requestMany(
      chunks.map((chunk) => ({
        func: FUNC_BATCH_VERSIONS,
        gateway: GATEWAY_AI,
        param: buildParam(
          {
            symbolList: chunk.map((c) => ({
              code: symbols.get(c)!,
              version: cached.get(c)!.sourceUpdatedMs,
            })),
          },
          { attrMark: 1 },
        ),
      })),
    );
    replies.forEach((reply, i) => {
      // If the version check itself fails, fall through to a full refetch.
      if (reply.status !== 'fulfilled' || reply.value.status !== 1) return;
      const list = reply.value.results?.expList;
      if (!Array.isArray(list)) return;
      const changed = new Set(list.map((x: any) => x?.code));
      for (const c of chunks[i]) if (!changed.has(symbols.get(c)!)) unchanged.add(c);
    });
    return unchanged;
  }
}
