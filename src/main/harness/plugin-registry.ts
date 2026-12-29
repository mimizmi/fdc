import fs from 'node:fs';
import path from 'node:path';
import type {
  AiScreeningDeliverable,
  FdcPluginManifest,
  PluginToolManifest,
} from '../../shared/types';
import { FdcDuckDB } from '../db/duckdb-engine';
import { MathScreenerEngine } from '../screener/math-engine';
import { JsonStateStore } from '../security/secret-store';
import { ThsAccountPool } from '../ths/account-pool';
import { ThsSyncService } from '../ths/sync-service';
import { SkillRegistry } from './skill-registry';

export interface ToolExecutionContext {
  onDeliverable?: (deliverable: AiScreeningDeliverable) => void;
  onSkillActivated?: (skillName: string) => void;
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

/**
 * Mirrors DeepSeek Harness "Everything is a Plugin" microkernel:
 * Every capability (DuckDB Analytics, Deterministic Math Screener, Financial Inspector,
 * HiThink Live Account-Pool Fetcher, Progressive Skill Loader, Deliverable Publisher)
 * is mounted as an independent toggleable plugin exposing typed LLM tools.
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

  constructor(deps: {
    dataDir: string;
    db: FdcDuckDB;
    mathEngine: MathScreenerEngine;
    pool: ThsAccountPool;
    syncService: ThsSyncService;
    skills: SkillRegistry;
  }) {
    this.db = deps.db;
    this.mathEngine = deps.mathEngine;
    this.pool = deps.pool;
    this.syncService = deps.syncService;
    this.skills = deps.skills;
    this.userPluginsDir = path.join(deps.dataDir, 'plugins');
    fs.mkdirSync(this.userPluginsDir, { recursive: true });
    this.stateStore = new JsonStateStore<{ disabledPlugins: string[] }>(
      deps.dataDir,
      'plugins-state.json',
      { disabledPlugins: [] },
    );

    this.registerBuiltInPlugins();
    this.loadExternalDeclarativePlugins();
  }

  getUserPluginsDir(): string {
    return this.userPluginsDir;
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
    // 1. Progressive Skill Loader Plugin (mirrors @deepseek-ai/dsh-tool-skill)
    this.registerPlugin(
      {
        id: '@fdc/plugin-tool-skill',
        name: 'DSH 渐进式技能加载器',
        version: '1.0.0',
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
                description: 'Skill 名称或斜杠命令，例如 value-moat-screener',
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
        version: '1.0.0',
        author: 'FDC Quant',
        description: '让 AI 调用底层确定性数学公式与横截面分位打分引擎初筛全市场股票，杜绝大模型心算财务数字产生幻觉。',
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
                  '数学过滤表达式，例如 "pe_ttm > 0 and pe_ttm <= 28 and roe >= 14 and gross_margin >= 25"。支持字段: last_price, price_change_ratio_pct, turnover, ma5, ma20, ma60, ma20_bias_pct, ret_5d, ret_20d, ret_60d, volatility_20d, vol_ratio_5d, high_52w_pct, pe_ttm, pb_mrq, ps_ttm, pcf_ttm, roe, deduct_roe, roa, gross_margin, net_margin, revenue_yoy, net_profit_yoy, debt_to_assets, current_ratio, net_profit_cash_content, ocf_to_revenue, rd_ratio_pct',
              },
              scoreFormula: {
                type: 'string',
                description:
                  '可选横截面综合打分公式，支持 rank_pct(x) 和 zscore(x)，例如 "40 * rank_pct(roe) + 30 * (1 - rank_pct(pe_ttm)) + 30 * rank_pct(ret_20d)"',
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
          execute: async (args) => {
            const res = await this.mathEngine.execute({
              mode: 'hybrid',
              logic: 'AND',
              conditions: [],
              filterFormula: String(args.filterFormula ?? ''),
              scoreFormula: String(args.scoreFormula ?? ''),
              sortBy: String(args.sortBy || (args.scoreFormula ? 'model_score' : 'turnover')),
              sortOrder: args.sortOrder === 'ASC' ? 'ASC' : 'DESC',
              onlyWatchlist: Boolean(args.onlyWatchlist),
              limit: Math.min(40, Math.max(1, Number(args.limit ?? 15))),
            });
            if (!res.ok) {
              return { ok: false, error: res.error };
            }
            return {
              ok: true,
              totalMatched: res.totalMatched,
              summary: res.summary,
              candidates: res.rows.map((r) => ({
                thscode: r.thscode,
                name: r.name,
                industry: r.industry,
                model_score: r.model_score,
                last_price: r.last_price,
                change_pct: r.price_change_ratio_pct,
                ret_20d: r.ret_20d,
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
        version: '1.0.0',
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
          description: '查询指定股票（支持传入最多 5 个 thscode 批量对比）的完整行情技术面、估值、24项五维财务指标与多期利润表/资产负债表/现金流量表。',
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
                description: '只读 DuckDB SELECT 查询语句（建议包含 LIMIT 30）',
              },
            },
            required: ['sql'],
          },
          execute: async (args) => {
            const res = await this.mathEngine.execute({
              mode: 'sql',
              logic: 'AND',
              conditions: [],
              filterFormula: '',
              scoreFormula: '',
              sortBy: 'turnover',
              sortOrder: 'DESC',
              limit: 40,
              customSql: String(args.sql ?? ''),
            });
            return res.ok
              ? { ok: true, rowCount: res.totalMatched, columns: res.columns, rows: res.rawRows }
              : { ok: false, error: res.error };
          },
        },
      ],
    );

    // 4. HiThink Official API Live Connector via Concurrent Account Pool
    this.registerPlugin(
      {
        id: '@fdc/plugin-hithink-live',
        name: '同花顺扶摇实时取数连接器',
        version: '1.0.0',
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
          description: '当某只目标股票本地缺少最新财报或K线、且同花顺账号池已配置可用账号时，即时从同花顺官方API拉取该股最新全套数据入库。',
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
              klineBarsLoaded: bundle.klines.length,
            };
          },
        },
      ],
    );

    // 5. Deliverable & Watchlist Decision Action Plugin
    this.registerPlugin(
      {
        id: '@fdc/plugin-decision-deliverable',
        name: 'AI 选股交付单与自选联动插件',
        version: '1.0.0',
        author: 'FDC Research',
        description: '在对话流中渲染结构化选股结果卡片，支持一键同步至主研究表、批量加入自选股或固化为无AI数学模型。',
        category: 'research',
        builtIn: true,
      },
      [
        {
          name: 'publish_screening_result',
          description:
            '当完成股票筛选或对比研究后，调用此工具将精选股票池渲染为工作台可交互交付卡片（用户点击任意股票即可联动展开K线与三表详情）。',
          parametersSchema: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '本次选股方案标题，如「低估高ROE现金奶牛精选池」' },
              methodology: { type: 'string', description: '一句话概括筛选口径与核心评判逻辑' },
              skillUsed: { type: 'string', description: '本次遵循的 Skill 名称（可选）' },
              generatedFormula: {
                type: 'string',
                description: '可选：可复用的无AI过滤公式（如 "pe_ttm > 0 and pe_ttm < 25 and roe >= 15"）',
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
            // Enrich metricsSnapshot from local DuckDB so the card always displays exact verified numbers!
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
              picks: enrichedPicks,
              createdAt: Date.now(),
            };
            ctx.onDeliverable?.(deliverable);
            return {
              ok: true,
              deliveredCount: enrichedPicks.length,
              note: '已成功向用户界面推送可交互选股交付卡。',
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
        const raw = JSON.parse(fs.readFileSync(path.join(this.userPluginsDir, entry.name), 'utf-8'));
        if (!raw.id || !raw.name || !Array.isArray(raw.sqlTools)) continue;
        this.registerPlugin(
          {
            id: String(raw.id),
            name: String(raw.name),
            version: String(raw.version || '0.1.0'),
            author: String(raw.author || 'Custom User'),
            description: String(raw.description || '用户自定义声明式分析插件'),
            category: 'quant',
            builtIn: false,
          },
          raw.sqlTools.map((st: any) => ({
            name: String(st.name),
            description: String(st.description || '自定义 SQL 分析工具'),
            parametersSchema: { type: 'object', properties: {} },
            execute: async () => {
              const res = await this.mathEngine.execute({
                mode: 'sql',
                logic: 'AND',
                conditions: [],
                filterFormula: '',
                scoreFormula: '',
                sortBy: 'turnover',
                sortOrder: 'DESC',
                limit: 50,
                customSql: String(st.sql),
              });
              return res.ok ? { rows: res.rawRows } : { error: res.error };
            },
          })),
        );
      } catch {
        // skip malformed custom plugin json
      }
    }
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
