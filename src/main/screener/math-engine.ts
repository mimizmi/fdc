import crypto from 'node:crypto';
import { BUILTIN_MATH_MODELS, FACTOR_CATALOG } from '../../shared/factors';
import type {
  MathScreenerRequest,
  MathScreenerResponse,
  SavedMathModel,
  StockFactorRow,
  VisualCondition,
} from '../../shared/types';
import { FdcDuckDB } from '../db/duckdb-engine';
import { JsonStateStore } from '../security/secret-store';

const ALLOWED_FIELDS = new Set<string>([
  ...FACTOR_CATALOG.map((f) => f.field),
  'price_change',
  'open_price',
  'high_price',
  'low_price',
  'prev_price',
  'pe_mrq',
  'operating_income',
  'operating_profit',
  'parent_holder_net_profit',
  'research_and_development_expenses',
  'act_cash_flow_net',
  'fcf',
  'cash',
  'accounts_receivable',
  'assets_total',
  'total_debt',
  'holder_equity_total',
  'inventory_turnover',
  'current_asset_turnover',
  'ar_turnover',
  'cash_ratio',
  'assets_growth_yoy',
  'auction_volume',
  'auction_turnover_pct',
  'max_seal_money',
  'org_net_rate_pct',
  'hot_heat',
  'abnormal_monitor_type',
]);

const FIELD_ALIASES: Record<string, string> = {
  close_price: 'close',
  price: 'close',
  open: 'open_price',
  high: 'high_price',
  low: 'low_price',
  prev_close: 'prev_price',
  pre_close: 'prev_price',
  vol: 'volume',
  amount: 'turnover',
  vwap5: 'vwap_5d',
  vwap20: 'vwap_20d',
  vwap60: 'vwap_60d',
  vwap_bias: 'vwap_bias_pct',
  vwap20_bias: 'vwap20_bias_pct',
  amplitude: 'amplitude_pct',
  turnover_rate: 'turnover_rate_pct',
  turnover_ratio: 'turnover_rate_pct',
  float_mv: 'float_market_cap',
  mkt_cap: 'implied_market_cap',
  market_cap: 'implied_market_cap',
  rsi: 'rsi_14',
  mfi: 'mfi_14',
  cmf: 'cmf_20d',
  atr: 'atr_14',
  sharpe: 'sharpe_60d',
  max_dd: 'max_drawdown_60d_pct',
  change_pct: 'price_change_ratio_pct',
  pct_chg: 'price_change_ratio_pct',
  ret_1d: 'price_change_ratio_pct',
  pe: 'pe_ttm',
  pb: 'pb_mrq',
  ps: 'ps_ttm',
  pcf: 'pcf_ttm',
  ep: 'ep_yield_pct',
  bp: 'bp_yield_pct',
  peg: 'peg_ratio',
  fcf_yield: 'fcf_yield_pct',
  debt_ratio: 'debt_to_assets',
  cash_content: 'net_profit_cash_content',
  rev_yoy: 'revenue_yoy',
  profit_yoy: 'net_profit_yoy',
  rd_ratio: 'rd_ratio_pct',
  board_cnt: 'limit_up_days',
  lhb_net: 'lhb_net_value',
  org_net: 'org_net_value',
};

type Token =
  | { type: 'num'; value: string }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'lparen' }
  | { type: 'rparen' }
  | { type: 'comma' }
  | { type: 'eof' };

