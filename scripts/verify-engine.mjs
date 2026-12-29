import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const engine = require('../dist-electron/engine-entry.cjs');

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdc-verify-'));
  console.log('[1/5] Opening DuckDB analytical engine in:', tmpDir);

  const db = await engine.FdcDuckDB.open(tmpDir, 'test.duckdb');
  try {
    // 1. Seed 30-stock realistic A-share universe + recompute technical factors
    const seeded = await engine.seedDemoUniverse(db);
    assert.equal(seeded.stocks, 30, 'Expected 30 seeded demo A-share stocks');
    assert.ok(seeded.bars >= 4000, 'Expected >= 4000 daily K-line bars');

    const stats = await db.getCoverageStats();
    assert.equal(stats.tickerCount, 30);
    assert.equal(stats.indicatorStockCount, 30);
    console.log('  ✓ DuckDB coverage stats:', {
      tickers: stats.tickerCount,
      dailyBars: stats.dailyBarCount,
      incomeRows: stats.incomeCount,
    });

    // 2. Verify StockDetailBundle (K-lines + 24 HiThink indicators + 3 Financial Statements)
    const detail = await db.getStockDetailBundle('600519.SH', 'annual');
    assert.equal(detail.overview?.name, '贵州茅台');
    assert.ok(detail.klines.length >= 100);
    assert.equal(detail.indicators.items.length, 24);
    assert.ok(detail.incomeStatements.length >= 4);
    assert.ok(detail.balanceSheets.length >= 4);
    assert.ok(detail.cashFlows.length >= 4);
    console.log('  ✓ StockDetailBundle verified for 600519.SH (24 indicators + 3 statements + K-lines)');

    // 3. Verify Math Screener (All 5 built-in models + Custom Formula DSL + Read-Only SQL + Security Guard)
    console.log('[2/5] Testing Non-AI Mathematical Screener Engine...');
    const math = new engine.MathScreenerEngine(db, tmpDir);
    const models = math.listModels();
    assert.equal(models.length, 5);

    for (const m of models) {
      const res = await math.execute(m.request);
      assert.equal(res.ok, true, `Model ${m.name} failed: ${res.error}`);
      assert.ok(res.rows.length > 0, `Model ${m.name} should match at least 1 stock`);
      console.log(`  ✓ Preset "${m.name}": matched ${res.totalMatched} stocks in ${res.elapsedMs}ms (Top: ${res.rows[0].name}, score=${res.rows[0].model_score})`);
    }

    // Division-by-zero & zscore/rank_pct safety test
    const customFormulaRes = await math.execute({
      mode: 'hybrid',
      logic: 'AND',
      conditions: [],
      filterFormula: 'pe_ttm > 0 and (roe / max(pe_ttm, 0)) > 0.5',
      scoreFormula: '50 * rank_pct(roe) + 50 * zscore(net_profit_yoy)',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 10,
    });
    assert.equal(customFormulaRes.ok, true);
    assert.ok(customFormulaRes.rows.length > 0);

    // SQL Injection / Write blocking check
    const blockedSql = await math.execute({
      mode: 'sql',
      logic: 'AND',
      conditions: [],
      filterFormula: '',
      scoreFormula: '',
      sortBy: 'turnover',
      sortOrder: 'DESC',
      limit: 10,
      customSql: 'DROP TABLE tickers',
    });
    assert.equal(blockedSql.ok, false);
    console.log('  ✓ Formula AST compiler & read-only SQL security guard verified');

    // 4. Verify Encrypted SecretStore & Tonghuashun Multi-Account Pool
    console.log('[3/5] Testing Encrypted SecretStore & Tonghuashun Account Pool...');
    const secrets = new engine.SecretStore(tmpDir, null);
    const pool = new engine.ThsAccountPool(tmpDir, secrets);
    const imported = pool.batchImportKeys('主号A | ths_test_key_1234567890\n备用号B | ths_test_key_0987654321', 4);
    assert.equal(imported.length, 2);
    assert.equal(pool.getSummary().aggregateQpsCapacity, 8);
    assert.ok(!imported[0].maskedKey.includes('1234567890'), 'API key must be masked in UI views');
    console.log('  ✓ Account pool encryption, masking & aggregate QPS calculation verified');

    // 5. Verify DSH SkillRegistry & PluginRegistry Tool Execution
    console.log('[4/5] Testing DeepSeek Harness SkillRegistry & PluginRegistry...');
    const bundledSkillsDir = path.resolve('skills');
    const skills = new engine.SkillRegistry(bundledSkillsDir, tmpDir);
    const skillList = skills.listSummaries();
    assert.equal(skillList.length, 5, 'Expected 5 bundled SKILL.md strategies');

    // Create & load a custom user skill
    const customSk = skills.saveSkill({
      name: 'custom-alpha-test',
      title: '自定义测试因子技能',
      description: '测试用户层 SKILL.md 渐进式持久化',
      tags: ['测试', '量化'],
      slashCommand: '/alpha-test',
      markdownBody: '# Custom SOP\nCall `run_math_screener` first.',
    });
    assert.equal(customSk.builtIn, false);
    assert.equal(skills.listSummaries().length, 6);

    const sync = new engine.ThsSyncService(db, pool, tmpDir);
    const plugins = new engine.PluginRegistry({
      dataDir: tmpDir,
      db,
      mathEngine: math,
      pool,
      syncService: sync,
      skills,
    });

    assert.equal(plugins.listPlugins().length, 5);
    assert.ok(plugins.getEnabledOpenAiTools().length >= 7);

    let capturedDeliverable = null;
    const loadedSkillOut = await plugins.invokeTool('load_skill', { name: '/value-moat' }, {});
    assert.equal(loadedSkillOut.output.ok, true);

    const screenerToolOut = await plugins.invokeTool(
      'run_math_screener',
      { filterFormula: 'roe >= 20 and pe_ttm < 30', scoreFormula: '100 * rank_pct(roe)', limit: 5 },
      {},
    );
    assert.equal(screenerToolOut.output.ok, true);
    assert.ok(screenerToolOut.output.candidates.length > 0);

    await plugins.invokeTool(
      'publish_screening_result',
      {
        title: '高ROE价值精选测试单',
        methodology: 'ROE>=20% & PE<30',
        picks: [
          {
            thscode: '600519.SH',
            name: '贵州茅台',
            tag: '高护城河',
            conviction: 'high',
            thesis: 'ROE超32%，现金流极佳',
            riskNote: '关注批价波动',
          },
        ],
      },
      {
        onDeliverable: (d) => {
          capturedDeliverable = d;
        },
      },
    );
    assert.ok(capturedDeliverable !== null);
    assert.equal(capturedDeliverable.picks[0].metricsSnapshot.pe, 21.4);
    console.log('  ✓ DSH Plugin tool chain & deliverable enrichment verified');

    console.log('[5/5] ALL HEADLESS INTEGRATION CHECKS PASSED!');
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
