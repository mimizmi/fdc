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
    console.log('  ✓ DuckDB warehouse & 24-indicator StockDetailBundle verified');

    // 2. Math Screener Engine (including thscodes filter for Explorer AI pool push)
    console.log('[2/8] Testing Non-AI Mathematical Screener Engine & thscodes subset filter...');
    const math = new engine.MathScreenerEngine(db, tmpDir);
    for (const m of math.listModels()) {
      const res = await math.execute(m.request);
      assert.equal(res.ok, true, `Model ${m.name} failed: ${res.error}`);
      assert.ok(res.rows.length > 0);
    }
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
    console.log('  ✓ All 5 quantitative models, AST compiler & thscodes Explorer filter verified');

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
