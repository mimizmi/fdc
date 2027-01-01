import fs from 'node:fs';
import path from 'node:path';
import { FACTOR_CATALOG } from '../../shared/factors';
import type {
  AiCreatedExtensionArtifact,
  AiExecutedScreeningPayload,
  AiScreeningDeliverable,
  CustomPluginBoardSpec,
  FdcPluginManifest,
  PluginToolManifest,
} from '../../shared/types';
import { FdcDuckDB } from '../db/duckdb-engine';
import { MathScreenerEngine } from '../screener/math-engine';
import { JsonStateStore } from '../security/secret-store';
import { ThsAccountPool } from '../ths/account-pool';
import { ThsSyncService } from '../ths/sync-service';
import type { AutomationSchedulerService } from '../automation/automation-scheduler';
import { formatScheduleSummary } from '../automation/automation-scheduler';
import { SkillRegistry } from './skill-registry';

export interface ToolExecutionContext {
  onDeliverable?: (deliverable: AiScreeningDeliverable) => void;
  onExecutedScreening?: (payload: AiExecutedScreeningPayload) => void;
  onExtensionCreated?: (artifact: AiCreatedExtensionArtifact) => void;
  onSkillActivated?: (skillName: string) => void;
  onExtensionsMutated?: () => void;
}

interface InternalToolRegistration {
  pluginId: string;
  manifest: PluginToolManifest;
  execute: (args: Record<string, any>, ctx: ToolExecutionContext) => Promise<unknown>;
}

interface InternalPluginRecord {
  manifest: Omit<FdcPluginManifest, 'enabled' | 'tools'>;
  tools: InternalToolRegistration[];
}

export interface CustomDeclarativeToolSpec {
  name: string;
  description: string;
  kind: 'sql' | 'formula';
  sql?: string;
  filterFormula?: string;
  scoreFormula?: string;
  limit?: number;
}

export interface CustomDeclarativePluginFile {
  id: string;
  name: string;
  version: string;
  author?: string;
  description: string;
  category?: 'data' | 'quant' | 'research' | 'workflow';
  tools: CustomDeclarativeToolSpec[];
  board?: CustomPluginBoardSpec;
}

/**
 * Mirrors DeepSeek Harness "Everything is a Plugin" microkernel + Hot-Reloadable Creator Runtime:
 * - Built-in plugins for Skill Loading, Deterministic Math Screening, DuckDB Warehouse, HiThink Live API, Deliverables
 * - Built-in `@fdc/plugin-harness-creator` allowing AI to inspect schemas, dry-run validate against DuckDB,
 *   and hot-create/modify/remove `SKILL.md` skills and `.plugin.json` plugins (with live tools & custom UI board tabs!)
 */
export class PluginRegistry {
  private plugins = new Map<string, InternalPluginRecord>();
  private stateStore: JsonStateStore<{ disabledPlugins: string[] }>;
  private userPluginsDir: string;
  private db: FdcDuckDB;
  private mathEngine: MathScreenerEngine;
  private pool: ThsAccountPool;
  private syncService: ThsSyncService;
  private skills: SkillRegistry;
  private automationService: AutomationSchedulerService | null = null;
  private onExtensionsChanged?: () => void;

  constructor(deps: {
    dataDir: string;
    db: FdcDuckDB;
    mathEngine: MathScreenerEngine;
    pool: ThsAccountPool;
    syncService: ThsSyncService;
    skills: SkillRegistry;
    onExtensionsChanged?: () => void;
  }) {
    this.db = deps.db;
    this.mathEngine = deps.mathEngine;
    this.pool = deps.pool;
    this.syncService = deps.syncService;
    this.skills = deps.skills;
    this.onExtensionsChanged = deps.onExtensionsChanged;
    this.userPluginsDir = path.join(deps.dataDir, 'plugins');
    fs.mkdirSync(this.userPluginsDir, { recursive: true });
    this.stateStore = new JsonStateStore<{ disabledPlugins: string[] }>(
      deps.dataDir,
      'plugins-state.json',
      { disabledPlugins: [] },
    );

    this.rebuildAllPlugins();
  }

  setExtensionsChangedListener(cb: () => void): void {
    this.onExtensionsChanged = cb;
  }

  setAutomationService(automation: AutomationSchedulerService): void {
    this.automationService = automation;
  }

  getUserPluginsDir(): string {
    return this.userPluginsDir;
  }

  rebuildAllPlugins(): void {
    this.plugins.clear();
    this.registerBuiltInPlugins();
    this.loadExternalDeclarativePlugins();
  }

  private registerPlugin(
    meta: Omit<FdcPluginManifest, 'enabled' | 'tools'>,
    tools: Array<{
      name: string;
      description: string;
      parametersSchema: Record<string, unknown>;
      execute: (args: Record<string, any>, ctx: ToolExecutionContext) => Promise<unknown>;
    }>,
  ): void {
    this.plugins.set(meta.id, {
      manifest: meta,
      tools: tools.map((t) => ({
        pluginId: meta.id,
        manifest: {
          name: t.name,
          description: t.description,
          parametersSchema: t.parametersSchema,
        },
        execute: t.execute,
      })),
    });
  }

