import crypto from 'node:crypto';
import net from 'node:net';
import zlib from 'node:zlib';

/**
 * Hundsun T2 gateway codec and client (plain TCP, port 6860).
 *
 * Frame:    [b1^b2^b3][b1][b2][b3][payload], where b1..b3 is a 24-bit big-endian length.
 * Payload:  NUL-terminated `tag=value` pairs. Binary values are announced by `1=<len>\0`.
 *           11 = event id, 3 = event type, 4 = gateway, 5 = function, 7 = return code,
 *           43 = body is zlib-compressed, 8 = PackV2 dataset, 69 = client metadata.
 */

export const T2_HOSTS = ['202.69.24.55', '124.196.31.1', '211.139.177.135', '117.186.252.64'];
export const T2_PORT = 6860;
const APP_VERSION = '10.7.8.2';
const FUNC_HEARTBEAT = 33;
const KEEPALIVE_ANSWER = Buffer.from('\x09\x00\x00\x095=33\x003=3\x00', 'latin1');

export interface T2ClientIdentity {
  deviceId: string;
  pushId: string;
}

export interface T2Event {
  eventId: number;
  eventType: number;
  func: number;
  returnCode: number;
  errorInfo: string;
  body: Buffer;
}

export interface T2Call {
  func: number;
  gateway: number;
  param: Record<string, unknown>;
}

export function packFrame(payload: Buffer): Buffer {
  const n = payload.length;
  if (n <= 0 || n > 0xffffff) throw new Error(`T2 报文长度越界: ${n}`);
  const b1 = (n >> 16) & 0xff;
  const b2 = (n >> 8) & 0xff;
  const b3 = n & 0xff;
  return Buffer.concat([Buffer.from([b1 ^ b2 ^ b3, b1, b2, b3]), payload]);
}

export function consumeFrames(buf: Buffer): { frames: Buffer[]; rest: Buffer } {
  const frames: Buffer[] = [];
  let i = 0;
  while (i + 4 <= buf.length) {
    const len = (buf[i + 1] << 16) | (buf[i + 2] << 8) | buf[i + 3];
    if (buf[i] !== (buf[i + 1] ^ buf[i + 2] ^ buf[i + 3]) || len === 0) {
      i++;
      continue;
    }
    if (i + 4 + len > buf.length) break;
    frames.push(buf.subarray(i + 4, i + 4 + len));
    i += 4 + len;
  }
  return { frames, rest: buf.subarray(i) };
}

/** Encodes a one-row, all-string PackV2 dataset. */
export function packDataset(row: Record<string, string>): Buffer {
  const int32 = (v: number) => {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v);
    return b;
  };
  const names = Object.keys(row);
  const cols = Buffer.concat(
    names.map((n) =>
      Buffer.concat([Buffer.from(`${n}\0S`), int32(0x7fffffff), Buffer.from([100])]),
    ),
  );
  const values = Buffer.concat(names.map((n) => Buffer.from(`${row[n]}\0`)));
  return Buffer.concat([
    Buffer.from([0x21, 1, 3, 0]),
    int32(names.length),
    int32(1),
    int32(cols.length + values.length),
    int32(0),
    cols,
    values,
  ]);
}

/** Decodes every row of a PackV2 body into plain string records. */
export function unpackDataset(data: Buffer): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  if (data.length < 4 || data[0] !== 0x21) return out;
  const readCString = (at: number): [string, number] => {
    const nul = data.indexOf(0, at);
    const end = nul < 0 ? data.length : nul;
    return [data.toString('utf8', at, end), end + 1];
  };
  let i = 3;
  for (let ds = 0; ds < data[1] && i < data.length; ds++) {
    i = readCString(i)[1];
    if (i + 16 > data.length) break;
    const colCount = data.readInt32BE(i);
    const rowCount = data.readInt32BE(i + 4);
    i += 16;
    const cols: Array<{ name: string; type: string }> = [];
    for (let c = 0; c < colCount; c++) {
      const [name, next] = readCString(i);
      if (next + 6 > data.length) return out;
      cols.push({ name, type: String.fromCharCode(data[next]) });
      i = next + 6;
    }
    for (let r = 0; r < rowCount && i < data.length; r++) {
      const row: Record<string, string> = {};
      for (const col of cols) {
        if (col.type === 'R') {
          if (i + 4 > data.length) break;
          const len = data.readInt32BE(i);
          row[col.name] = data.toString('utf8', i + 4, i + 4 + len);
          i += 4 + len + 1;
        } else {
          [row[col.name], i] = readCString(i);
        }
      }
      out.push(row);
    }
  }
  return out;
}

