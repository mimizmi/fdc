import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const engine = require('../dist-electron/engine-entry.cjs');

function writeSseChunk(res, delta) {
  res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`);
}

async function startMockLlmServer() {
  let step = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c.toString();
    });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      const messages = parsed.messages || [];
      const lastRole = messages[messages.length - 1]?.role;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      });

      const userPrompt = messages.find((m) => m.role === 'user')?.content || '';

      if (userPrompt.includes('MOCK_SCREEN_NO_PUBLISH')) {
        if (lastRole !== 'tool') {
          writeSseChunk(res, {
            tool_calls: [
              {
                index: 0,
                id: 'call_screen_1',
                type: 'function',
                function: {
                  name: 'run_math_screener',
                  arguments: JSON.stringify({
                    filterFormula: 'pe_ttm > 0 and pe_ttm < 30 and roe >= 15',
                    scoreFormula: '60 * rank_pct(roe) + 40 * (1 - rank_pct(pe_ttm))',
                    limit: 8,
                  }),
                },
              },
            ],
          });
        } else {
          // Intentionally omit publish_screening_result to test zero-loss auto-materialization!
          writeSseChunk(res, { content: '已完成量化筛选，请查看下方实测交付卡与右侧联动结果表。' });
        }
      } else if (userPrompt.includes('MOCK_CREATOR_BUILD')) {
        if (lastRole !== 'tool') {
          step = 1;
          writeSseChunk(res, {
            tool_calls: [
              {
                index: 0,
                id: 'call_create_skill',
                type: 'function',
                function: {
                  name: 'create_or_update_skill',
                  arguments: JSON.stringify({
                    name: 'cash-cow-shield',
                    title: '高现金含量防御红利选股',
                    description: '筛选ROE>=12%且净利现金含量>=100%的低估值红利标的',
                    slashCommand: '/cash-cow-shield',
                    tags: ['红利', '现金流'],
                    testFilterFormula: 'roe >= 12 and net_profit_cash_content >= 100',
                    testScoreFormula: '50 * rank_pct(roe) + 50 * rank_pct(net_profit_cash_content)',
                    markdownBody: '# 高现金含量防御红利选股\n调用 `run_math_screener` 并输出交付卡。',
                  }),
                },
              },
              {
                index: 1,
                id: 'call_create_plugin',
                type: 'function',
                function: {
                  name: 'create_or_update_plugin',
                  arguments: JSON.stringify({
                    id: '@user/plugin-cash-radar',
                    name: '现金流与高ROE雷达',
                    description: '提供现金奶牛实时扫描工具与专属看板标签页',
                    category: 'quant',
                    tools: [
                      {
                        name: 'scan_cash_cow_leaders',
                        description: '扫描高ROE高现金含量龙头股',
                        executionKind: 'math_formula',
                        filterFormula: 'roe >= 14 and net_profit_cash_content >= 95',
                        scoreFormula: '60 * rank_pct(roe) + 40 * rank_pct(net_profit_cash_content)',
                        defaultLimit: 10,
                      },
                    ],
                    board: {
                      title: '现金奶牛实时监控看板',
                      subtitle: 'ROE >= 14% 且净利现金含量 >= 95%',
                      sql: 'SELECT thscode, name, industry, last_price, price_change_ratio_pct, ROUND(pe_ttm, 1) AS pe_ttm, ROUND(roe, 1) AS roe, ROUND(net_profit_cash_content, 1) AS cash_content FROM v_stock_factors WHERE roe >= 14 AND net_profit_cash_content >= 95 ORDER BY roe DESC LIMIT 20',
                    },
                  }),
                },
              },
            ],
          });
        } else {
          step++;
          writeSseChunk(res, { content: '已为您实测并热安装新 Skill 与带看板的 Plugin 插件！' });
        }
      }

      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return { server, port: addr.port, getStep: () => step };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdc-verify-'));
  console.log('[1/8] Opening DuckDB analytical engine in:', tmpDir);

  const db = await engine.FdcDuckDB.open(tmpDir, 'test.duckdb');
  try {
    // 1. Seed 30-stock realistic A-share universe
    const seeded = await engine.seedDemoUniverse(db);
    assert.equal(seeded.stocks, 30);

    const detail = await db.getStockDetailBundle('600519.SH', 'annual');
    assert.equal(detail.overview?.name, '贵州茅台');
    assert.equal(detail.indicators.items.length, 24);
    assert.ok(detail.overview?.close && detail.overview.close > 0, 'close must be projected');
    assert.ok(detail.overview?.vwap && detail.overview.vwap > 0, 'daily vwap must be computed');
    assert.ok(detail.overview?.vwap_20d && detail.overview.vwap_20d > 0, 'vwap_20d must be computed');
    assert.ok(detail.overview?.turnover_rate_pct && detail.overview.turnover_rate_pct > 0, 'turnover_rate_pct must be computed');
    assert.ok(detail.overview?.rsi_14 !== null && detail.overview?.cmf_20d !== null, 'RSI-14 & CMF-20 must be computed');
    assert.ok(detail.overview?.earned_interest_multiple !== null, 'all 24 official indicators must project into v_stock_factors');
    console.log('  ✓ DuckDB warehouse, VWAP/RSI/CMF/TurnoverRate & 24-indicator StockDetailBundle verified');

    // 2. Math Screener Engine (including all 7 models, new VWAP/close/industry-neutral functions & thscodes filter)
    console.log('[2/8] Testing Non-AI Mathematical Screener Engine & expanded quant DSL...');
    const math = new engine.MathScreenerEngine(db, tmpDir);
    assert.ok(math.listModels().length >= 7, 'Should expose 7 built-in quantitative models');
    for (const m of math.listModels()) {
      const res = await math.execute(m.request);
      assert.equal(res.ok, true, `Model ${m.name} failed: ${res.error}`);
      assert.ok(res.rows.length > 0, `Model ${m.name} matched 0 rows`);
    }

    // Verify close, vwap, vwap20, turnover_rate, ep, fcf, ind_rank_pct, ind_zscore, winsorize, pct_diff
    const quantDslRes = await math.execute({
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 'qc1', enabled: true, field: 'close', operator: '>', valueType: 'number', value: 10 },
        { id: 'qc2', enabled: true, field: 'vwap', operator: '>', valueType: 'number', value: 5 },
      ],
      filterFormula:
        'close > 0 and vwap20 > 0 and turnover_rate > 0 and rsi >= 0 and pct_diff(close, vwap20) > -40 and coalesce(fcf, 1) > -1e12',
      scoreFormula:
        '35 * ind_rank_pct(roe) + 25 * ind_zscore(ep) + 20 * rank_pct(cmf) + 20 * rank_pct(winsorize(sharpe, -2, 5))',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 20,
    });
    assert.equal(quantDslRes.ok, true, `Expanded quant DSL failed: ${quantDslRes.error}`);
    assert.ok(quantDslRes.rows.length > 0);

    const subsetRes = await math.execute({
      mode: 'hybrid',
      logic: 'AND',
      conditions: [],
      filterFormula: '',
      scoreFormula: '',
      sortBy: 'turnover',
      sortOrder: 'DESC',
      limit: 50,
      thscodes: ['600519.SH', '300750.SZ'],
    });
    assert.equal(subsetRes.ok, true);
    assert.equal(subsetRes.rows.length, 2);
    console.log('  ✓ All 7 quantitative models, VWAP/close/industry-neutral AST compiler & thscodes filter verified');

    // 3. Tonghuashun Multi-Account Pool
    console.log('[3/8] Testing Tonghuashun Account Pool...');
    const secrets = new engine.SecretStore(tmpDir, null);
    const pool = new engine.ThsAccountPool(tmpDir, secrets);
    const imported = pool.batchImportKeys('主号A | ths_test_key_1234567890\n备用号B | ths_test_key_0987654321', 4);
    assert.equal(imported.length, 2);
    assert.equal(pool.getSummary().aggregateQpsCapacity, 8);
    for (const acc of imported) pool.removeAccount(acc.id);
    console.log('  ✓ Tonghuashun account pool verified');

    // 4. DeepSeek Official Account & Multi-Provider LLM Registry
    console.log('[4/8] Testing DeepSeek Official Account & Multi-Provider LLM Registry...');
    const dsAccount = new engine.DeepSeekOfficialAccountService({
      dataDir: tmpDir,
      secrets,
      openExternalUrl: async () => undefined,
    });
    assert.equal(dsAccount.getState().signedIn, false);

    const llmRegistry = new engine.LlmProviderRegistry({
      dataDir: tmpDir,
      secrets,
      accountService: dsAccount,
    });
    assert.ok(llmRegistry.getSnapshot().catalogPresets.length >= 10);
    console.log('  ✓ DeepSeek Official Account state & LLM Provider Registry verified');

    // 5. Workspaces (Folders) & Persistent Mounted Sessions
    console.log('[5/8] Testing Workspaces & Mounted Sessions Persistence...');
    const workspaces = new engine.WorkspaceSessionManager(tmpDir);
    assert.equal(workspaces.listSnapshot().workspaces.length, 3);
    const customWs = workspaces.createWorkspace({ name: '半导体专题跟踪' });
    const sess1 = workspaces.createSession({ workspaceId: customWs.id });
    const savedSess = workspaces.saveSessionMessages(
      sess1.id,
      [
        { id: 'u1', role: 'user', content: '/growth-momentum 筛选高研发芯片股', createdAt: Date.now() },
        {
          id: 'a1',
          role: 'assistant',
          content: '已完成筛选。',
          deliverable: {
            title: '半导体高研发精选',
            methodology: '研发率>=10%',
            picks: [
              {
                thscode: '002371.SZ',
                name: '北方华创',
                tag: '设备龙头',
                conviction: 'high',
                thesis: '营收净利高速增长',
                riskNote: '周期波动',
              },
            ],
            createdAt: Date.now(),
          },
          createdAt: Date.now(),
        },
      ],
      '002371.SZ',
    );
    assert.ok(savedSess.title.includes('筛选高研发芯片股'));
    assert.ok(fs.existsSync(path.join(customWs.folderPath, 'deliverables', `${sess1.id}-latest.md`)));
    console.log('  ✓ Workspace physical folder isolation & mounted session deliverable persistence verified');

    // 6. DSH Plugins, Skills & Automation Scheduler
    console.log('[6/8] Testing Plugins, Skills & Automation Scheduler...');
    let extChangedCount = 0;
    const skills = new engine.SkillRegistry(path.resolve('skills'), tmpDir);
    const sync = new engine.ThsSyncService(db, pool, tmpDir);
    const plugins = new engine.PluginRegistry({
      dataDir: tmpDir,
      db,
      mathEngine: math,
      pool,
      syncService: sync,
      skills,
      onExtensionsChanged: () => {
        extChangedCount++;
      },
    });
    const agent = new engine.DeepSeekAgentService({
      registry: llmRegistry,
      plugins,
      skills,
    });
    const automation = new engine.AutomationSchedulerService({
      dataDir: tmpDir,
      db,
      pool,
      sync,
      math,
      agent,
      workspaces,
    });

    const initialTasks = automation.listTasks();
    assert.equal(initialTasks.length, 2);
    const afterRun = await automation.runTaskNow(initialTasks[0].id);
    assert.equal(afterRun[0].lastRunStatus, 'success');
    console.log('  ✓ Automation pipeline execution summary:', afterRun[0].lastRunSummary);

    // 6B. Verify newly wired public Financial-API sync tasks (auction, special-data, ths-indices) against local mock server
    const mockThsServer = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      const sendOk = (data) => {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ code: 0, message: 'success', request_id: 'mock_req', data }));
      };
      if (u.pathname === '/api/a-share/auction/snapshot') {
        const codes = (u.searchParams.get('thscodes') || '').split(',').filter(Boolean);
        return sendOk({
          timestamp: Date.now(),
          auction_phase: 'final',
          data_status: 'ready',
          total: codes.length,
          item: codes.map((c) => ({
            thscode: c,
            ticker: c.split('.')[0],
            name: '测试标的',
            auction_price: 102.5,
            auction_pct: 1.85,
            auction_volume: 45000,
            auction_amount: 4612500,
            auction_unmatched: 3200,
            auction_turnover_pct: 0.04,
            auction_yesterday_ratio_pct: 9.5,
            auction_volume_ratio: 2.35,
            pre_close_price: 100.64,
            open_price: 102.5,
            last_price: 102.5,
            float_market_cap: 85000000000,
          })),
        });
      }
      if (u.pathname === '/api/a-share/auction/short-term-benchmark') {
        return sendOk({ date: '2026-12-29', score: 78 });
      }
      if (u.pathname === '/api/a-share/special-data/limit-up-pool') {
        return sendOk({
          timestamp: Date.now(),
          pagination: { total: 1, pages: 1, size: 200, page: 1 },
          item: [
            {
              thscode: '300308.SZ',
              ticker: '300308',
              name: '中际旭创',
              continue_day_cnt: 2,
              continue_day_text: '2连板',
              seal_money: 280000000,
              max_seal_money: 410000000,
              limit_up_time: '09:42',
              limit_up_reason: 'AI光模块算力',
            },
          ],
        });
      }
      if (
        u.pathname === '/api/a-share/special-data/limit-down-pool' ||
        u.pathname === '/api/a-share/special-data/limit-break-pool'
      ) {
        return sendOk({ timestamp: Date.now(), pagination: { total: 0, pages: 1, size: 200, page: 1 }, item: [] });
      }
      if (u.pathname === '/api/a-share/special-data/limit-up-statistics') {
        return sendOk({ trade_date: '2026-12-29', seal_rate: 0.76, limit_up_stock_count: 68 });
      }
      if (u.pathname === '/api/a-share/special-data/limit-up-ladder') {
        return sendOk({ timestamp: Date.now(), item: [] });
      }
      if (u.pathname === '/api/a-share/special-data/dragon-tiger-list') {
        return sendOk({
          timestamp: Date.now(),
          trade_date: '2026-12-29',
          stock_items: [
            {
              thscode: '300308.SZ',
              net_value: 350000000,
              net_rate: 0.095,
              buy_value: 680000000,
              sell_value: 330000000,
              org_net_value: 240000000,
              org_net_rate: 0.065,
              org_buy_num: 4,
              org_sell_num: 1,
              hot_money_net_value: 110000000,
              limit_reason: 'AI光模块算力',
              range_days: 1,
            },
          ],
        });
      }
      if (
        u.pathname === '/api/a-share/special-data/hot-stock-list' ||
        u.pathname === '/api/a-share/special-data/skyrocket-list'
      ) {
        return sendOk({
          timestamp: Date.now(),
          item: [{ thscode: '300033.SZ', rank: 1, heat: '2150000', rank_change: 12, rank_trend: 'up' }],
        });
      }
      if (
        u.pathname === '/api/a-share/special-data/abnormal-monitor-list' ||
        u.pathname === '/api/a-share/special-data/anomaly-analysis-list' ||
        u.pathname === '/api/a-share/special-data/auction-stock-opportunities'
      ) {
        return sendOk({ timestamp: Date.now(), item: [] });
      }
      if (u.pathname === '/api/a-share-index/catalog/ths-index-list') {
        const tag = u.searchParams.get('tag');
        return sendOk({
          timestamp: Date.now(),
          item:
            tag === 'industry'
              ? [{ thscode: '881121.TI', name: '半导体及元件' }]
              : [{ thscode: '886042.TI', name: '白酒概念' }],
        });
      }
      if (u.pathname === '/api/a-share-index/prices/snapshot') {
        const codes = (u.searchParams.get('thscodes') || '').split(',').filter(Boolean);
        return sendOk({
          timestamp: Date.now(),
          total: codes.length,
          item: codes.map((c) => ({
            thscode: c,
            ticker: c.split('.')[0],
            last_price: 2860.5,
            price_change: 48.2,
            price_change_ratio_pct: 1.71,
            volume: 120000000,
            turnover: 58000000000,
          })),
        });
      }
      if (u.pathname === '/api/a-share-index/constituents/ths-stock-list') {
        return sendOk({
          timestamp: Date.now(),
          item: [
            { thscode: '002371.SZ', ticker: '002371', name: '北方华创' },
            { thscode: '688981.SH', ticker: '688981', name: '中芯国际' },
          ],
        });
      }
      return sendOk({ timestamp: Date.now(), item: [] });
    });
    await new Promise((resolve) => mockThsServer.listen(0, '127.0.0.1', resolve));
    const thsPort = mockThsServer.address().port;
    try {
      pool.setBaseUrl(`http://127.0.0.1:${thsPort}`);
      const mockAcc = pool.addAccount({ label: 'MockTHS', apiKey: 'ths_mock_live_key_123456', qpsLimit: 20 });
      await db.setMeta('is_demo_data', 'false');

      await sync.startTask('auction_snapshot');
      await sync.startTask('special_market_data');
      await sync.startTask('ths_indices_sectors');

      const postStats = await db.getCoverageStats();
      assert.equal(postStats.auctionCount, 30);
      assert.ok(postStats.limitPoolCount >= 1);
      assert.ok(postStats.dragonTigerCount >= 1);
      assert.ok(postStats.hotStockCount >= 1);
      assert.ok(postStats.sectorIndexCount >= 8);

      const specialOverview = await plugins.invokeTool('query_market_special_overview', {}, {});
      assert.equal(specialOverview.output.ok, true);
      assert.equal(specialOverview.output.limitUpLeaders[0].continue_day_cnt, 2);

      const lhbScreened = await math.execute({
        mode: 'hybrid',
        logic: 'AND',
        conditions: [],
        filterFormula: 'limit_up_days >= 2 and org_net_value > 1e8',
        scoreFormula: '50 * rank_pct(org_net_value) + 50 * rank_pct(auction_volume_ratio)',
        sortBy: 'model_score',
        sortOrder: 'DESC',
        limit: 10,
      });
      assert.equal(lhbScreened.ok, true);
      assert.equal(lhbScreened.rows[0]?.thscode, '300308.SZ');
      console.log('  ✓ Public HiThink Auction, Special-Data (Limit/LHB/Hot) & THS Sector Indices sync verified');

      // 6C. Verify 10-Year 2,400-Bar Non-Truncation, Official QFQ/HFQ Split Adjustment & Parquet Gap Auto-Escalation
      const fullParquetPath = path.join(tmpDir, 'mock_full_10y.parquet').replace(/\\/g, '/');
      const incParquetPath = path.join(tmpDir, 'mock_inc_10d.parquet').replace(/\\/g, '/');
      const adjParquetPath = path.join(tmpDir, 'mock_adj_events.parquet').replace(/\\/g, '/');

      // Build 2,400 trading days ending at 2026-12-29 Shanghai 00:00:00, with a 10-for-10 split (per_share_bonus=1.0) 10 bars ago
      const baseEndMs = Date.UTC(2026, 11, 29) - 8 * 3600 * 1000; // 2026-12-29 00:00:00+08:00 (Tuesday)
      const tenYearDays = [];
      let curMs = baseEndMs;
      while (tenYearDays.length < 2400) {
        const dow = new Date(curMs + 8 * 3600 * 1000).getUTCDay();
        if (dow !== 0 && dow !== 6) tenYearDays.unshift(curMs);
        curMs -= 86_400_000;
      }
      const splitDayMs = tenYearDays[tenYearDays.length - 10];

      await db.exec(`
        CREATE TEMP TABLE tmp_gen_full AS
        SELECT
          '600519.SH' AS thscode,
          'CNY' AS currency,
          '1d' AS interval,
          'none' AS adjusted,
          CAST(unnest AS BIGINT) AS date_ms,
          CASE WHEN unnest < ${splitDayMs} THEN 2000.0 ELSE 1000.0 END AS open_price,
          CASE WHEN unnest < ${splitDayMs} THEN 2020.0 ELSE 1010.0 END AS high_price,
          CASE WHEN unnest < ${splitDayMs} THEN 1980.0 ELSE 990.0 END AS low_price,
          CASE WHEN unnest < ${splitDayMs} THEN 2000.0 ELSE 1000.0 END AS close_price,
          CASE WHEN unnest < ${splitDayMs} THEN 1000000.0 ELSE 2000000.0 END AS volume,
          2000000000.0 AS turnover
        FROM UNNEST([${tenYearDays.join(',')}]);
        COPY tmp_gen_full TO '${fullParquetPath}' (FORMAT PARQUET);
        COPY (SELECT * FROM tmp_gen_full WHERE date_ms >= ${tenYearDays[tenYearDays.length - 10]}) TO '${incParquetPath}' (FORMAT PARQUET);
        COPY (
          SELECT
            '600519.SH' AS thscode,
            '600519' AS ticker,
            CAST(${splitDayMs} AS BIGINT) AS ex_date_ms,
            0.0 AS dividend_per_share,
            1.0 AS per_share_bonus,
            0.0 AS allotment_ratio,
            0.0 AS allotment_price,
            'CNY' AS currency
        ) TO '${adjParquetPath}' (FORMAT PARQUET);
        DROP TABLE tmp_gen_full;
      `);

      // Serve Parquet downloads & trading calendar from a temporary file server
      const dumpServer = http.createServer((req, res) => {
        const u = new URL(req.url || '/', `http://127.0.0.1:${dumpPort}`);
        const sendEnv = (data) => {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ code: 0, message: 'success', data }));
        };
        if (u.pathname === '/api/a-share/calendar/trading-days') {
          return sendEnv({
            timestamp: Date.now(),
            item: tenYearDays.slice(-240).map((ms) => ({
              date_ms: ms,
              date: new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, ''),
            })),
          });
        }
        if (u.pathname.endsWith('/daily-k/download-url')) {
          return sendEnv({
            presigned_url: `http://127.0.0.1:${dumpPort}/files/full.parquet`,
            presigned_url_expires_at: new Date(Date.now() + 300_000).toISOString(),
          });
        }
        if (u.pathname.endsWith('/daily-k-10d/download-url')) {
          return sendEnv({
            presigned_url: `http://127.0.0.1:${dumpPort}/files/inc.parquet`,
            presigned_url_expires_at: new Date(Date.now() + 300_000).toISOString(),
          });
        }
        if (u.pathname.endsWith('/adjustment-factors/download-url')) {
          return sendEnv({
            presigned_url: `http://127.0.0.1:${dumpPort}/files/adj.parquet`,
            presigned_url_expires_at: new Date(Date.now() + 300_000).toISOString(),
          });
        }
        if (u.pathname.startsWith('/files/')) {
          const fp = u.pathname.includes('full')
            ? fullParquetPath
            : u.pathname.includes('inc')
              ? incParquetPath
              : adjParquetPath;
          const buf = fs.readFileSync(fp);
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(buf.byteLength),
          });
          return res.end(buf);
        }
        return sendEnv({ item: [] });
      });
      await new Promise((resolve) => dumpServer.listen(0, '127.0.0.1', resolve));
      var dumpPort = dumpServer.address().port;
      try {
        pool.setBaseUrl(`http://127.0.0.1:${dumpPort}`);
        // Trigger auto_kline_sync when DB only has 30 stocks (<1000) -> MUST auto-escalate to FULL 10Y daily-k + adjustment-factors!
        await sync.startTask('auto_kline_sync');

        // Also align quotes_snapshot for 600519.SH to post-split 1000 on 2026-12-30 to verify live quote candle tail append!
        const nextTradingDayMs = baseEndMs + 86_400_000; // 2026-12-30 (Wednesday)
        await db.upsertQuotesSnapshot(
          [
            {
              thscode: '600519.SH',
              ticker: '600519',
              last_price: 1005.0,
              price_change: 5.0,
              price_change_ratio_pct: 0.5,
              open_price: 1000.0,
              high_price: 1008.0,
              low_price: 998.0,
              prev_price: 1000.0,
              volume: 1800000,
              turnover: 1809000000,
            },
          ],
          nextTradingDayMs + 14 * 3600 * 1000,
        );

        const qfqBundle = await db.getStockDetailBundle('600519.SH', 'annual', 'forward', 3000);
        const rawBundle = await db.getStockDetailBundle('600519.SH', 'annual', 'none', 3000);
        const hfqBundle = await db.getStockDetailBundle('600519.SH', 'annual', 'backward', 3000);

        // Must contain all 2,400 Parquet bars + 1 appended live quote bar = 2,401 bars reaching 2026-12-30, NEVER truncated at 500!
        assert.equal(qfqBundle.klines.length, 2401, `Expected 2401 bars (2400 Parquet + 1 live quote), got ${qfqBundle.klines.length}`);
        assert.equal(qfqBundle.klineMeta?.appendedLiveQuoteBar, true, 'Should append today live quote bar when newer than Parquet');
        const lastKlineYmd = new Date(
          qfqBundle.klines[qfqBundle.klines.length - 1].date_ms + 8 * 3600 * 1000,
        )
          .toISOString()
          .slice(0, 10);
        assert.equal(lastKlineYmd, '2026-12-30', `Latest K-line date must reach 2026-12-30, got ${lastKlineYmd}`);

        // Verify unadjusted pre-split bar is 2000, while QFQ pre-split bar is smoothly scaled to 1000 (0% fake crash!)
        assert.equal(rawBundle.klines[0].close_price, 2000);
        assert.equal(qfqBundle.klines[0].close_price, 1000);
        assert.equal(hfqBundle.klines[2399].close_price, 2000);
        assert.equal(hfqBundle.klines[2400].close_price, 2010);
        assert.ok(
          Math.abs(qfqBundle.overview?.ret_20d ?? 999) < 0.01,
          `Split-adjusted 20d return on daily_bars should be ~0%, got ${qfqBundle.overview?.ret_20d}`,
        );
        assert.ok(
          Math.abs((qfqBundle.overview?.vwap_20d ?? 0) - 1000) < 0.01,
          `Split-adjusted 20d VWAP should be ~1000, got ${qfqBundle.overview?.vwap_20d}`,
        );
        console.log('  ✓ 10-Year 2,401-bar continuity, live candle tail append, QFQ/HFQ split adjustment & Parquet gap auto-escalation verified');
      } finally {
        dumpServer.close();
      }

      // Restore 30-stock seeded universe for step 7 AI screening assertions
      await engine.seedDemoUniverse(db);

      pool.removeAccount(mockAcc.id);
    } finally {
      mockThsServer.close();
    }

    // 7. Natural-Language Creator Mode + Zero-Loss AI Screening Deliverable Materialization
    console.log('[7/8] Testing AI Zero-Loss Result Materialization & Natural-Language Skill/Plugin Creator...');
    const mock = await startMockLlmServer();
    try {
      llmRegistry.upsertProvider({
        id: 'mock-local',
        kind: 'custom',
        providerKey: 'mock-local',
        displayName: 'Mock Local OpenAI',
        protocol: 'openai',
        baseURL: `http://127.0.0.1:${mock.port}/v1`,
        apiKey: 'sk-mock-local',
        models: ['mock-gpt'],
        setActive: true,
      });

      // 7A: Screening without publish_screening_result MUST auto-materialize deliverable & executedScreening!
      const streamEventsA = [];
      const turnA = await agent.runChatTurn(
        [],
        'MOCK_SCREEN_NO_PUBLISH',
        null,
        (evt) => streamEventsA.push(evt),
        { sessionId: 'sess-a' },
      );
      assert.ok(turnA.executedScreening && turnA.executedScreening.rows.length > 0, 'executedScreening must be captured');
      assert.ok(turnA.deliverable && turnA.deliverable.picks.length > 0, 'auto-synthesized deliverable must be present');
      assert.equal(turnA.deliverable.autoSynthesized, true);
      assert.ok(turnA.toolTraces?.[0]?.rawPreviewJson, 'expandable tool trace JSON must be preserved');
      assert.ok(streamEventsA.some((e) => e.type === 'executed-screening'));
      console.log(`  ✓ Zero-loss AI screening verified: auto-materialized ${turnA.deliverable.picks.length} picks (matched ${turnA.executedScreening.totalMatched})`);

      // 7B: Natural-Language Creator Mode builds & hot-mounts both a SKILL.md and a Plugin with Board!
      const turnB = await agent.runChatTurn(
        [],
        'MOCK_CREATOR_BUILD',
        null,
        () => undefined,
        { sessionId: 'sess-b', creatorMode: true },
      );
      assert.equal(turnB.createdExtensions?.length, 2, 'Should create 1 skill + 1 plugin');
      assert.ok(extChangedCount >= 2, 'onExtensionsChanged must broadcast hot-reload');

      const createdSkill = skills.getSkill('cash-cow-shield');
      assert.ok(createdSkill, 'Newly created SKILL.md must be immediately queryable');
      assert.equal(createdSkill.slashCommand, '/cash-cow-shield');

      const boardRes = await plugins.runPluginBoardQuery('@user/plugin-cash-radar');
      assert.equal(boardRes.ok, true);
      assert.ok((boardRes.rawRows?.length ?? 0) > 0, 'Hot-mounted plugin board SQL must return live DuckDB rows');

      const customToolInvoke = await plugins.invokeTool('scan_cash_cow_leaders', {}, {});
      assert.equal(customToolInvoke.pluginId, '@user/plugin-cash-radar');
      assert.equal(customToolInvoke.output.ok, true);
      console.log(
        `  ✓ Natural-language Creator verified: hot-installed /cash-cow-shield & @user/plugin-cash-radar (board rows=${boardRes.rawRows.length})`,
      );
    } finally {
      mock.server.close();
    }

    console.log('[8/8] ALL HEADLESS INTEGRATION CHECKS PASSED!');
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