  private registerBuiltInPlugins(): void {
    // 1. Progressive Skill Loader Plugin
    this.registerPlugin(
      {
        id: '@fdc/plugin-tool-skill',
        name: 'DSH 渐进式技能加载器',
        version: '1.1.0',
        author: 'FDC Core',
        description: '按需渐进式加载 SKILL.md 投资分析规程，平时仅保留轻量摘要以节省上下文并提升推理专注度。',
        category: 'workflow',
        builtIn: true,
      },
      [
        {
          name: 'load_skill',
          description:
            '按名称加载某个投资分析 Skill 的完整 SKILL.md 操作指南。当用户的意图匹配技能目录中的某项专长（或用户输入了 /skill 命令）时首先调用此工具。',
          parametersSchema: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: 'Skill 名称或斜杠命令，例如 value-moat-screener 或 dsh-extension-creator',
              },
            },
            required: ['name'],
          },
          execute: async (args, ctx) => {
            const detail = this.skills.getSkill(String(args.name ?? ''));
            if (!detail) {
              return {
                ok: false,
                error: `未找到名为 "${args.name}" 的 Skill`,
                available: this.skills.listSummaries().map((s) => s.name),
              };
            }
            ctx.onSkillActivated?.(detail.name);
            return {
              ok: true,
              name: detail.name,
              title: detail.title,
              instructions: detail.markdownBody,
            };
          },
        },
      ],
    );

    // 2. Deterministic Math & Factor Screener Plugin
    this.registerPlugin(
      {
        id: '@fdc/plugin-math-screener',
        name: '无幻觉向量化因子选股引擎',
        version: '1.1.0',
        author: 'FDC Quant',
        description: '让 AI 调用底层确定性数学公式与横截面分位打分引擎初筛全市场股票，并将筛选结果自动同步至选股工作台。',
        category: 'quant',
        builtIn: true,
      },
      [
        {
          name: 'run_math_screener',
          description:
            '在本地 DuckDB 全市场横截面因子视图 v_stock_factors 上运行数学过滤公式与综合打分公式，返回精确的候选股票列表与估值/财务指标。',
          parametersSchema: {
            type: 'object',
            properties: {
              filterFormula: {
                type: 'string',
                description:
                  '数学过滤表达式，例如 "close > vwap_20d and pe_ttm > 0 and pe_ttm <= 28 and roe >= 14"。支持字段包括: close, last_price, open_price, high_price, low_price, prev_price, vwap, vwap_5d, vwap_20d, vwap_60d, vwap_bias_pct, vwap20_bias_pct, amplitude_pct, close_position_pct, turnover, volume, float_market_cap, turnover_rate_pct, ma5, ma10, ma20, ma60, ma120, ma250, ma20_bias_pct, ret_5d, ret_10d, ret_20d, ret_60d, ret_120d, ret_250d, rsi_14, mfi_14, cmf_20d, atr_14, atr_pct, bb_width_pct, bb_pct_b, volatility_20d, max_drawdown_60d_pct, sharpe_60d, vol_ratio_5d, turnover_ma20, high_52w_pct, industry_change_pct, alpha_vs_industry_pct, pe_ttm, pb_mrq, ps_ttm, pcf_ttm, ep_yield_pct, bp_yield_pct, peg_ratio, fcf_yield_pct, roe, deduct_roe, roa, gross_margin, net_margin, revenue_yoy, net_profit_yoy, debt_to_assets, current_ratio, net_profit_cash_content, ocf_to_revenue, fcf, ar_to_revenue_pct, rd_ratio_pct, auction_pct, auction_volume_ratio, is_limit_up, limit_up_days, seal_money, lhb_net_value, org_net_value, hot_rank',
              },
              scoreFormula: {
                type: 'string',
                description:
                  '可选横截面综合打分公式，支持全市场 rank_pct(x)/zscore(x) 与同行业中性化 ind_rank_pct(x)/ind_zscore(x)，例如 "35 * ind_rank_pct(roe) + 30 * rank_pct(ep_yield_pct) + 35 * rank_pct(cmf_20d)"',
              },
              sortBy: {
                type: 'string',
                description: '排序字段，默认 model_score（若有打分公式）或 roe / ret_20d / turnover',
              },
              sortOrder: {
                type: 'string',
                enum: ['DESC', 'ASC'],
              },
              onlyWatchlist: {
                type: 'boolean',
                description: '是否仅在用户自选股池内筛选',
              },
              limit: {
                type: 'number',
                description: '返回条数上限，建议 10~30',
              },
            },
          },
          execute: async (args, ctx) => {
            const filterFormula = String(args.filterFormula ?? '');
            const scoreFormula = String(args.scoreFormula ?? '');
            const res = await this.mathEngine.execute({
              mode: 'hybrid',
              logic: 'AND',
              conditions: [],
              filterFormula,
              scoreFormula,
              sortBy: String(args.sortBy || (scoreFormula ? 'model_score' : 'turnover')),
              sortOrder: args.sortOrder === 'ASC' ? 'ASC' : 'DESC',
              onlyWatchlist: Boolean(args.onlyWatchlist),
              limit: Math.min(50, Math.max(1, Number(args.limit ?? 15))),
            });
            if (!res.ok) {
              return { ok: false, error: res.error };
            }

            if (res.rows.length > 0) {
              ctx.onExecutedScreening?.({
                filterFormula,
                scoreFormula,
                totalMatched: res.totalMatched,
                rows: res.rows,
              });
            }

            return {
              ok: true,
              totalMatched: res.totalMatched,
              filterFormula,
              scoreFormula,
              summary: res.summary,
              candidates: res.rows.map((r) => ({
                thscode: r.thscode,
                name: r.name,
                industry: r.industry,
                model_score: r.model_score,
                close: r.close,
                vwap: r.vwap !== null ? Number(r.vwap.toFixed(2)) : null,
                vwap_20d: r.vwap_20d !== null ? Number(r.vwap_20d.toFixed(2)) : null,
                change_pct: r.price_change_ratio_pct,
                turnover_rate_pct:
                  r.turnover_rate_pct !== null ? Number(r.turnover_rate_pct.toFixed(2)) : null,
                ret_20d: r.ret_20d,
                rsi_14: r.rsi_14 !== null ? Number(r.rsi_14.toFixed(1)) : null,
                cmf_20d: r.cmf_20d !== null ? Number(r.cmf_20d.toFixed(3)) : null,
                ma20_bias_pct: r.ma20_bias_pct !== null ? Number(r.ma20_bias_pct.toFixed(2)) : null,
                pe_ttm: r.pe_ttm,
                pb_mrq: r.pb_mrq,
                roe: r.roe,
                gross_margin: r.gross_margin,
                revenue_yoy: r.revenue_yoy,
                net_profit_yoy: r.net_profit_yoy,
                debt_to_assets: r.debt_to_assets,
                net_profit_cash_content: r.net_profit_cash_content,
                rd_ratio_pct: r.rd_ratio_pct !== null ? Number(r.rd_ratio_pct.toFixed(2)) : null,
                limit_up_days: r.limit_up_days,
                org_net_value: r.org_net_value,
                hot_rank: r.hot_rank,
              })),
            };
          },
        },
        {
          name: 'run_multi_model_set_screener',
          description:
            '对多个已保存的无 AI 量化数学模型执行集合代数运算：交集 (intersect, A∩B)、并集 (union, A∪B)、差集 (difference, 主模型A排除B)、全市场补集 (complement, U-A)、异或集 (symmetric_diff) 或 K-of-N 投票共振 (at_least_k)，并将结果实时同步到右侧工作台表格。',
          parametersSchema: {
            type: 'object',
            properties: {
              operator: {
                type: 'string',
                enum: ['intersect', 'union', 'difference', 'complement', 'symmetric_diff', 'at_least_k'],
                description: '集合运算符：intersect(交集)/union(并集)/difference(主模型A减去其余模型)/complement(补集)/symmetric_diff(单模型独有)/at_least_k(至少命中K个模型)',
              },
              modelIds: {
                type: 'array',
                items: { type: 'string' },
                description: '参与运算的数学模型 ID 数组（可通过 inspect_automation_capabilities 查看全部模型 ID），如 ["builtin-value-moat", "builtin-vwap-volume-flow"]',
              },
              primaryModelId: {
                type: 'string',
                description: '差集 (A - B) 或主模型打分策略下的主模型 A 的 ID（默认取 modelIds[0]）',
              },
              minHitCount: {
                type: 'number',
                description: '当 operator 为 at_least_k 时要求的最小命中模型数 K（如 2）',
              },
              scoreStrategy: {
                type: 'string',
                enum: ['equal_avg', 'weighted_sum', 'primary_model', 'hit_count_first'],
                description: '综合打分聚合策略，默认 equal_avg 或 hit_count_first',
              },
              limit: {
                type: 'number',
                description: '返回条数上限，默认 20',
              },
            },
            required: ['operator', 'modelIds'],
          },
          execute: async (args, ctx) => {
            const ids: string[] = Array.isArray(args.modelIds) ? args.modelIds.map(String) : [];
            const operator = (args.operator || 'intersect') as import('../../shared/types').MultiModelSetOperator;
            const res = await this.mathEngine.executeSetOperation({
              operator,
              primaryModelId: String(args.primaryModelId || ids[0] || ''),
              models: ids.map((id) => ({ modelId: id, weight: 1 })),
              minHitCount: args.minHitCount ? Number(args.minHitCount) : undefined,
              scoreStrategy: (args.scoreStrategy || 'equal_avg') as import('../../shared/types').MultiModelScoreStrategy,
              sortBy: 'model_score',
              sortOrder: 'DESC',
              limit: Math.min(50, Math.max(1, Number(args.limit ?? 20))),
            });
            if (!res.ok) return { ok: false, error: res.error };

            if (res.rows.length > 0) {
              ctx.onExecutedScreening?.({
                filterFormula: '',
                scoreFormula: '',
                totalMatched: res.totalMatched,
                rows: res.rows,
              });
            }
            return {
              ok: true,
              operator,
              totalMatched: res.totalMatched,
              breakdown: res.breakdown,
              candidates: res.rows.map((r) => ({
                thscode: r.thscode,
                name: r.name,
                industry: r.industry,
                model_score: r.model_score,
                matchedModels: res.attributions[r.thscode]?.matchedModelNames ?? [],
                close: r.close,
                vwap_20d: r.vwap_20d !== null ? Number(r.vwap_20d.toFixed(2)) : null,
                pe_ttm: r.pe_ttm,
                roe: r.roe,
                net_profit_yoy: r.net_profit_yoy,
              })),
            };
          },
        },
      ],
    );

    // 3. DuckDB Analytical Warehouse & Deep Financial Inspector Plugin
    this.registerPlugin(
      {
        id: '@fdc/plugin-market-warehouse',
        name: '本地金融数仓与三表深研插件',
        version: '1.1.0',
        author: 'FDC Data',
        description: '提供本地 DuckDB 市场概览、只读 SQL 跨表统计及单股三大财务报表/五维24项官方指标深度穿透查询。',
        category: 'data',
        builtIn: true,
      },
      [
        {
          name: 'get_market_overview',
          description: '获取本地数据库当前覆盖的股票数量、最新行情时间、自选股列表及数据就绪情况。',
          parametersSchema: { type: 'object', properties: {} },
          execute: async () => {
            const stats = await this.db.getCoverageStats();
            const watch = await this.db.queryRows<{ thscode: string; name: string; industry: string }>(
              `SELECT w.thscode, t.name, t.industry FROM watchlist w LEFT JOIN tickers t ON w.thscode = t.thscode LIMIT 50`,
            );
            return { stats, watchlist: watch.rows };
          },
        },
        {
          name: 'inspect_stock_financials',
          description: '查询指定股票（最多 5 个 thscode 批量对比）的完整行情技术面、估值、24项五维财务指标与多期利润表/资产负债表/现金流量表。',
          parametersSchema: {
            type: 'object',
            properties: {
              thscodes: {
                type: 'array',
                items: { type: 'string' },
                description: '完整同花顺股票代码数组，如 ["600519.SH", "000858.SZ"]',
              },
              period: {
                type: 'string',
                enum: ['annual', 'quarterly'],
                description: '财报周期类型，默认 annual 或 quarterly',
              },
            },
            required: ['thscodes'],
          },
          execute: async (args) => {
            const codes: string[] = Array.isArray(args.thscodes)
              ? args.thscodes.slice(0, 5).map((c) => String(c).toUpperCase())
              : [];
            const period = args.period === 'annual' ? 'annual' : 'quarterly';
            const results = [];
            for (const code of codes) {
              const bundle = await this.db.getStockDetailBundle(code, period);
              results.push({
                thscode: code,
                overview: bundle.overview,
                latestIndicatorsReport: bundle.indicators.report,
                indicators: bundle.indicators.items.map((i) => ({
                  ability: i.ability,
                  label: i.label,
                  value: i.value !== null ? `${i.value}${i.unit}` : null,
                })),
                recentIncomeStatements: bundle.incomeStatements.slice(0, 4),
                recentBalanceSheets: bundle.balanceSheets.slice(0, 3),
                recentCashFlows: bundle.cashFlows.slice(0, 3),
              });
            }
            return { count: results.length, stocks: results };
          },
        },
        {
          name: 'query_duckdb_sql',
          description:
            '对本地 DuckDB 执行只读 SELECT 分析查询。核心表包括：v_stock_factors（40列全维因子横截面）、daily_bars、income_statements、balance_sheets、cash_flow_statements、financial_indicators。',
          parametersSchema: {
            type: 'object',
            properties: {
              sql: {
                type: 'string',
                description: '只读 DuckDB SELECT 查询语句（建议包含 thscode, name 列并加 LIMIT 30）',
              },
            },
            required: ['sql'],
          },
          execute: async (args, ctx) => {
            const sql = String(args.sql ?? '');
            const res = await this.mathEngine.execute({
              mode: 'sql',
              logic: 'AND',
              conditions: [],
              filterFormula: '',
              scoreFormula: '',
              sortBy: 'turnover',
              sortOrder: 'DESC',
              limit: 40,
              customSql: sql,
            });
            if (res.ok && res.rows.length > 0) {
              ctx.onExecutedScreening?.({
                filterFormula: '',
                scoreFormula: '',
                totalMatched: res.rows.length,
                rows: res.rows,
              });
            }
            return res.ok
              ? { ok: true, rowCount: res.totalMatched, columns: res.columns, rows: res.rawRows }
              : { ok: false, error: res.error };
          },
        },
      ],
    );

    // 4. HiThink Official API Live Connector
    this.registerPlugin(
      {
        id: '@fdc/plugin-hithink-live',
        name: '同花顺扶摇实时取数连接器',
        version: '1.1.0',
        author: 'FDC Connector',
        description: '通过同花顺多账号并发调度池即时搜索标的或拉取某只股票的最新官方实时行情、K线与三表入库。',
        category: 'data',
        builtIn: true,
      },
      [
        {
          name: 'search_hithink_tickers',
          description: '按股票简称或代码模糊搜索本地库与同花顺官方代码目录，消歧获取标准 thscode（如 600519.SH）。',
          parametersSchema: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '股票名称或代码关键词' },
            },
            required: ['query'],
          },
          execute: async (args) => {
            const q = String(args.query ?? '').trim();
            if (!q) return { items: [] };
            const safe = q.replace(/'/g, "''");
            const local = await this.db.queryRows(
              `SELECT thscode, name, exchange, industry, last_price, pe_ttm, roe FROM v_stock_factors WHERE thscode ILIKE '%${safe}%' OR name ILIKE '%${safe}%' LIMIT 15`,
            );
            if (local.rows.length > 0 || !this.pool.hasUsableAccount()) {
              return { source: 'local_duckdb', items: local.rows };
            }
            const remote = await this.pool.request<{ item: any[] }>('/api/meta/tickers/search', {
              q,
              limit: 10,
            });
            return { source: 'hithink_remote', items: remote?.item ?? [] };
          },
        },
        {
          name: 'sync_live_stock_data',
          description: '当某只目标股票本地缺少最新财报或K线、且同花顺账号池已配置可用账号时，即时从同花顺官方API拉取该股最新全套数据（含竞价流通市值、龙虎榜机构明细与异动解读）入库。',
          parametersSchema: {
            type: 'object',
            properties: {
              thscode: { type: 'string', description: '标准同花顺代码，如 600519.SH' },
            },
            required: ['thscode'],
          },
          execute: async (args) => {
            if (!this.pool.hasUsableAccount()) {
              return {
                ok: false,
                error: '当前同花顺账号池未配置可用 API Key，已继续使用本地数仓已有数据。',
              };
            }
            const code = String(args.thscode ?? '').trim().toUpperCase();
            await this.syncService.syncSingleStockDeep(code);
            const bundle = await this.db.getStockDetailBundle(code, 'quarterly');
            return {
              ok: true,
              thscode: code,
              overview: bundle.overview,
              special: bundle.special,
              klineBarsLoaded: bundle.klines.length,
            };
          },
        },
        {
          name: 'query_market_special_overview',
          description:
            '查询本地数仓中已入库的公开特色盘面与板块情绪快照：涨停连板龙头、龙虎榜机构净买前排、同花顺热股榜/飙升榜以及领涨行业/概念指数（可选触发在线刷新）。',
          parametersSchema: {
            type: 'object',
            properties: {
              refreshOnline: {
                type: 'boolean',
                description: '若同花顺账号池有在线可用Key，是否先从官方公开特色API刷新一次最新榜单',
              },
            },
          },
          execute: async (args) => {
            if (args.refreshOnline && this.pool.hasUsableAccount() && !this.syncService.getActiveJob()) {
              try {
                await this.syncService.startTask('special_market_data');
              } catch {
                // fallback to cached DB snapshot
              }
            }
            const [limitUps, lhbOrgs, hotStocks, topSectors, limitStatsRaw] = await Promise.all([
              this.db.queryRows(
                `SELECT l.thscode, t.name, l.continue_day_cnt, l.continue_day_text, l.seal_money, l.limit_time, l.limit_reason
                 FROM limit_pool_daily l LEFT JOIN tickers t ON l.thscode = t.thscode
                 WHERE l.is_limit_up = 1
                 ORDER BY l.continue_day_cnt DESC, l.seal_money DESC NULLS LAST LIMIT 15`,
              ),
              this.db.queryRows(
                `SELECT d.thscode, t.name, d.trade_date, d.lhb_net_value, d.org_net_value, d.hot_money_net_value, d.limit_reason
                 FROM dragon_tiger_latest d LEFT JOIN tickers t ON d.thscode = t.thscode
                 ORDER BY COALESCE(d.org_net_value, d.lhb_net_value, 0) DESC LIMIT 15`,
              ),
              this.db.queryRows(
                `SELECT h.thscode, t.name, h.hot_rank, h.hot_rank_change, h.skyrocket_rank
                 FROM hot_rank_latest h LEFT JOIN tickers t ON h.thscode = t.thscode
                 ORDER BY COALESCE(h.hot_rank, 999) ASC LIMIT 15`,
              ),
              this.db.queryRows(
                `SELECT index_code, name, tag, last_price, price_change_ratio_pct, turnover
                 FROM ths_indices
                 WHERE price_change_ratio_pct IS NOT NULL
                 ORDER BY price_change_ratio_pct DESC LIMIT 15`,
              ),
              this.db.getMeta('latest_limit_up_statistics'),
            ]);

            return {
              ok: true,
              limitUpStatistics: limitStatsRaw ? JSON.parse(limitStatsRaw) : null,
              limitUpLeaders: limitUps.rows,
              dragonTigerOrgTop: lhbOrgs.rows,
              hotRankTop: hotStocks.rows,
              leadingIndices: topSectors.rows,
            };
          },
        },
      ],
    );

    // 5. Deliverable & Watchlist Decision Action Plugin
    this.registerPlugin(
      {
        id: '@fdc/plugin-decision-deliverable',
        name: 'AI 选股交付单与工作台联动插件',
        version: '1.1.0',
        author: 'FDC Research',
        description: '在对话流中渲染结构化选股结果卡片，支持一键推入市场观察页、导入选股工作台、保存数学模型或加入自选股。',
        category: 'research',
        builtIn: true,
      },
      [
        {
          name: 'publish_screening_result',
          description:
            '当完成股票筛选或对比研究后，调用此工具将精选股票池渲染为工作台可交互交付卡片（支持一键应用到选股工作台、市场观察页与自选股池）。',
          parametersSchema: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '本次选股方案标题，如「低估高ROE现金奶牛精选池」' },
              methodology: { type: 'string', description: '一句话概括筛选口径与核心评判逻辑' },
              skillUsed: { type: 'string', description: '本次遵循的 Skill 名称（可选）' },
              generatedFormula: {
                type: 'string',
                description: '可复用的无AI过滤公式（如 "pe_ttm > 0 and pe_ttm < 25 and roe >= 15"）',
              },
              scoreFormula: {
                type: 'string',
                description: '可选横截面综合打分公式（如 "50 * rank_pct(roe) + 50 * (1 - rank_pct(pe_ttm))"）',
              },
              picks: {
                type: 'array',
                description: '精选股票数组',
                items: {
                  type: 'object',
                  properties: {
                    thscode: { type: 'string', description: '完整同花顺代码，如 600519.SH' },
                    name: { type: 'string', description: '股票名称' },
                    tag: { type: 'string', description: '亮点短标签，如「ROE 32% · 现金流充沛」' },
                    conviction: {
                      type: 'string',
                      enum: ['high', 'medium', 'watch'],
                      description: '关注优先级：high(重点优选) / medium(均衡配置) / watch(跟踪观察)',
                    },
                    thesis: { type: 'string', description: '基于真实指标的核心入选理由（40~90字）' },
                    riskNote: { type: 'string', description: '客观潜在风险或跟踪要点（20~60字）' },
                  },
                  required: ['thscode', 'name', 'tag', 'conviction', 'thesis', 'riskNote'],
                },
              },
            },
            required: ['title', 'methodology', 'picks'],
          },
          execute: async (args, ctx) => {
            const picksRaw: any[] = Array.isArray(args.picks) ? args.picks : [];
            const enrichedPicks = [];
            for (const p of picksRaw) {
              const code = String(p.thscode ?? '').toUpperCase();
              const { rows } = await this.db.queryRows<Record<string, unknown>>(
                `SELECT last_price, price_change_ratio_pct, pe_ttm, pb_mrq, roe, net_profit_yoy FROM v_stock_factors WHERE thscode = '${code.replace(/'/g, "''")}' LIMIT 1`,
              );
              const snap = rows[0];
              enrichedPicks.push({
                thscode: code,
                name: String(p.name ?? code),
                tag: String(p.tag ?? '量化精选'),
                conviction: (['high', 'medium', 'watch'].includes(p.conviction)
                  ? p.conviction
                  : 'medium') as 'high' | 'medium' | 'watch',
                thesis: String(p.thesis ?? ''),
                riskNote: String(p.riskNote ?? ''),
                metricsSnapshot: snap
                  ? {
                      price: snap.last_price as number | null,
                      changePct: snap.price_change_ratio_pct as number | null,
                      pe: snap.pe_ttm as number | null,
                      roe: snap.roe as number | null,
                      profitYoy: snap.net_profit_yoy as number | null,
                    }
                  : undefined,
              });
            }

            const deliverable: AiScreeningDeliverable = {
              title: String(args.title ?? 'AI 辅助选股结果'),
              methodology: String(args.methodology ?? ''),
              skillUsed: args.skillUsed ? String(args.skillUsed) : undefined,
              generatedFormula: args.generatedFormula ? String(args.generatedFormula) : undefined,
              scoreFormula: args.scoreFormula ? String(args.scoreFormula) : undefined,
              picks: enrichedPicks,
              createdAt: Date.now(),
            };
            ctx.onDeliverable?.(deliverable);
            return {
              ok: true,
              deliveredCount: enrichedPicks.length,
              note: '已成功向用户工作台推送可交互选股交付卡。',
            };
          },
        },
      ],
    );

    // 6. DeepSeek Harness Creator Engine Plugin: Build/Modify/Remove Skills & Plugins via Natural Language!
    this.registerPlugin(
      {
        id: '@fdc/plugin-harness-creator',
        name: 'DSH 自然语言 Skill & Plugin 构建器 (Creator)',
        version: '1.0.0',
        author: 'FDC Creator',
        description: '模仿 DeepSeek Harness Creator 能力：允许通过自然语言查询运行时 Schema、实测校验 SQL/公式，并热安装持久化 SKILL.md 技能与自定义分析插件/看板。',
        category: 'workflow',
        builtIn: true,
      },
      [
        {
          name: 'inspect_extension_runtime',
          description:
            '构建或修改 Skill / Plugin 前必调：读取本地 DuckDB 所有表名与 v_stock_factors 精确字段字典、数学公式函数列表及当前已安装的 Plugins 与 Skills 清单（类似 DSH cordis_inspect）。',
          parametersSchema: { type: 'object', properties: {} },
          execute: async () => ({
            tables: {
              v_stock_factors: FACTOR_CATALOG.map((f) => ({
                column: f.field,
                label: f.label,
                unit: f.unit,
              })),
              extra_v_stock_factors_columns: [
                'thscode',
                'ticker',
                'name',
                'exchange',
                'industry',
                'list_date',
                'in_watchlist',
                'operating_income',
                'parent_holder_net_profit',
                'research_and_development_expenses',
                'act_cash_flow_net',
                'assets_total',
                'holder_equity_total',
              ],
              income_statements: [
                'thscode',
                'period',
                'fiscal_year',
                'fiscal_period',
                'period_end_ms',
                'operating_income',
                'operating_costs',
                'sales_fee',
                'manage_fee',
                'research_and_development_expenses',
                'operating_profit',
                'net_profit',
                'parent_holder_net_profit',
                'basic_eps',
              ],
              balance_sheets: [
                'thscode',
                'period',
                'fiscal_year',
                'fiscal_period',
                'period_end_ms',
                'assets_total',
                'total_current_assets',
                'cash',
                'accounts_receivable',
                'total_debt',
                'holder_equity_total',
              ],
              cash_flow_statements: [
                'thscode',
                'period',
                'fiscal_year',
                'fiscal_period',
                'period_end_ms',
                'act_cash_flow_net',
                'invest_cash_flow_net',
                'financing_cash_flow_net',
                'pay_fixed_assets_etc_cash',
                'pay_dividends_profits_interest_cash',
              ],
              daily_bars: ['thscode', 'date_ms', 'open_price', 'high_price', 'low_price', 'close_price', 'volume', 'turnover'],
              auction_snapshots: ['thscode', 'auction_price', 'auction_pct', 'auction_volume', 'auction_amount', 'auction_unmatched', 'auction_turnover_pct', 'auction_yesterday_ratio_pct', 'auction_volume_ratio', 'float_market_cap'],
              limit_pool_daily: ['thscode', 'pool_status', 'is_limit_up', 'is_limit_down', 'is_limit_break', 'continue_day_cnt', 'seal_money', 'open_times', 'limit_time', 'limit_reason', 'turnover_ratio_pct'],
              dragon_tiger_latest: ['thscode', 'trade_date', 'lhb_net_value', 'lhb_net_rate_pct', 'org_net_value', 'org_net_rate_pct', 'hot_money_net_value', 'limit_reason'],
              hot_rank_latest: ['thscode', 'hot_rank', 'hot_heat', 'hot_rank_change', 'skyrocket_rank'],
              ths_indices: ['index_code', 'name', 'tag', 'last_price', 'price_change_ratio_pct', 'turnover'],
            },
            formulaFunctions: [
              'abs(x)',
              'sqrt(x)',
              'ln(x)',
              'log10(x)',
              'pow(x,y)',
              'sign(x)',
              'min(a,b)',
              'max(a,b)',
              'clamp(x,lo,hi)',
              'winsorize(x,lo,hi)',
              'pct_diff(a,b)',
              'coalesce(x,fallback)',
              'nullif(a,b)',
              'isnull(x)',
              'if(cond,t,f)',
              'rank_pct(x)',
              'zscore(x)',
              'ind_rank_pct(x)',
              'ind_zscore(x)',
            ],
            installedSkills: this.skills.listSummaries().map((s) => ({
              name: s.name,
              title: s.title,
              slashCommand: s.slashCommand,
              builtIn: s.builtIn,
            })),
            installedPlugins: this.listPlugins().map((p) => ({
              id: p.id,
              name: p.name,
              builtIn: p.builtIn,
              tools: p.tools.map((t) => t.name),
              hasBoard: Boolean(p.board),
            })),
          }),
        },
        {
          name: 'create_or_update_skill',
          description:
            '通过自然语言创建或更新一个持久化投研 Skill（写入本地 skills/<name>/SKILL.md 并立即热生效）。若附带 testFilterFormula 会先在 DuckDB 上实测验证语法与命中数量！',
          parametersSchema: {
            type: 'object',
            properties: {
              name: {
                type: 'string',
                description: '英文短横线标识，例如 dividend-cash-shield',
              },
              title: {
                type: 'string',
                description: 'Skill 中文标题，例如「高股息真现金流防御选股」',
              },
              description: {
                type: 'string',
                description: '一句话摘要（平时渐进式暴露给模型目录）',
              },
              slashCommand: {
                type: 'string',
                description: '快捷触发斜杠命令，如 /dividend-shield',
              },
              tags: {
                type: 'array',
                items: { type: 'string' },
                description: '标签数组，如 ["红利", "低波动", "现金流"]',
              },
              markdownBody: {
                type: 'string',
                description: '完整的 SKILL.md 投研执行规程正文（建议包含明确的量化初筛公式、三表核查项与交付规范）',
              },
              testFilterFormula: {
                type: 'string',
                description: '可选：用于构建前在 DuckDB 上实测校验的过滤公式，防止写入错误字段名',
              },
              testScoreFormula: {
                type: 'string',
                description: '可选：用于实测校验的综合打分公式',
              },
            },
            required: ['name', 'title', 'description', 'markdownBody'],
          },
          execute: async (args, ctx) => {
            let dryRunSummary = '已通过格式校验并持久化落盘';
            if (args.testFilterFormula || args.testScoreFormula) {
              const check = await this.mathEngine.execute({
                mode: 'hybrid',
                logic: 'AND',
                conditions: [],
                filterFormula: String(args.testFilterFormula ?? ''),
                scoreFormula: String(args.testScoreFormula ?? ''),
                sortBy: args.testScoreFormula ? 'model_score' : 'turnover',
                sortOrder: 'DESC',
                limit: 5,
              });
              if (!check.ok) {
                return {
                  ok: false,
                  error: `公式实测未通过，请修正字段或语法后重试: ${check.error}`,
                };
              }
              const sampleNames = check.rows.map((r) => r.name).join('、');
              dryRunSummary = `实测公式通过：当前数仓命中 ${check.totalMatched} 只标的${sampleNames ? `（前排：${sampleNames}）` : ''}`;
            }

            const saved = this.skills.saveSkill({
              name: String(args.name),
              title: String(args.title),
              description: String(args.description),
              tags: Array.isArray(args.tags) ? args.tags.map(String) : ['AI构建'],
              slashCommand: args.slashCommand ? String(args.slashCommand) : undefined,
              markdownBody: String(args.markdownBody),
            });

            const artifact: AiCreatedExtensionArtifact = {
              kind: 'skill',
              id: saved.name,
              title: saved.title,
              description: saved.description,
              slashCommand: saved.slashCommand,
              dryRunSummary,
              filePath: saved.filePath,
              createdAt: Date.now(),
            };
            ctx.onExtensionCreated?.(artifact);
            ctx.onExtensionsMutated?.();
            this.onExtensionsChanged?.();

            return {
              ok: true,
              skill: {
                name: saved.name,
                title: saved.title,
                slashCommand: saved.slashCommand,
                filePath: saved.filePath,
              },
              dryRunSummary,
            };
          },
        },
        {
          name: 'create_or_update_plugin',
          description:
            '通过自然语言创建或更新一个热挂载 FDC 插件（写入 plugins/<slug>.plugin.json 并立即注入运行时）！支持注册自定义 DuckDB SQL 工具、数学公式工具以及可独立在居中多标签栏打开的专属数据监控看板 (board)。所有 SQL/公式在安装前均自动通过 DuckDB 实测校验。',
          parametersSchema: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: '插件唯一英文标识，例如 receivables-risk-radar（自动补全 @user/ 前缀）',
              },
              name: {
                type: 'string',
                description: '插件中文名称，例如「应收账款暴雷监控插件」',
              },
              description: {
                type: 'string',
                description: '插件能力简介',
              },
              category: {
                type: 'string',
                enum: ['data', 'quant', 'research', 'workflow'],
              },
              tools: {
                type: 'array',
                description: '该插件向 AI 与用户暴露的可执行工具列表（至少 1 个）',
                items: {
                  type: 'object',
                  properties: {
                    name: {
                      type: 'string',
                      description: '工具函数英文名（仅限字母数字下划线，如 scan_high_receivables）',
                    },
                    description: { type: 'string', description: '工具用途说明' },
                    kind: {
                      type: 'string',
                      enum: ['sql', 'formula'],
                      description: 'sql=自定义DuckDB只读跨表查询；formula=向量化数学过滤与打分公式',
                    },
                    sql: {
                      type: 'string',
                      description: '当 kind="sql" 时的只读 SELECT 语句（推荐包含 thscode, name 列）',
                    },
                    filterFormula: {
                      type: 'string',
                      description: '当 kind="formula" 时的数学过滤公式',
                    },
                    scoreFormula: {
                      type: 'string',
                      description: '当 kind="formula" 时的横截面打分公式（可选）',
                    },
                  },
                  required: ['name', 'description', 'kind'],
                },
              },
              board: {
                type: 'object',
                description: '可选：为该插件配备一个可在居中标签栏独立打开的实时金融监控看板页面！',
                properties: {
                  title: { type: 'string', description: '看板标签页标题' },
                  subtitle: { type: 'string', description: '看板口径说明' },
                  sql: {
                    type: 'string',
                    description:
                      '驱动看板表格的数据源只读 DuckDB SELECT 语句（包含 thscode, name 时支持点击任意行联动右侧 K 线与三表详情！）',
                  },
                },
                required: ['title', 'sql'],
              },
            },
            required: ['id', 'name', 'description', 'tools'],
          },
          execute: async (args, ctx) => {
            const rawSlug = String(args.id ?? '')
              .trim()
              .toLowerCase()
              .replace(/^@user\//, '')
              .replace(/[^a-z0-9_-]/g, '-');
            if (!rawSlug) {
              return { ok: false, error: '插件 id 必须包含有效英文字母或数字' };
            }
            const pluginId = `@user/${rawSlug}`;
            const rawTools: any[] = Array.isArray(args.tools) ? args.tools : [];
            if (rawTools.length === 0) {
              return { ok: false, error: '插件至少需要声明 1 个可执行工具 (tools)' };
            }

            // Dry-run validate EVERY tool & board SQL/formula against DuckDB before installing!
            const validatedTools: CustomDeclarativeToolSpec[] = [];
            const drySummaries: string[] = [];

            for (const t of rawTools) {
              const tName = String(t.name ?? '')
                .trim()
                .replace(/[^a-zA-Z0-9_]/g, '_');
              if (!tName) return { ok: false, error: '工具名不能为空' };

              if (t.kind === 'sql') {
                const sql = String(t.sql ?? '').trim();
                const testRes = await this.mathEngine.execute({
                  mode: 'sql',
                  logic: 'AND',
                  conditions: [],
                  filterFormula: '',
                  scoreFormula: '',
                  sortBy: 'turnover',
                  sortOrder: 'DESC',
                  limit: 10,
                  customSql: sql,
                });
                if (!testRes.ok) {
                  return {
                    ok: false,
                    error: `工具 "${tName}" 的 SQL 在 DuckDB 实测失败: ${testRes.error}`,
                  };
                }
                validatedTools.push({
                  name: tName,
                  description: String(t.description || tName),
                  kind: 'sql',
                  sql,
                });
                drySummaries.push(`${tName}: SQL实测返回 ${testRes.totalMatched} 行`);
              } else {
                const filterFormula = String(t.filterFormula ?? '').trim();
                const scoreFormula = String(t.scoreFormula ?? '').trim();
                const testRes = await this.mathEngine.execute({
                  mode: 'hybrid',
                  logic: 'AND',
                  conditions: [],
                  filterFormula,
                  scoreFormula,
                  sortBy: scoreFormula ? 'model_score' : 'turnover',
                  sortOrder: 'DESC',
                  limit: 10,
                });
                if (!testRes.ok) {
                  return {
                    ok: false,
                    error: `工具 "${tName}" 的数学公式实测失败: ${testRes.error}`,
                  };
                }
                validatedTools.push({
                  name: tName,
                  description: String(t.description || tName),
                  kind: 'formula',
                  filterFormula,
                  scoreFormula,
                });
                drySummaries.push(`${tName}: 公式实测命中 ${testRes.totalMatched} 只股票`);
              }
            }

            let validatedBoard: CustomPluginBoardSpec | undefined;
            if (args.board && args.board.sql) {
              const boardSql = String(args.board.sql).trim();
              const boardTest = await this.mathEngine.execute({
                mode: 'sql',
                logic: 'AND',
                conditions: [],
                filterFormula: '',
                scoreFormula: '',
                sortBy: 'turnover',
                sortOrder: 'DESC',
                limit: 20,
                customSql: boardSql,
              });
              if (!boardTest.ok) {
                return {
                  ok: false,
                  error: `插件看板 board.sql 在 DuckDB 实测失败: ${boardTest.error}`,
                };
              }
              validatedBoard = {
                title: String(args.board.title || args.name),
                subtitle: args.board.subtitle ? String(args.board.subtitle) : undefined,
                sql: boardSql,
              };
              drySummaries.push(`专属看板「${validatedBoard.title}」实测就绪 (${boardTest.totalMatched} 行)`);
            }

            const pluginPayload: CustomDeclarativePluginFile = {
              id: pluginId,
              name: String(args.name || rawSlug),
              version: '1.0.0',
              author: 'AI Creator',
              description: String(args.description || ''),
              category: (['data', 'quant', 'research', 'workflow'].includes(args.category)
                ? args.category
                : 'quant') as CustomDeclarativePluginFile['category'],
              tools: validatedTools,
              ...(validatedBoard ? { board: validatedBoard } : {}),
            };

            const filePath = path.join(this.userPluginsDir, `${rawSlug}.plugin.json`);
            fs.writeFileSync(filePath, JSON.stringify(pluginPayload, null, 2), 'utf-8');

            // Hot-reload immediately!
            this.rebuildAllPlugins();
            const dryRunSummary = drySummaries.join(' · ');

            const artifact: AiCreatedExtensionArtifact = {
              kind: 'plugin',
              id: pluginId,
              title: pluginPayload.name,
              description: pluginPayload.description,
              toolNames: validatedTools.map((t) => t.name),
              hasBoard: Boolean(validatedBoard),
              dryRunSummary,
              filePath,
              createdAt: Date.now(),
            };
            ctx.onExtensionCreated?.(artifact);
            ctx.onExtensionsMutated?.();
            this.onExtensionsChanged?.();

            return {
              ok: true,
              pluginId,
              name: pluginPayload.name,
              toolNames: validatedTools.map((t) => t.name),
              hasBoard: Boolean(validatedBoard),
              dryRunSummary,
              filePath,
            };
          },
        },
        {
          name: 'remove_custom_extension',
          description: '卸载删除用户或 AI 创建的自定义 Skill 或自定义 Plugin。',
          parametersSchema: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: ['skill', 'plugin'] },
              id: { type: 'string', description: 'Skill 名称或 Plugin ID（如 @user/xxx）' },
            },
            required: ['kind', 'id'],
          },
          execute: async (args, ctx) => {
            if (args.kind === 'skill') {
              this.skills.deleteCustomSkill(String(args.id));
            } else {
              this.deleteCustomPlugin(String(args.id));
            }
            ctx.onExtensionsMutated?.();
            this.onExtensionsChanged?.();
            return { ok: true, removed: args.id };
          },
        },
      ],
    );

    // 7. Natural-Language Multi-Step Automation Pipeline Builder Plugin
    this.registerPlugin(
      {
        id: '@fdc/plugin-automation-builder',
        name: 'DSH 多步骤自动化流水线编排插件',
        version: '1.0.0',
        author: 'FDC Automation',
        description: '允许 AI 通过自然语言查询已保存量化模型、工作区与步骤契约，实测漏斗命中率，并创建或管理多步骤定时投研自动化流水线。',
        category: 'workflow',
        builtIn: true,
      },
      [
        {
          name: 'inspect_automation_capabilities',
          description:
            '编排多步骤自动化任务前必调：获取所有已保存的无 AI 数学模型 (ID与名称)、多模型组合、已安装 Skills、可用步骤类型契约以及当前已存在的自动化任务列表。',
          parametersSchema: { type: 'object', properties: {} },
          execute: async () => ({
            supportedStepKinds: [
              {
                kind: 'ths_sync',
                description: '同步同花顺官方公开数据',
                syncKinds: [
                  'auto_kline_sync',
                  'snapshots',
                  'auction_snapshot',
                  'special_market_data',
                  'ths_indices_sectors',
                  'financials_batch',
                  'single_stock_deep_pool',
                ],
              },
              {
                kind: 'math_model',
                description: '运行已保存 mathModelId 或内联 filterFormula/scoreFormula，支持 inputScope=full_market|watchlist|previous_pool 与 topN',
              },
              {
                kind: 'multi_model_set',
                description: '多模型集合运算：setOperator=intersect|union|difference|complement|symmetric_diff|at_least_k，传入 setModelIds 数组与可选 primaryModelId',
              },
              {
                kind: 'duckdb_sql',
                description: '执行自定义只读 DuckDB SQL 提取候选池 (需返回 thscode 列)',
              },
              {
                kind: 'pool_filter',
                description: '对上一步候选池做二次公式排雷过滤、重排序并取 topN',
              },
              {
                kind: 'ai_skill_research',
                description: '将上一步精筛出的候选池喂给指定 skillCommand 与 prompt 进行 AI 深度研判并归档会话',
              },
              {
                kind: 'watchlist_update',
                description: '自动维护自选股池：watchlistOp=add|replace|remove, topN',
              },
              {
                kind: 'export_archive',
                description: '导出结果至目标工作区：exportFormats 支持 ["csv", "markdown", "workspace_session"]',
              },
            ],
            supportedFrequencies: [
              'weekdays',
              'daily',
              'weekly_days',
              'interval_minutes',
              'interval_hours',
              'manual',
            ],
            mathModels: this.mathEngine.listModels().map((m) => ({
              id: m.id,
              name: m.name,
              category: m.category,
              builtIn: Boolean(m.builtIn),
              description: m.description,
            })),
            savedCombinations: this.mathEngine.listCombinations().map((c) => ({
              id: c.id,
              name: c.name,
              operator: c.request.operator,
            })),
            installedSkills: this.skills
              .listSummaries()
              .filter((s) => s.enabled)
              .map((s) => ({
                name: s.name,
                slashCommand: s.slashCommand,
                title: s.title,
              })),
            existingAutomationTasks: (this.automationService?.listTasks() ?? []).map((t) => ({
              id: t.id,
              name: t.name,
              enabled: t.enabled,
              schedule: formatScheduleSummary(t),
              stepCount: this.automationService?.resolveSteps(t).length ?? 1,
              lastRunSummary: t.lastRunSummary,
            })),
          }),
        },
        {
          name: 'create_or_update_automation_task',
          description:
            '通过自然语言创建或更新一条支持多步骤漏斗传递的自动化流水线任务！保存前会自动在本地 DuckDB 执行 Dry-Run 漏斗实测，验证所有公式/集合运算/SQL无误并返回每步命中股数。',
          parametersSchema: {
            type: 'object',
            properties: {
              id: {
                type: 'string',
                description: '可选：更新已有自动化任务时传入其 id；新建时留空自动生成',
              },
              name: {
                type: 'string',
                description: '自动化任务名称，如「交易日15:35 白马∩VWAP交集排雷与日报导出」',
              },
              description: {
                type: 'string',
                description: '任务用途与多步骤流水线逻辑简述',
              },
              enabled: {
                type: 'boolean',
                description: '是否创建后立即开启定时调度（默认 true）',
              },
              frequency: {
                type: 'string',
                enum: ['weekdays', 'daily', 'weekly_days', 'interval_minutes', 'interval_hours', 'manual'],
                description: '调度频率：weekdays(每个交易日)/daily(每天)/weekly_days(指定星期几)/interval_minutes(按分钟轮询)/interval_hours(按小时轮询)/manual(仅手动一键运行)',
              },
              timeOfDay: {
                type: 'string',
                description: '触发时刻（Asia/Shanghai），支持单时点如 "15:35" 或一日多时点逗号分隔如 "09:26, 14:50, 15:35"',
              },
              daysOfWeek: {
                type: 'array',
                items: { type: 'number' },
                description: '当 frequency=weekly_days 时指定星期几（1=周一 ... 5=周五）',
              },
              intervalMinutes: {
                type: 'number',
                description: '当 frequency=interval_minutes 时的间隔分钟数（如 30）',
              },
              intervalHours: {
                type: 'number',
                description: '当 frequency=interval_hours 时的间隔小时数（如 2）',
              },
              onlyTradingHours: {
                type: 'boolean',
                description: '按间隔轮询时是否仅限 A 股交易时段 (周一至周五 09:15-15:10) 触发',
              },
              steps: {
                type: 'array',
                description: '按顺序执行的多步骤流水线数组（上一步产出的股票池可被下一步 inputScope="previous_pool" 继续精筛或用于自选/AI/导出）',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string', description: '该步骤的清晰中文标题' },
                    kind: {
                      type: 'string',
                      enum: [
                        'ths_sync',
                        'math_model',
                        'multi_model_set',
                        'duckdb_sql',
                        'pool_filter',
                        'ai_skill_research',
                        'watchlist_update',
                        'export_archive',
                      ],
                    },
                    when: {
                      type: 'string',
                      enum: ['always', 'if_pool_non_empty', 'if_pool_empty'],
                      description: '条件分支控制，默认 always',
                    },
                    onError: {
                      type: 'string',
                      enum: ['abort', 'continue'],
                      description: '出错策略：同步步骤建议 continue，核心筛选步骤建议 abort',
                    },
                    syncKind: {
                      type: 'string',
                      description: 'ths_sync 专用：auto_kline_sync | snapshots | auction_snapshot | special_market_data | ths_indices_sectors | financials_batch | single_stock_deep_pool',
                    },
                    syncScope: {
                      type: 'string',
                      enum: ['watchlist', 'top200', 'all'],
                    },
                    inputScope: {
                      type: 'string',
                      enum: ['full_market', 'watchlist', 'previous_pool'],
                      description: '输入股票池范围：full_market(全市场) / watchlist(自选股) / previous_pool(承接上一步命中池做漏斗精筛)',
                    },
                    mathModelId: {
                      type: 'string',
                      description: 'math_model 专用：绑定已保存数学模型 ID（可留空仅用内联公式）',
                    },
                    filterFormula: {
                      type: 'string',
                      description: 'math_model 或 pool_filter 专用：数学过滤公式 DSL',
                    },
                    scoreFormula: {
                      type: 'string',
                      description: 'math_model 或 pool_filter 专用：横截面打分公式 DSL',
                    },
                    setOperator: {
                      type: 'string',
                      enum: ['intersect', 'union', 'difference', 'complement', 'symmetric_diff', 'at_least_k'],
                      description: 'multi_model_set 专用：集合运算符',
                    },
                    primaryModelId: {
                      type: 'string',
                      description: 'multi_model_set 专用：差集 (A-B) 中的主模型 A ID',
                    },
                    setModelIds: {
                      type: 'array',
                      items: { type: 'string' },
                      description: 'multi_model_set 专用：参与集合运算的模型 ID 数组（至少 2 个，complement 可 1 个）',
                    },
                    minHitCount: {
                      type: 'number',
                      description: 'multi_model_set 在 at_least_k 模式下至少命中的模型数 K',
                    },
                    scoreStrategy: {
                      type: 'string',
                      enum: ['equal_avg', 'weighted_sum', 'primary_model', 'hit_count_first'],
                    },
                    customSql: {
                      type: 'string',
                      description: 'duckdb_sql 专用：只读 DuckDB SELECT 语句（需包含 thscode 列）',
                    },
                    sortBy: { type: 'string' },
                    sortOrder: { type: 'string', enum: ['DESC', 'ASC'] },
                    topN: {
                      type: 'number',
                      description: '当前步骤保留并向下游传递的最大股票数量（如初筛 30，终筛 10）',
                    },
                    watchlistOp: {
                      type: 'string',
                      enum: ['add', 'replace', 'remove'],
                      description: 'watchlist_update 专用：add(加入自选)/replace(替换自选)/remove(移出自选)',
                    },
                    skillCommand: {
                      type: 'string',
                      description: 'ai_skill_research 专用：调用的斜杠技能如 /forensics-audit 或 /value-moat',
                    },
                    prompt: {
                      type: 'string',
                      description: 'ai_skill_research 专用：针对候选池的分析指令',
                    },
                    targetWorkspaceId: {
                      type: 'string',
                      description: 'ai_skill_research 或 export_archive 专用：归档目标工作区 ID（留空默认首个工作区）',
                    },
                    exportFormats: {
                      type: 'array',
                      items: {
                        type: 'string',
                        enum: ['csv', 'markdown', 'workspace_session'],
                      },
                      description: 'export_archive 专用：导出格式数组，如 ["csv", "markdown"]',
                    },
                    fileNamePrefix: {
                      type: 'string',
                      description: 'export_archive 专用：导出文件名前缀，如 "daily-resonance"',
                    },
                  },
                  required: ['name', 'kind'],
                },
              },
            },
            required: ['name', 'frequency', 'steps'],
          },
          execute: async (args, ctx) => {
            if (!this.automationService) {
              return { ok: false, error: '自动化调度引擎尚未就绪' };
            }
            const rawSteps: any[] = Array.isArray(args.steps) ? args.steps : [];
            if (rawSteps.length === 0) {
              return { ok: false, error: '请至少编排 1 个流水线步骤 (steps)' };
            }

            const steps: import('../../shared/types').AutomationPipelineStep[] = rawSteps.map(
              (s, idx) => ({
                id: String(s.id || `st-${idx + 1}-${Math.random().toString(36).slice(2, 6)}`),
                name: String(s.name || `步骤 #${idx + 1}`),
                kind: s.kind,
                enabled: s.enabled !== false,
                when: s.when || 'always',
                onError: s.onError,
                syncKind: s.syncKind,
                syncScope: s.syncScope,
                inputScope: s.inputScope,
                mathModelId: s.mathModelId,
                filterFormula: s.filterFormula,
                scoreFormula: s.scoreFormula,
                setOperator: s.setOperator,
                primaryModelId: s.primaryModelId,
                setModelIds: Array.isArray(s.setModelIds) ? s.setModelIds.map(String) : undefined,
                minHitCount: s.minHitCount !== undefined ? Number(s.minHitCount) : undefined,
                scoreStrategy: s.scoreStrategy,
                customSql: s.customSql,
                sortBy: s.sortBy,
                sortOrder: s.sortOrder === 'ASC' ? 'ASC' : 'DESC',
                topN: s.topN !== undefined ? Number(s.topN) : undefined,
                watchlistOp: s.watchlistOp,
                skillCommand: s.skillCommand,
                prompt: s.prompt,
                targetWorkspaceId: s.targetWorkspaceId,
                exportFormats: Array.isArray(s.exportFormats) ? s.exportFormats : undefined,
                fileNamePrefix: s.fileNamePrefix,
              }),
            );

            const taskName = String(args.name || '多步骤自动化投研流水线');
            // Dry-run validate all deterministic steps on live DuckDB before saving!
            const dryRes = await this.automationService.executePipelineSteps(taskName, steps, {
              dryRun: true,
            });
            if (!dryRes.ok) {
              return {
                ok: false,
                error: `流水线在本地 DuckDB 试跑校验未通过，请修正对应步骤后重试: ${dryRes.error}`,
                traces: dryRes.traces,
              };
            }

            const taskId = args.id
              ? String(args.id)
              : `auto-${Math.random().toString(36).slice(2, 10)}`;
            const allTasks = this.automationService.upsertTask({
              id: taskId,
              name: taskName,
              description: args.description ? String(args.description) : undefined,
              enabled: args.enabled !== false,
              frequency: args.frequency || 'weekdays',
              timeOfDay: String(args.timeOfDay || '15:35'),
              daysOfWeek: Array.isArray(args.daysOfWeek) ? args.daysOfWeek.map(Number) : undefined,
              intervalMinutes:
                args.intervalMinutes !== undefined ? Number(args.intervalMinutes) : undefined,
              intervalHours:
                args.intervalHours !== undefined ? Number(args.intervalHours) : undefined,
              onlyTradingHours: Boolean(args.onlyTradingHours),
              actionKind: 'multi_step_pipeline',
              steps,
            });
            const saved = allTasks.find((t) => t.id === taskId) ?? allTasks[0];
            const schedText = formatScheduleSummary(saved);

            const artifact: AiCreatedExtensionArtifact = {
              kind: 'automation',
              id: saved.id,
              title: saved.name,
              description:
                saved.description ||
                steps.map((s, idx) => `${idx + 1}.${s.name}`).join(' → '),
              stepCount: steps.length,
              scheduleSummary: schedText,
              dryRunSummary: dryRes.summary,
              filePath: this.automationService.getStoreFilePath(),
              createdAt: Date.now(),
            };
            ctx.onExtensionCreated?.(artifact);

            if (dryRes.finalRows.length > 0) {
              ctx.onExecutedScreening?.({
                filterFormula: '',
                scoreFormula: '',
                totalMatched: dryRes.finalRows.length,
                rows: dryRes.finalRows.slice(0, 50),
              });
            }

            return {
              ok: true,
              task: {
                id: saved.id,
                name: saved.name,
                enabled: saved.enabled,
                schedule: schedText,
                stepCount: steps.length,
              },
              dryRunSummary: dryRes.summary,
              stepTraces: dryRes.traces,
            };
          },
        },
        {
          name: 'manage_automation_task',
          description: '对已有的自动化流水线执行立即运行 (run_now)、试跑校验 (dry_run)、启停切换 (toggle) 或删除 (delete)。',
          parametersSchema: {
            type: 'object',
            properties: {
              taskId: { type: 'string', description: '自动化任务 ID' },
              action: {
                type: 'string',
                enum: ['run_now', 'dry_run', 'enable', 'disable', 'delete'],
              },
            },
            required: ['taskId', 'action'],
          },
          execute: async (args) => {
            if (!this.automationService) {
              return { ok: false, error: '自动化调度引擎尚未就绪' };
            }
            const id = String(args.taskId ?? '');
            const act = String(args.action ?? 'dry_run');
            const found = this.automationService.listTasks().find((t) => t.id === id);
            if (!found) {
              return { ok: false, error: `未找到自动化任务: ${id}` };
            }
            if (act === 'delete') {
              this.automationService.deleteTask(id);
              return { ok: true, deleted: id };
            }
            if (act === 'enable' || act === 'disable') {
              this.automationService.toggleTask(id, act === 'enable');
              return { ok: true, taskId: id, enabled: act === 'enable' };
            }
            if (act === 'dry_run') {
              const steps = this.automationService.resolveSteps(found);
              return this.automationService.executePipelineSteps(found.name, steps, {
                dryRun: true,
              });
            }
            const after = await this.automationService.runTaskNow(id);
            const updated = after.find((t) => t.id === id);
            return {
              ok: updated?.lastRunStatus === 'success',
              summary: updated?.lastRunSummary,
              traces: updated?.lastStepTraces,
            };
          },
        },
      ],
    );
  }

  private loadExternalDeclarativePlugins(): void {
    if (!fs.existsSync(this.userPluginsDir)) return;
    for (const entry of fs.readdirSync(this.userPluginsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.plugin.json')) continue;
      try {
        const fullPath = path.join(this.userPluginsDir, entry.name);
        const raw = JSON.parse(fs.readFileSync(fullPath, 'utf-8')) as CustomDeclarativePluginFile & {
          sqlTools?: Array<{ name: string; description: string; sql: string }>;
        };
        if (!raw.id || !raw.name) continue;

        const toolSpecs: CustomDeclarativeToolSpec[] = Array.isArray(raw.tools)
          ? raw.tools
          : Array.isArray(raw.sqlTools)
            ? raw.sqlTools.map((st) => ({
                name: st.name,
                description: st.description,
                kind: 'sql',
                sql: st.sql,
              }))
            : [];

        this.registerPlugin(
          {
            id: String(raw.id),
            name: String(raw.name),
            version: String(raw.version || '1.0.0'),
            author: String(raw.author || 'AI Creator'),
            description: String(raw.description || '自定义分析插件'),
            category: raw.category || 'quant',
            builtIn: false,
            board: raw.board,
            filePath: fullPath,
          },
          toolSpecs.map((st) => ({
            name: String(st.name),
            description: String(st.description || '自定义分析工具'),
            parametersSchema: {
              type: 'object',
              properties: {
                limit: { type: 'number', description: '返回条数上限（默认 30）' },
              },
            },
            execute: async (args, ctx) => {
              const limit = Math.min(100, Math.max(1, Number(args?.limit ?? 30)));
              if (st.kind === 'formula') {
                const res = await this.mathEngine.execute({
                  mode: 'hybrid',
                  logic: 'AND',
                  conditions: [],
                  filterFormula: String(st.filterFormula || ''),
                  scoreFormula: String(st.scoreFormula || ''),
                  sortBy: st.scoreFormula ? 'model_score' : 'turnover',
                  sortOrder: 'DESC',
                  limit,
                });
                if (res.ok && res.rows.length > 0) {
                  ctx.onExecutedScreening?.({
                    filterFormula: String(st.filterFormula || ''),
                    scoreFormula: String(st.scoreFormula || ''),
                    totalMatched: res.totalMatched,
                    rows: res.rows,
                  });
                }
                return res.ok
                  ? { ok: true, totalMatched: res.totalMatched, candidates: res.rows }
                  : { ok: false, error: res.error };
              }

              const res = await this.mathEngine.execute({
                mode: 'sql',
                logic: 'AND',
                conditions: [],
                filterFormula: '',
                scoreFormula: '',
                sortBy: 'turnover',
                sortOrder: 'DESC',
                limit,
                customSql: String(st.sql || ''),
              });
              if (res.ok && res.rows.length > 0) {
                ctx.onExecutedScreening?.({
                  filterFormula: '',
                  scoreFormula: '',
                  totalMatched: res.rows.length,
                  rows: res.rows,
                });
              }
              return res.ok
                ? { ok: true, rowCount: res.totalMatched, columns: res.columns, rows: res.rawRows }
                : { ok: false, error: res.error };
            },
          })),
        );
      } catch {
        // skip malformed custom plugin json
      }
    }
  }

  deleteCustomPlugin(pluginId: string): FdcPluginManifest[] {
    const rec = this.plugins.get(pluginId);
    if (!rec) return this.listPlugins();
    if (rec.manifest.builtIn) {
      throw new Error('内置核心插件不可物理删除，你可以通过开关停用它。');
    }
    if (rec.manifest.filePath && fs.existsSync(rec.manifest.filePath)) {
      fs.unlinkSync(rec.manifest.filePath);
    }
    this.rebuildAllPlugins();
    this.onExtensionsChanged?.();
    return this.listPlugins();
  }

  async runPluginBoardQuery(pluginId: string): Promise<import('../../shared/types').MathScreenerResponse> {
    const rec = this.plugins.get(pluginId);
    if (!rec || !rec.manifest.board) {
      throw new Error(`插件 ${pluginId} 未定义可视化看板数据源`);
    }
    return this.mathEngine.execute({
      mode: 'sql',
      logic: 'AND',
      conditions: [],
      filterFormula: '',
      scoreFormula: '',
      sortBy: 'turnover',
      sortOrder: 'DESC',
      limit: 100,
      customSql: rec.manifest.board.sql,
    });
  }

  listPlugins(): FdcPluginManifest[] {
    const disabled = new Set(this.stateStore.get().disabledPlugins);
    return Array.from(this.plugins.values()).map((rec) => ({
      ...rec.manifest,
      enabled: !disabled.has(rec.manifest.id),
      tools: rec.tools.map((t) => t.manifest),
    }));
  }

  togglePlugin(pluginId: string, enabled: boolean): FdcPluginManifest[] {
    const cur = new Set(this.stateStore.get().disabledPlugins);
    if (enabled) cur.delete(pluginId);
    else cur.add(pluginId);
    this.stateStore.update({ disabledPlugins: Array.from(cur) });
    return this.listPlugins();
  }

  getEnabledOpenAiTools(): Array<{
    type: 'function';
    function: { name: string; description: string; parameters: Record<string, unknown> };
  }> {
    const disabled = new Set(this.stateStore.get().disabledPlugins);
    const out: Array<{
      type: 'function';
      function: { name: string; description: string; parameters: Record<string, unknown> };
    }> = [];

    for (const rec of this.plugins.values()) {
      if (disabled.has(rec.manifest.id)) continue;
      for (const tool of rec.tools) {
        out.push({
          type: 'function',
          function: {
            name: tool.manifest.name,
            description: tool.manifest.description,
            parameters: tool.manifest.parametersSchema,
          },
        });
      }
    }
    return out;
  }

  async invokeTool(
    toolName: string,
    args: Record<string, any>,
    ctx: ToolExecutionContext,
  ): Promise<{ pluginId: string; output: unknown }> {
    const disabled = new Set(this.stateStore.get().disabledPlugins);
    for (const rec of this.plugins.values()) {
      if (disabled.has(rec.manifest.id)) continue;
      const found = rec.tools.find((t) => t.manifest.name === toolName);
      if (found) {
        const output = await found.execute(args, ctx);
        return { pluginId: rec.manifest.id, output };
      }
    }
    throw new Error(`工具 "${toolName}" 未找到或所属插件已被禁用`);
  }
}
