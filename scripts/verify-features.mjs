// Headless checks: model management, set algebra, pipeline edge cases, limit streaks, Ping An gateway.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const engine = require('../dist-electron/engine-entry.cjs');

const DAY = 86_400_000;
const shanghaiMs = (y, m, d, hh = 0, mm = 0) => Date.UTC(y, m - 1, d, hh, mm) - 8 * 3600 * 1000;

function weekdaysEndingAt(endMs, count) {
  const out = [];
  for (let d = endMs; out.length < count; d -= DAY) {
    const dow = new Date(d + 8 * 3600 * 1000).getUTCDay();
    if (dow !== 0 && dow !== 6) out.unshift(d);
  }
  return out;
}

const codesOf = (res) => res.rows.map((r) => r.thscode).sort();

async function verifyModelsAndSets(db, dir) {
  console.log('[A] Model management & set algebra');
  const math = new engine.MathScreenerEngine(db, dir);
  const mk = (name, filterFormula) =>
    math.saveModel({
      name,
      request: {
        mode: 'hybrid', logic: 'AND', conditions: [], filterFormula,
        scoreFormula: '100 * rank_pct(roe)', sortBy: 'model_score', sortOrder: 'DESC', limit: 5,
      },
    });
  const a = mk('A', 'roe >= 15');
  const b = mk('B', 'pe_ttm > 0 and pe_ttm < 25');
  const c = mk('C', 'net_profit_cash_content >= 110');

  // Independent ground truth computed from the raw rows, including members beyond each model's limit.
  const all = (await math.execute({
    mode: 'hybrid', logic: 'AND', conditions: [], filterFormula: '', scoreFormula: '',
    sortBy: 'turnover', sortOrder: 'DESC', limit: 10000,
  })).rows;
  const inA = (r) => r.roe !== null && r.roe >= 15;
  const inB = (r) => r.pe_ttm !== null && r.pe_ttm > 0 && r.pe_ttm < 25;
  const inC = (r) => r.net_profit_cash_content !== null && r.net_profit_cash_content >= 110;
  const hits = (r) => [inA, inB, inC].filter((f) => f(r)).length;
  const expected = {
    intersect: all.filter((r) => hits(r) === 3),
    union: all.filter((r) => hits(r) >= 1),
    difference: all.filter((r) => inA(r) && !inB(r) && !inC(r)),
    complement: all.filter((r) => hits(r) === 0),
    symmetric_diff: all.filter((r) => hits(r) === 1),
    at_least_k: all.filter((r) => hits(r) >= 2),
  };
  for (const [operator, rows] of Object.entries(expected)) {
    const res = await math.executeSetOperation({
      operator, primaryModelId: a.id, models: [a, b, c].map((m) => ({ modelId: m.id })),
      minHitCount: 2, scoreStrategy: 'equal_avg', limit: 2000,
    });
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(codesOf(res), rows.map((r) => r.thscode).sort(), `set op ${operator}`);
  }
  assert.ok(expected.union.length > 5, 'fixture must exceed the per-model limit to prove no truncation');

  // A SQL-mode model that projects only thscode must still yield fully populated rows.
  const sqlModel = math.saveModel({
    name: 'SQL', request: {
      mode: 'sql', logic: 'AND', conditions: [], filterFormula: '', scoreFormula: '',
      sortBy: 'turnover', sortOrder: 'DESC', limit: 100,
      customSql: 'SELECT thscode FROM v_stock_factors WHERE roe >= 15 -- trailing comment',
    },
  });
  const sqlSet = await math.executeSetOperation({
    operator: 'intersect', primaryModelId: sqlModel.id, scoreStrategy: 'equal_avg', limit: 2000,
    models: [{ modelId: sqlModel.id }, { modelId: b.id }],
  });
  assert.equal(sqlSet.ok, true, sqlSet.error);
  assert.deepEqual(codesOf(sqlSet), all.filter((r) => inA(r) && inB(r)).map((r) => r.thscode).sort());
  assert.ok(sqlSet.rows.every((r) => r.name && r.roe !== null), 'SQL-model rows must be hydrated');

  const renamed = math.updateModelMeta(a.id, { name: '改名后', pinned: true });
  assert.equal(renamed.id, a.id);
  assert.equal(math.listModels()[0].name, '改名后');
  const copy = math.duplicateModel(a.id);
  assert.notEqual(copy.id, a.id);
  assert.deepEqual(copy.request, a.request);
  const overwritten = math.saveModel({ id: a.id, name: '改名后', request: { ...a.request, limit: 9 } });
  assert.equal(overwritten.id, a.id);
  assert.equal(overwritten.pinned, true, 'overwriting must keep the pin');
  math.deleteModel(copy.id);
  assert.equal(math.getModelById(copy.id), undefined);
  console.log('  ✓ 6 set operators match brute force; rename / duplicate / overwrite / delete verified');
  return { math, a, b };
}