export function parseEvent(payload: Buffer): T2Event {
  const tags = new Map<string, Buffer>();
  let i = 0;
  let rawLen: number | null = null;
  while (i < payload.length) {
    if (payload[i] === 0) {
      i++;
      continue;
    }
    const eq = payload.indexOf(0x3d, i);
    if (eq < 0) break;
    const key = payload.toString('latin1', i, eq);
    let end: number;
    if (rawLen !== null) {
      end = Math.min(payload.length, eq + 1 + rawLen);
      rawLen = null;
      tags.set(key, payload.subarray(eq + 1, end));
    } else {
      const nul = payload.indexOf(0, eq + 1);
      end = nul < 0 ? payload.length : nul;
      const val = payload.subarray(eq + 1, end);
      tags.set(key, val);
      if (key === '1' && /^\d+$/.test(val.toString('latin1'))) rawLen = Number(val.toString('latin1'));
    }
    i = end;
  }
  const int = (tag: string) => Number.parseInt(tags.get(tag)?.toString('latin1') ?? '0', 10) || 0;
  let body: Buffer = tags.get('8') ?? Buffer.alloc(0);
  if (tags.has('43') && body.length > 0) body = zlib.inflateSync(body);
  return {
    eventId: int('11'),
    eventType: int('3'),
    func: int('5'),
    returnCode: int('7'),
    errorInfo: tags.get('20')?.toString('utf8') ?? '',
    body,
  };
}

export function buildRequest(
  call: T2Call,
  eventId: number,
  identity: T2ClientIdentity,
  requestId = crypto.randomBytes(16).toString('hex'),
  sendTimeMs = Date.now(),
): Buffer {
  const dataset = packDataset({ param: JSON.stringify(call.param) });
  const userAgent =
    `Dalvik/1.6.0(Linux;U;Android) Android AYLCAPP/${APP_VERSION}/${identity.pushId} ` +
    `scheme/anelicaiapp deviceinfo/A|${APP_VERSION}|NA|${identity.deviceId}`;
  const meta = Buffer.from(
    [
      'appName=AYLCAPP',
      `requestid=${requestId}`,
      `userAgent=${userAgent}`,
      `deviceid=${identity.deviceId}`,
      'chnl=native',
      `sendTime=${sendTimeMs}`,
      '',
    ].join('\0'),
  );
  const route = `5=${call.func}\x004=${call.gateway}\0`;
  return packFrame(
    Buffer.concat([
      Buffer.from(`11=${eventId}\x0013=8\0${route}${route}1=${dataset.length}\x008=`, 'latin1'),
      dataset,
      Buffer.from(`\x001=${meta.length}\x0069=`, 'latin1'),
      meta,
      Buffer.from([0]),
    ]),
  );
}

/** Common business parameters, in the field order the gateway's own client uses. */
export function buildParam(fields: Record<string, unknown>, trailing: Record<string, unknown> = {}) {
  return {
    cltver: APP_VERSION,
    ...fields,
    cltplt: '31',
    appName: 'AYLCAPP',
    requestId: crypto.randomBytes(16).toString('hex'),
    channel: 'native',
    version: '2.0',
    ...trailing,
  };
}