function tokenizeFormula(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      i++;
      continue;
    }
    // Numbers (including scientific notation like 1e8)
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(input[i + 1] ?? ''))) {
      let start = i;
      while (i < n && /[0-9.]/.test(input[i])) i++;
      if (i < n && (input[i] === 'e' || input[i] === 'E')) {
        i++;
        if (i < n && (input[i] === '+' || input[i] === '-')) i++;
        while (i < n && /[0-9]/.test(input[i])) i++;
      }
      const numStr = input.slice(start, i);
      if (!Number.isFinite(Number(numStr))) {
        throw new Error(`公式中包含非法数字: ${numStr}`);
      }
      tokens.push({ type: 'num', value: String(Number(numStr)) });
      continue;
    }
    // Multi-char operators
    const two = input.slice(i, i + 2);
    if (['>=', '<=', '==', '!=', '<>', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if (['+', '-', '*', '/', '>', '<', '=', '!'].includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    // Identifiers & keywords
    if (/[a-zA-Z_]/.test(ch)) {
      let start = i;
      while (i < n && /[a-zA-Z0-9_]/.test(input[i])) i++;
      const word = input.slice(start, i);
      const lower = word.toLowerCase();
      if (lower === 'and') {
        tokens.push({ type: 'op', value: '&&' });
      } else if (lower === 'or') {
        tokens.push({ type: 'op', value: '||' });
      } else if (lower === 'not') {
        tokens.push({ type: 'op', value: '!' });
      } else {
        tokens.push({ type: 'ident', value: lower });
      }
      continue;
    }
    throw new Error(`公式中存在不支持的字符 "${ch}" (位置 ${i + 1})`);
  }

  tokens.push({ type: 'eof' });
  return tokens;
}

/**
 * Compiles a safe mathematical/logical formula expression into parameterized DuckDB SQL.
 * Zero eval, zero arbitrary identifier injection.
 */
export function compileFormulaToDuckSql(formula: string, allowWindowFunctions = true): string {
  const trimmed = formula.trim();
  if (!trimmed) return '';
  const tokens = tokenizeFormula(trimmed);
  let pos = 0;

  const peek = (): Token => tokens[pos];
  const consume = (): Token => tokens[pos++];

  function parseOr(): string {
    let left = parseAnd();
    while (peek().type === 'op' && (peek() as { value: string }).value === '||') {
      consume();
      const right = parseAnd();
      left = `(${left} OR ${right})`;
    }
    return left;
  }

  function parseAnd(): string {
    let left = parseNot();
    while (peek().type === 'op' && (peek() as { value: string }).value === '&&') {
      consume();
      const right = parseNot();
      left = `(${left} AND ${right})`;
    }
    return left;
  }

  function parseNot(): string {
    const t = peek();
    if (t.type === 'op' && t.value === '!') {
      consume();
      return `(NOT ${parseNot()})`;
    }
    return parseComparison();
  }

  function parseComparison(): string {
    let left = parseAddSub();
    const t = peek();
    if (t.type === 'op' && ['>', '>=', '<', '<=', '==', '=', '!=', '<>'].includes(t.value)) {
      consume();
      const right = parseAddSub();
      const sqlOp = t.value === '==' ? '=' : t.value === '!=' ? '<>' : t.value;
      left = `(${left} ${sqlOp} ${right})`;
    }
    return left;
  }

  function parseAddSub(): string {
    let left = parseMulDiv();
    while (peek().type === 'op' && ['+', '-'].includes((peek() as { value: string }).value)) {
      const op = (consume() as { value: string }).value;
      const right = parseMulDiv();
      left = `(${left} ${op} ${right})`;
    }
    return left;
  }

  function parseMulDiv(): string {
    let left = parseUnary();
    while (peek().type === 'op' && ['*', '/'].includes((peek() as { value: string }).value)) {
      const op = (consume() as { value: string }).value;
      const right = parseUnary();
      if (op === '/') {
        left = `(${left} / NULLIF(${right}, 0))`;
      } else {
        left = `(${left} * ${right})`;
      }
    }
    return left;
  }

  function parseUnary(): string {
    const t = peek();
    if (t.type === 'op' && (t.value === '-' || t.value === '+')) {
      consume();
      return t.value === '-' ? `(-${parseUnary()})` : parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary(): string {
    const t = peek();
    if (t.type === 'num') {
      consume();
      return t.value;
    }
    if (t.type === 'lparen') {
      consume();
      const inner = parseOr();
      if (peek().type !== 'rparen') {
        throw new Error('公式括号未闭合，缺少 ")"');
      }
      consume();
      return `(${inner})`;
    }
    if (t.type === 'ident') {
      consume();
      const name = t.value;
      if (name === 'null') return 'NULL';
      if (name === 'true') return 'TRUE';
      if (name === 'false') return 'FALSE';

      // Function call
      if (peek().type === 'lparen') {
        consume();
        const args: string[] = [];
        if (peek().type !== 'rparen') {
          args.push(parseOr());
          while (peek().type === 'comma') {
            consume();
            args.push(parseOr());
          }
        }
        if (peek().type !== 'rparen') {
          throw new Error(`函数 ${name}(...) 缺少闭合括号 ")"`);
        }
        consume();
        return compileFunctionCall(name, args, allowWindowFunctions);
      }

      // Column identifier
      const resolved = FIELD_ALIASES[name] ?? name;
      if (!ALLOWED_FIELDS.has(resolved)) {
        throw new Error(`未知的指标字段名 "${name}"，请检查拼写或参考右侧指标字典`);
      }
      return resolved;
    }

    throw new Error('公式语法不完整，请检查运算符或表达式');
  }

  const compiled = parseOr();
  if (peek().type !== 'eof') {
    throw new Error('公式尾部存在多余无法解析的内容');
  }
  return compiled;
}

function compileFunctionCall(name: string, args: string[], allowWindow: boolean): string {
  const expectArgs = (count: number) => {
    if (args.length !== count) {
      throw new Error(`函数 ${name}() 需要 ${count} 个参数，实际传入 ${args.length} 个`);
    }
  };

  switch (name) {
    case 'abs':
      expectArgs(1);
      return `ABS(${args[0]})`;
    case 'sqrt':
      expectArgs(1);
      return `SQRT(GREATEST(${args[0]}, 0))`;
    case 'ln':
    case 'log':
      expectArgs(1);
      return `LN( NULLIF(GREATEST(${args[0]}, 0), 0) )`;
    case 'log10':
      expectArgs(1);
      return `LOG10( NULLIF(GREATEST(${args[0]}, 0), 0) )`;
    case 'exp':
      expectArgs(1);
      return `EXP(${args[0]})`;
    case 'round':
      if (args.length === 1) return `ROUND(${args[0]}, 2)`;
      expectArgs(2);
      return `ROUND(${args[0]}, CAST(${args[1]} AS INTEGER))`;
    case 'min':
      expectArgs(2);
      return `LEAST(${args[0]}, ${args[1]})`;
    case 'max':
      expectArgs(2);
      return `GREATEST(${args[0]}, ${args[1]})`;
    case 'clamp':
    case 'winsorize':
      expectArgs(3);
      return `LEAST(GREATEST(${args[0]}, ${args[1]}), ${args[2]})`;
    case 'pow':
      expectArgs(2);
      return `POWER(${args[0]}, ${args[1]})`;
    case 'sign':
      expectArgs(1);
      return `SIGN(${args[0]})`;
    case 'nullif':
      expectArgs(2);
      return `NULLIF(${args[0]}, ${args[1]})`;
    case 'isnull':
    case 'isnan':
      expectArgs(1);
      return `(${args[0]} IS NULL)`;
    case 'pct_diff':
      expectArgs(2);
      return `(((${args[0]} - ${args[1]}) / NULLIF(${args[1]}, 0)) * 100.0)`;
    case 'coalesce':
      expectArgs(2);
      return `COALESCE(${args[0]}, ${args[1]})`;
    case 'if':
      expectArgs(3);
      return `(CASE WHEN ${args[0]} THEN ${args[1]} ELSE ${args[2]} END)`;
    case 'rank_pct':
      if (!allowWindow) {
        throw new Error('rank_pct() 属于横截面分位函数，请放在「综合打分公式 (Score DSL)」中使用');
      }
      expectArgs(1);
      return `(CASE WHEN ${args[0]} IS NULL THEN 0.0 ELSE CUME_DIST() OVER (ORDER BY ${args[0]} ASC NULLS FIRST) END)`;
    case 'zscore':
      if (!allowWindow) {
        throw new Error('zscore() 属于横截面标准化函数，请放在「综合打分公式 (Score DSL)」中使用');
      }
      expectArgs(1);
      return `COALESCE((${args[0]} - AVG(${args[0]}) OVER ()) / NULLIF(STDDEV_SAMP(${args[0]}) OVER (), 0), 0.0)`;
    case 'ind_rank_pct':
      if (!allowWindow) {
        throw new Error('ind_rank_pct() 属于行业内横截面分位函数，请放在「综合打分公式 (Score DSL)」中使用');
      }
      expectArgs(1);
      return `(CASE WHEN ${args[0]} IS NULL THEN 0.0 ELSE CUME_DIST() OVER (PARTITION BY COALESCE(industry, 'UNCLASSIFIED') ORDER BY ${args[0]} ASC NULLS FIRST) END)`;
    case 'ind_zscore':
      if (!allowWindow) {
        throw new Error('ind_zscore() 属于行业内横截面标准化函数，请放在「综合打分公式 (Score DSL)」中使用');
      }
      expectArgs(1);
      return `COALESCE((${args[0]} - AVG(${args[0]}) OVER (PARTITION BY COALESCE(industry, 'UNCLASSIFIED'))) / NULLIF(STDDEV_SAMP(${args[0]}) OVER (PARTITION BY COALESCE(industry, 'UNCLASSIFIED')), 0), 0.0)`;
    default:
      throw new Error(`不支持的数学函数 "${name}()"`);
  }
}

function compileVisualCondition(cond: VisualCondition): string | null {
  if (!cond.enabled) return null;
  const field = FIELD_ALIASES[cond.field] ?? cond.field;
  if (!ALLOWED_FIELDS.has(field)) {
    throw new Error(`未知筛选字段: ${cond.field}`);
  }

  if (cond.operator === 'is_not_null') {
    return `${field} IS NOT NULL`;
  }

  if (cond.operator === 'between') {
    const lo = Number(cond.value);
    const hi = Number(cond.value2 ?? cond.value);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      throw new Error(`字段 ${field} 的区间数值无效`);
    }
    const minV = Math.min(lo, hi);
    const maxV = Math.max(lo, hi);
    return `(${field} >= ${minV} AND ${field} <= ${maxV})`;
  }

  let rhs: string;
  if (cond.valueType === 'field' && cond.compareField) {
    const cmpField = FIELD_ALIASES[cond.compareField] ?? cond.compareField;
    if (!ALLOWED_FIELDS.has(cmpField)) {
      throw new Error(`未知对比字段: ${cond.compareField}`);
    }
    rhs = cmpField;
  } else {
    const num = Number(cond.value);
    if (!Number.isFinite(num)) throw new Error(`字段 ${field} 的比较数值无效`);
    rhs = String(num);
  }

  const opMap: Record<string, string> = {
    '>': '>',
    '>=': '>=',
    '<': '<',
    '<=': '<=',
    '==': '=',
    '!=': '<>',
  };
  const sqlOp = opMap[cond.operator];
  if (!sqlOp) throw new Error(`不支持的比较符: ${cond.operator}`);
  return `(${field} ${sqlOp} ${rhs})`;
}

function validateReadOnlySql(rawSql: string): string {
  const cleaned = rawSql.trim().replace(/;+\s*$/, '');
  if (!cleaned) throw new Error('SQL 查询语句不能为空');
  if (!/^(select|with)\b/i.test(cleaned)) {
    throw new Error('SQL 专家模式仅允许执行只读查询语句 (SELECT / WITH)');
  }
  const forbidden = /\b(insert|update|delete|drop|alter|create|attach|detach|copy|export|pragma|install|load|call)\b/i;
  if (forbidden.test(cleaned)) {
    throw new Error('检测到写操作或系统指令关键字，SQL 模式仅允许安全只读分析查询');
  }
  if (cleaned.includes(';')) {
    throw new Error('单次仅支持执行一条 SELECT 分析语句');
  }
  return cleaned;
}

export class MathScreenerEngine {
  private db: FdcDuckDB;
  private modelStore: JsonStateStore<{ models: SavedMathModel[] }>;

  constructor(db: FdcDuckDB, dataDir: string) {
    this.db = db;
    this.modelStore = new JsonStateStore<{ models: SavedMathModel[] }>(
      dataDir,
      'saved-math-models.json',
      { models: [] },
    );
  }

  listModels(): SavedMathModel[] {
    const custom = this.modelStore.get().models;
    return [...BUILTIN_MATH_MODELS, ...custom];
  }

  saveModel(input: {
    id?: string;
    name: string;
    description?: string;
    category?: SavedMathModel['category'];
    request: MathScreenerRequest;
  }): SavedMathModel {
    const existing = this.modelStore.get().models;
    const isBuiltIn = BUILTIN_MATH_MODELS.some((m) => m.id === input.id);
    const id = input.id && !isBuiltIn ? input.id : `custom-${crypto.randomUUID().slice(0, 8)}`;

    const model: SavedMathModel = {
      id,
      name: input.name.trim() || '未命名量化模型',
      description: input.description?.trim() || '',
      category: input.category ?? 'custom',
      builtIn: false,
      request: input.request,
      updatedAt: Date.now(),
    };

    const next = existing.some((m) => m.id === id)
      ? existing.map((m) => (m.id === id ? model : m))
      : [model, ...existing];
    this.modelStore.update({ models: next });
    return model;
  }

  deleteModel(id: string): void {
    const existing = this.modelStore.get().models;
    this.modelStore.update({
      models: existing.filter((m) => m.id !== id),
    });
  }

  async execute(req: MathScreenerRequest): Promise<MathScreenerResponse> {
    const started = performance.now();
    try {
      if (req.mode === 'sql') {
        const safeSql = validateReadOnlySql(req.customSql ?? '');
        const wrappedSql = `SELECT * FROM (${safeSql}) AS user_q LIMIT ${Math.max(1, Math.min(500, req.limit || 200))}`;
        const { columns, rows } = await this.db.queryRows<Record<string, unknown>>(wrappedSql);
        const normalizedRows: StockFactorRow[] = rows
          .filter((r) => typeof r.thscode === 'string')
          .map((r) => FdcDuckDB.normalizeFactorRow(r));

        return {
          ok: true,
          elapsedMs: Number((performance.now() - started).toFixed(1)),
          compiledSql: wrappedSql,
          totalMatched: rows.length,
          rows: normalizedRows,
          columns,
          rawRows: rows,
          summary: computeSummary(normalizedRows),
        };
      }

      // Hybrid Visual + Formula DSL mode
      const baseFilters: string[] = [];
      if (req.onlyWatchlist) {
        baseFilters.push(`in_watchlist = TRUE`);
      }
      if (req.exchangeFilter && ['SH', 'SZ', 'BJ'].includes(req.exchangeFilter.toUpperCase())) {
        baseFilters.push(`exchange = '${req.exchangeFilter.toUpperCase()}'`);
      }
      if (req.searchQuery && req.searchQuery.trim()) {
        const q = req.searchQuery.trim().replace(/'/g, "''");
        baseFilters.push(
          `(thscode ILIKE '%${q}%' OR name ILIKE '%${q}%' OR COALESCE(industry, '') ILIKE '%${q}%')`,
        );
      }
      if (req.thscodes && req.thscodes.length > 0) {
        const safeCodes = req.thscodes
          .map((c) => c.trim().toUpperCase())
          .filter((c) => /^[0-9A-Z.]+$/.test(c))
          .map((c) => `'${c}'`);
        if (safeCodes.length > 0) {
          baseFilters.push(`thscode IN (${safeCodes.join(', ')})`);
        }
      }

      const condClauses = (req.conditions ?? [])
        .map(compileVisualCondition)
        .filter((c): c is string => Boolean(c));

      if (condClauses.length > 0) {
        const joiner = req.logic === 'OR' ? ' OR ' : ' AND ';
        baseFilters.push(`(${condClauses.join(joiner)})`);
      }

      if (req.filterFormula && req.filterFormula.trim()) {
        const compiledFilter = compileFormulaToDuckSql(req.filterFormula, false);
        baseFilters.push(`(${compiledFilter})`);
      }

      const whereSql = baseFilters.length > 0 ? `WHERE ${baseFilters.join(' AND ')}` : '';
      const scoreExpr =
        req.scoreFormula && req.scoreFormula.trim()
          ? `ROUND(CAST((${compileFormulaToDuckSql(req.scoreFormula, true)}) AS DOUBLE), 2)`
          : `NULL::DOUBLE`;

      const allowedSortFields = new Set<string>([...ALLOWED_FIELDS, 'model_score', 'thscode', 'name']);
      const resolvedSort = FIELD_ALIASES[req.sortBy] ?? req.sortBy;
      const sortCol =
        resolvedSort === 'model_score' && (!req.scoreFormula || !req.scoreFormula.trim())
          ? 'turnover'
          : allowedSortFields.has(resolvedSort)
            ? resolvedSort
            : 'turnover';
      const sortDir = req.sortOrder === 'ASC' ? 'ASC' : 'DESC';
      const limit = Math.max(1, Math.min(1000, req.limit || 200));

      const fullSql = `
WITH universe_scored AS (
  SELECT
    *,
    ${scoreExpr} AS model_score
  FROM v_stock_factors
),
matched AS (
  SELECT *
  FROM universe_scored
  ${whereSql}
)
SELECT *
FROM matched
ORDER BY ${sortCol} ${sortDir} NULLS LAST, thscode ASC
LIMIT ${limit};`.trim();

      const countSql = `SELECT CAST(COUNT(*) AS DOUBLE) AS cnt FROM v_stock_factors ${whereSql}`;

      const [{ rows }, countRes] = await Promise.all([
        this.db.queryRows<Record<string, unknown>>(fullSql),
        this.db.queryRows<{ cnt: number }>(countSql),
      ]);

      const normalized = rows.map((r) => FdcDuckDB.normalizeFactorRow(r));
      return {
        ok: true,
        elapsedMs: Number((performance.now() - started).toFixed(1)),
        compiledSql: fullSql,
        totalMatched: Number(countRes.rows[0]?.cnt ?? normalized.length),
        rows: normalized,
        summary: computeSummary(normalized),
      };
    } catch (err) {
      return {
        ok: false,
        elapsedMs: Number((performance.now() - started).toFixed(1)),
        compiledSql: '',
        totalMatched: 0,
        rows: [],
        summary: { avgChangePct: null, medianPe: null, medianRoe: null, avgRet20d: null },
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

function medianOf(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Number(val.toFixed(2));
}

function avgOf(nums: number[]): number | null {
  if (nums.length === 0) return null;
  const sum = nums.reduce((acc, v) => acc + v, 0);
  return Number((sum / nums.length).toFixed(2));
}

function computeSummary(rows: StockFactorRow[]): MathScreenerResponse['summary'] {
  const changes = rows
    .map((r) => r.price_change_ratio_pct)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const pes = rows
    .map((r) => r.pe_ttm)
    .filter((v): v is number => v !== null && v > 0 && Number.isFinite(v));
  const roes = rows
    .map((r) => r.roe)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const ret20s = rows
    .map((r) => r.ret_20d)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  return {
    avgChangePct: avgOf(changes),
    medianPe: medianOf(pes),
    medianRoe: medianOf(roes),
    avgRet20d: avgOf(ret20s),
  };
}