async function verifyPipelines(db, dir, { math, a, b }) {
  console.log('[B] Multi-step pipeline edge cases');
  const secrets = new engine.SecretStore(dir, null);
  const pool = new engine.ThsAccountPool(dir, secrets);
  const sync = new engine.ThsSyncService(db, pool, dir);
  const skills = new engine.SkillRegistry(path.resolve('skills'), dir);
  const plugins = new engine.PluginRegistry({ dataDir: dir, db, mathEngine: math, pool, syncService: sync, skills });
  const workspaces = new engine.WorkspaceSessionManager(dir);

  fs.writeFileSync(
    path.join(dir, 'automation-tasks.json'),
    JSON.stringify({ tasks: [{ id: 'stuck', name: 'x', enabled: true, frequency: 'daily', timeOfDay: '15:35', actionKind: 'multi_step_pipeline', steps: [], lastRunStatus: 'running', createdAt: 1 }] }),
  );
  const automation = new engine.AutomationSchedulerService({ dataDir: dir, db, pool, sync, math, agent: null, workspaces });
  plugins.setAutomationService(automation);
  assert.equal(automation.listTasks()[0].lastRunStatus, 'error', 'interrupted run must be recovered');

  const step = (kind, extra) => ({ id: kind + Math.random(), name: kind, kind, enabled: true, ...extra });
  const none = step('math_model', { inputScope: 'full_market', filterFormula: 'roe > 99999' });

  for (const follow of [
    step('multi_model_set', { inputScope: 'previous_pool', setOperator: 'union', setModelIds: [a.id, b.id] }),
    step('math_model', { mathModelId: a.id }),
    step('pool_filter', { filterFormula: 'roe > 0' }),
    step('duckdb_sql', { inputScope: 'previous_pool', customSql: 'SELECT thscode FROM v_stock_factors' }),
  ]) {
    const out = await automation.executePipelineSteps('t', [none, follow]);
    assert.equal(out.ok, true, out.error);
    assert.equal(out.finalCodes.length, 0, `${follow.kind}: an empty pool must not widen to the full market`);
  }

  const fallback = await automation.executePipelineSteps('t', [
    none, step('math_model', { when: 'if_pool_empty', mathModelId: a.id }),
  ]);
  assert.ok(fallback.finalCodes.length > 0, 'if_pool_empty fallback must rescan the market');

  await db.exec('DELETE FROM watchlist');
  await db.addBatchToWatchlist(['600519.SH', '300750.SZ']);
  await automation.executePipelineSteps('t', [none, step('watchlist_update', { watchlistOp: 'replace' })]);
  const { rows: kept } = await db.queryRows('SELECT thscode FROM watchlist');
  assert.equal(kept.length, 2, 'replace with an empty pool must not wipe the watchlist');

  const scored = await automation.executePipelineSteps('t', [
    step('math_model', { inputScope: 'full_market', mathModelId: a.id, topN: 10 }),
    step('pool_filter', { filterFormula: 'roe > 0', topN: 3 }),
  ]);
  assert.equal(scored.finalRows.length, 3);
  assert.ok(scored.finalRows.every((r) => r.model_score !== null), 'pool_filter must keep upstream scores');
  const firstStepTop = (await math.execute({ ...a.request, limit: 3 })).rows.map((r) => r.model_score);
  assert.deepEqual(scored.finalRows.map((r) => r.model_score), firstStepTop, 'topN must follow upstream scores');

  const sqlPool = await automation.executePipelineSteps('t', [
    step('duckdb_sql', { customSql: 'SELECT thscode FROM v_stock_factors LIMIT 4' }),
    step('export_archive', { exportFormats: ['csv', 'markdown', 'workspace_session'] }),
  ]);
  assert.ok(sqlPool.finalRows.every((r) => r.name), 'SQL pool must be hydrated before export');
  for (const f of sqlPool.traces[1].outputFiles) assert.ok(fs.statSync(f).size > 0);

  const created = await plugins.invokeTool('create_or_update_automation_task', {
    name: '自然语言流水线', frequency: 'weekly_days', daysOfWeek: [1, 3], timeOfDay: '09:26, 15:35',
    steps: [
      { name: '并集', kind: 'multi_model_set', setOperator: 'union', setModelIds: [a.id, b.id], topN: 20 },
      { name: '精筛', kind: 'pool_filter', filterFormula: 'debt_to_assets < 70', topN: 5 },
    ],
  }, {});
  assert.equal(created.output.ok, true, created.output.error);
  const rejected = await plugins.invokeTool('create_or_update_automation_task', {
    name: 'bad', frequency: 'manual', steps: [{ name: 'x', kind: 'pool_filter', filterFormula: 'nope_field > 1' }],
  }, {});
  assert.equal(rejected.output.ok, false, 'an invalid formula must be rejected before saving');
  assert.ok(!automation.listTasks().some((t) => t.name === 'bad'));
  assert.ok(skills.getSkill('automation-architect'), '/automation-architect must resolve');
  console.log('  ✓ Empty-pool safety, fallback branch, score carry-over, export and NL builder verified');
}