export function extractResultJson(ev: T2Event): Record<string, any> {
  // The live gateway returns the business envelope in the `param` column, so match on shape, not name.
  for (const row of unpackDataset(ev.body)) {
    for (const val of Object.values(row)) {
      if (!val.trimStart().startsWith('{')) continue;
      const json = JSON.parse(val) as Record<string, any>;
      if ('status' in json) return json;
    }
  }
  throw new Error(
    ev.returnCode !== 0
      ? `平安网关返回错误 ${ev.returnCode}${ev.errorInfo ? `: ${ev.errorInfo}` : ''}`
      : '平安网关响应中没有业务数据',
  );
}

/** One TCP connection with pipelined requests, matched to out-of-order replies by event id. */
export class T2Client {
  private socket: net.Socket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private seq = 100 + Math.floor(Math.random() * 400);
  private waiters = new Map<
    number,
    { resolve: (ev: T2Event) => void; reject: (err: Error) => void }
  >();

  constructor(
    private readonly identity: T2ClientIdentity,
    private readonly hosts: string[] = T2_HOSTS,
    private readonly port: number = T2_PORT,
    private readonly timeoutMs = 8000,
  ) {}

  async connect(): Promise<void> {
    let lastError = '无可用节点';
    for (const host of this.hosts) {
      try {
        await this.connectTo(host);
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    throw new Error(`无法连接平安证券行情网关: ${lastError}`);
  }

  private connectTo(host: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port: this.port });
      const fail = (err: Error) => {
        socket.destroy();
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error(`连接 ${host} 超时`)), 4000);
      socket.once('error', (err) => {
        clearTimeout(timer);
        fail(err);
      });
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.removeAllListeners('error');
        socket.setNoDelay(true);
        socket.on('data', (chunk) => this.onData(chunk));
        socket.on('error', (err) => this.failAll(err));
        socket.on('close', () => this.failAll(new Error('平安网关连接已断开')));
        this.socket = socket;
        this.buffer = Buffer.alloc(0);
        resolve();
      });
    });
  }

  private onData(chunk: Buffer): void {
    const { frames, rest } = consumeFrames(Buffer.concat([this.buffer, chunk]));
    this.buffer = rest;
    for (const frame of frames) {
      let ev: T2Event;
      try {
        ev = parseEvent(frame);
      } catch {
        continue; // Undecodable frame: its waiter times out without affecting the others.
      }
      if (ev.func === FUNC_HEARTBEAT) {
        if (ev.eventType === 2) this.socket?.write(KEEPALIVE_ANSWER);
        continue;
      }
      const waiter = this.waiters.get(ev.eventId);
      if (waiter) {
        this.waiters.delete(ev.eventId);
        waiter.resolve(ev);
      }
    }
  }

  private failAll(err: Error): void {
    for (const w of this.waiters.values()) w.reject(err);
    this.waiters.clear();
  }

  private send(call: T2Call): Promise<T2Event> {
    const socket = this.socket;
    if (!socket || socket.destroyed) return Promise.reject(new Error('平安网关尚未连接'));
    const eventId = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(eventId);
        reject(new Error('平安网关响应超时'));
      }, this.timeoutMs);
      this.waiters.set(eventId, {
        resolve: (ev) => {
          clearTimeout(timer);
          resolve(ev);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      socket.write(buildRequest(call, eventId, this.identity));
    });
  }

  /** Runs calls in windows. Results keep input order, and one failure never discards the rest. */
  async requestMany(
    calls: T2Call[],
    window = 10,
  ): Promise<Array<PromiseSettledResult<Record<string, any>>>> {
    const results: Array<PromiseSettledResult<Record<string, any>>> = [];
    for (let i = 0; i < calls.length; i += window) {
      results.push(
        ...(await Promise.allSettled(
          calls.slice(i, i + window).map(async (c) => extractResultJson(await this.send(c))),
        )),
      );
    }
    return results;
  }

  close(): void {
    this.socket?.removeAllListeners('close');
    this.socket?.destroy();
    this.socket = null;
    this.failAll(new Error('平安网关连接已关闭'));
  }
}