/** Each case: closes in yuan after a flat base; the last N sessions are the closes given. */
async function seedBars(db, endMs, cases, baseDays = 40) {
  const days = weekdaysEndingAt(endMs, baseDays);
  await db.upsertTickers(cases.map((c) => ({
    thscode: c.code, ticker: c.code.slice(0, 6), name: c.name, exchange: c.code.slice(-2), list_date: c.listDate ?? '2001-01-01',
  })));
  for (const c of cases) {
    const flat = c.newListing ? [c.base] : Array(baseDays - c.closes.length).fill(c.base);
    const closes = [...flat, ...c.closes];
    const own = days.slice(-closes.length);
    await db.upsertDailyBars(c.code, closes.map((close, i) => {
      const prev = closes[i - 1] ?? close;
      const touched = c.highs?.[i - flat.length];
      return {
        date_ms: own[i], open_price: prev, close_price: close,
        high_price: touched ?? Math.max(prev, close), low_price: Math.min(prev, close),
        volume: 1000, turnover: 1000 * close,
      };
    }));
    if (c.exDividend) {
      await db.upsertStockAdjustmentFactors(c.code, [{
        ex_date_ms: days[days.length - c.exDividend.sessionsAgo], dividend_per_share: c.exDividend.cash,
        per_share_bonus: 0, allotment_ratio: 0, allotment_price: 0,
      }]);
    }
  }
  return days;
}

async function verifyLimitStreaks(dir) {
  console.log('[C] Consecutive limit-up / limit-down leaderboard');
  const db = await engine.FdcDuckDB.open(dir, 'streak.duckdb');
  try {
    await seedBars(db, shanghaiMs(2026, 12, 31), [
      { code: '600001.SH', name: '主板三连', base: 10.05, closes: [11.06, 12.17, 13.39] }, // 11.055 rounds half up
      { code: '600002.SH', name: '*ST新规', base: 2.0, closes: [2.2, 2.42] },
      { code: '600003.SH', name: 'ST五点', base: 2.0, closes: [2.1] }, // 5% is no longer a limit
      { code: '600004.SH', name: '四连跌', base: 10.0, closes: [9.0, 8.1, 7.29, 6.56] },
      { code: '600005.SH', name: '除息连板', base: 10.0, closes: [11.0, 11.0], exDividend: { sessionsAgo: 1, cash: 1.0 } },
      { code: '600006.SH', name: '炸板', base: 10.0, closes: [10.9], highs: [11.0] },
      { code: '600008.SH', name: '新股', base: 10.0, closes: [11.0, 12.1], newListing: true, listDate: '2026-12-29' },
      { code: '300001.SZ', name: '创业两连', base: 10.0, closes: [12.0, 14.4] },
      { code: '300002.SZ', name: '创业一成', base: 10.0, closes: [11.0] },
      { code: '920021.BJ', name: '北交两连', base: 7.32, closes: [9.51, 12.36] }, // 9.516 / 12.363 truncate
    ]);
    // A New Year's Day refresh repeats the 12-31 session and must not add a day.
    await db.exec(`
      INSERT INTO quotes_snapshot
      SELECT thscode, LEFT(thscode, 6), arg_max(close_price, date_ms), 0, 0, arg_max(open_price, date_ms),
             arg_max(high_price, date_ms), arg_max(low_price, date_ms), arg_max(open_price, date_ms), 1, 1,
             ${shanghaiMs(2027, 1, 1, 12)}
      FROM daily_bars GROUP BY thscode`);
    await db.replaceLimitPoolSnapshot(
      [{ thscode: '600001.SH', pool_status: 'limit_up', continue_day_cnt: 3, seal_money: 5e7, limit_reason: '算力' }],
      shanghaiMs(2027, 1, 1, 12),
    );

    const board = await engine.queryLimitStreakBoard(db);
    const up = Object.fromEntries(board.up.map((x) => [x.thscode, x]));
    const down = Object.fromEntries(board.down.map((x) => [x.thscode, x]));
    assert.deepEqual(
      Object.fromEntries(board.up.map((x) => [x.thscode, x.streakDays]).sort()),
      { '300001.SZ': 2, '600001.SH': 3, '600002.SH': 2, '600005.SH': 2, '920021.BJ': 2 },
    );
    assert.deepEqual(Object.keys(down), ['600004.SH']);
    assert.equal(down['600004.SH'].streakDays, 4);
    assert.equal(up['600001.SH'].daysSource, 'official');
    assert.equal(up['600001.SH'].computedDays, 3);
    assert.equal(up['600001.SH'].limitReason, '算力');
    assert.ok(Math.abs(up['600005.SH'].streakGainPct - 21) < 0.01, 'gain must be ex-dividend adjusted');
    assert.equal(board.up[0].thscode, '600001.SH', 'longest streak ranks first');
    assert.equal(board.asOfMs, shanghaiMs(2026, 12, 31));
    assert.equal(up['600001.SH'].sinceGainPct, null);
    // The holiday refresh is not a session, so one day ago is 12-30.
    assert.deepEqual(board.sessions, [31, 30, 29, 28].map((d) => shanghaiMs(2026, 12, d)));

    const past = await engine.queryLimitStreakBoard(db, 1);
    const pastUp = Object.fromEntries(past.up.map((x) => [x.thscode, x]));
    assert.equal(past.asOfMs, shanghaiMs(2026, 12, 30));
    assert.deepEqual(
      Object.fromEntries(past.up.map((x) => [x.thscode, x.streakDays]).sort()),
      { '300001.SZ': 1, '600001.SH': 2, '600002.SH': 1, '600005.SH': 1, '920021.BJ': 1 },
    );
    assert.deepEqual(past.down.map((x) => [x.thscode, x.streakDays]), [['600004.SH', 3]]);
    assert.equal(pastUp['600001.SH'].lastPrice, 12.17, 'a past board must show that day\'s close');
    assert.ok(Math.abs(pastUp['600001.SH'].changePct - 10.04) < 0.01);
    assert.equal(pastUp['600001.SH'].limitReason, null, 'the latest pool must not leak into a past board');
    assert.equal(pastUp['600001.SH'].daysSource, 'computed');
    assert.ok(Math.abs(pastUp['600005.SH'].sinceGainPct - 10) < 0.01, 'return since must be ex-dividend adjusted');
    assert.deepEqual((await engine.queryLimitStreakBoard(db, 3)).down.map((x) => x.streakDays), [1]);
    await assert.rejects(engine.queryLimitStreakBoard(db, 4), /仅支持/);
  } finally {
    db.close();
  }

  const db2 = await engine.FdcDuckDB.open(dir, 'streak2.duckdb');
  try {
    // ST limit moves from 5% to 10% on 2026-07-06; the live quote on 07-08 extends or breaks streaks.
    await seedBars(db2, shanghaiMs(2026, 7, 7), [
      { code: '600002.SH', name: 'ST跨期', base: 2.0, closes: [2.1, 2.21, 2.43, 2.67] }, // 7-02, 7-03 | 7-06, 7-07
      { code: '600010.SH', name: '盘中续板', base: 10.0, closes: [11.0, 12.1] },
      { code: '600011.SH', name: '盘中断板', base: 10.0, closes: [11.0, 12.1] },
    ]);
    const quote = (code, prev, last) => ({
      thscode: code, ticker: code.slice(0, 6), last_price: last, price_change: last - prev, price_change_ratio_pct: (last / prev - 1) * 100,
      open_price: prev, high_price: Math.max(prev, last), low_price: Math.min(prev, last), prev_price: prev, volume: 1, turnover: 1,
    });
    await db2.upsertQuotesSnapshot(
      [quote('600010.SH', 12.1, 13.31), quote('600011.SH', 12.1, 12.5)],
      shanghaiMs(2026, 7, 8, 10, 30),
    );
    const board = await engine.queryLimitStreakBoard(db2);
    assert.deepEqual(
      Object.fromEntries(board.up.map((x) => [x.thscode, x.streakDays]).sort()),
      { '600002.SH': 4, '600010.SH': 3 },
    );
    const past = await engine.queryLimitStreakBoard(db2, 1);
    assert.equal(past.asOfMs, shanghaiMs(2026, 7, 7), 'with a live session, one day ago is the last closed bar');
    assert.deepEqual(
      Object.fromEntries(past.up.map((x) => [x.thscode, x.streakDays]).sort()),
      { '600002.SH': 4, '600010.SH': 2, '600011.SH': 2 },
    );
    const broken = past.up.find((x) => x.thscode === '600011.SH');
    assert.ok(Math.abs(broken.sinceGainPct - (12.5 / 12.1 - 1) * 100) < 0.01);
  } finally {
    db2.close();
  }

  const db3 = await engine.FdcDuckDB.open(dir, 'streak3.duckdb');
  try {
    const board = await engine.queryLimitStreakBoard(db3);
    assert.deepEqual([board.up, board.down, board.asOfMs], [[], [], null], 'empty database must not throw');
    assert.deepEqual((await engine.queryLimitStreakBoard(db3, 2)).sessions, []);
  } finally {
    db3.close();
  }
  console.log('  ✓ Main / ST / ChiNext / BSE rules, ex-dividend, IPO, failed limit, holiday, live quotes and past boards verified');
}

async function verifyPingan(db, dir) {
  console.log('[D] Ping An AI insight gateway client');
  const seen = [];
  const version = { SH600519: 1000, SZ300308: 2000 };
  const server = net.createServer((conn) => {
    let buf = Buffer.alloc(0);
    conn.on('error', () => undefined);
    conn.write(Buffer.from('\x09\x00\x00\x095=33\x003=2\x00', 'latin1'));
    conn.on('data', (chunk) => {
      const out = engine.consumeFrames(Buffer.concat([buf, chunk]));
      buf = out.rest;
      const replies = [];
      for (const frame of out.frames) {
        const ev = engine.parseEvent(frame);
        if (ev.func === 33) { seen.push('heartbeat'); continue; }
        const param = JSON.parse(engine.unpackDataset(ev.body)[0].param);
        let json;
        if (ev.func === 1031043) {
          seen.push('versions');
          json = { status: 1, results: { expList: param.symbolList.filter((s) => version[s.code] > s.version).map((s) => ({ code: s.code, version: version[s.code] })) } };
        } else {
          seen.push(param.code);
          json = param.code === 'SZ000001' ? { status: 403, errmsg: '无权限', results: { code: param.code } }
            : param.code === 'SZ000002' ? { status: 500, errmsg: '系统繁忙' }
            : { status: 1, results: { code: param.code, name: '测试', star: 4, exp: `总评-${param.code}-${version[param.code]}`, time: version[param.code],
                news: { tagList: ['标签'], expList: ['要点'.repeat(200)] } } };
        }
        // Same columns as the live gateway: the business envelope comes back in `param`.
        const ds = engine.packDataset({ param: JSON.stringify(json), url: '', httpPath: '', pushMessageCode: '' });
        replies.unshift(engine.packFrame(Buffer.concat([
          Buffer.from(`11=${ev.eventId}\x003=1\x004=1031000\x005=${ev.func}\x007=0\x001=${ds.length}\x008=`), ds, Buffer.from([0]),
        ])));
      }
      // Reply out of order and split mid-frame to exercise reassembly and event-id matching.
      const all = Buffer.concat(replies);
      if (all.length > 0) {
        conn.write(all.subarray(0, 7));
        setTimeout(() => conn.write(all.subarray(7)), 15);
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const svc = new engine.PinganAiInsightService(db, dir, { hosts: ['127.0.0.1'], port: server.address().port });
    const first = await svc.fetch(['600519.SH', '300308.SZ', '000001.SZ', '000002.SZ', 'BAD']);
    const by = Object.fromEntries(first.insights.map((i) => [i.thscode, i]));
    assert.equal(by['600519.SH'].summary, '总评-SH600519-1000');
    assert.equal(by['300308.SZ'].summary, '总评-SZ300308-2000');
    assert.equal(by['000001.SZ'].status, 'restricted');
    assert.deepEqual(first.failed.map((f) => f.thscode).sort(), ['000002.SZ', 'BAD']);
    assert.ok(seen.includes('heartbeat'), 'gateway keepalive must be answered');

    version.SH600519 = 1500;
    seen.length = 0;
    const second = await svc.fetch(['600519.SH', '300308.SZ']);
    assert.equal(second.unchanged, 1);
    assert.deepEqual(seen.filter((s) => s.startsWith('S')), ['SH600519'], 'only the changed stock is refetched');
    assert.equal((await svc.getCached(['600519.SH']))[0].summary, '总评-SH600519-1500');

    await svc.remove(['600519.SH']);
    assert.equal((await svc.getCached(['600519.SH', '300308.SZ'])).length, 1);
    await assert.rejects(svc.fetch(Array.from({ length: 51 }, (_, i) => `600${100 + i}.SH`)), /单次最多/);
  } finally {
    server.close();
  }
  const offline = new engine.PinganAiInsightService(db, dir, { hosts: ['127.0.0.1'], port: 1 });
  await assert.rejects(offline.fetch(['600519.SH']), /无法连接平安证券/);
  console.log('  ✓ Pipelining, keepalive, compliance-restricted stocks, incremental refresh and failures verified');
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdc-features-'));
const db = await engine.FdcDuckDB.open(dir, 'test.duckdb');
try {
  await engine.seedDemoUniverse(db);
  const ctx = await verifyModelsAndSets(db, dir);
  await verifyPipelines(db, dir, ctx);
  await verifyLimitStreaks(dir);
  await verifyPingan(db, dir);
  console.log('ALL FEATURE CHECKS PASSED');
} finally {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
