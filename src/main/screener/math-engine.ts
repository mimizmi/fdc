import crypto from 'node:crypto';
import { BUILTIN_MATH_MODELS, FACTOR_CATALOG } from '../../shared/factors';
import type {
  MathScreenerRequest,
  MathScreenerResponse,
  ModelSetAttribution,
  MultiModelBreakdownItem,
  MultiModelSetRequest,
  MultiModelSetResponse,
  SavedMathModel,
  SavedModelCombination,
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

function quoteThscodes(codes: string[] | undefined): string[] {
  return (codes ?? [])
    .map((c) => c.trim().toUpperCase())
    .filter((c) => /^[0-9A-Z.]+$/.test(c))
    .map((c) => `'${c}'`);
}

const BUILTIN_COMBINATIONS: SavedModelCombination[] = [
  {
    id: 'combo-moat-vwap-resonance',
    name: '护城河白马 ∩ VWAP机构资金共振',
    description: '同时满足高ROE低估值基本面护城河与收盘站稳20日VWAP机构成本线的攻守兼备标的。',
    updatedAt: 1735430400000,
    request: {
      operator: 'intersect',
      primaryModelId: 'builtin-value-moat',
      models: [
        { modelId: 'builtin-value-moat', weight: 1 },
        { modelId: 'builtin-vwap-volume-flow', weight: 1 },
      ],
      scoreStrategy: 'equal_avg',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'combo-growth-union-tech',
    name: 'GARP成长 ∪ 硬科技高研发龙头 (并集优选)',
    description: '合并GARP合理估值成长池与高研发硬科技龙头池，按命中模型数与综合分排序。',
    updatedAt: 1735430400000,
    request: {
      operator: 'union',
      primaryModelId: 'builtin-garp-growth',
      models: [
        { modelId: 'builtin-garp-growth', weight: 1 },
        { modelId: 'builtin-tech-rd-leader', weight: 1 },
      ],
      scoreStrategy: 'hit_count_first',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'combo-momentum-diff-value',
    name: '均线多头趋势 − 传统低估白马 (纯弹性差集)',
    description: '从技术面均线多头突破池中剔除传统白马股，聚焦纯趋势弹性标的 (A - B 差集示范)。',
    updatedAt: 1735430400000,
    request: {
      operator: 'difference',
      primaryModelId: 'builtin-trend-breakout',
      models: [
        { modelId: 'builtin-trend-breakout', weight: 1 },
        { modelId: 'builtin-value-moat', weight: 1 },
      ],
      scoreStrategy: 'primary_model',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
];

export class MathScreenerEngine {
  private db: FdcDuckDB;
  private modelStore: JsonStateStore<{
    models: SavedMathModel[];
    combinations?: SavedModelCombination[];
  }>;

  constructor(db: FdcDuckDB, dataDir: string) {
    this.db = db;
    this.modelStore = new JsonStateStore<{
      models: SavedMathModel[];
      combinations?: SavedModelCombination[];
    }>(dataDir, 'saved-math-models.json', { models: [], combinations: [] });
  }

  listModels(): SavedMathModel[] {
    const custom = this.modelStore.get().models ?? [];
    const pinnedCustom = custom.filter((m) => m.pinned);
    const regularCustom = custom.filter((m) => !m.pinned);
    return [...pinnedCustom, ...regularCustom, ...BUILTIN_MATH_MODELS];
  }

  getModelById(id: string): SavedMathModel | undefined {
    return this.listModels().find((m) => m.id === id);
  }

  saveModel(input: {
    id?: string;
    name: string;
    description?: string;
    category?: SavedMathModel['category'];
    pinned?: boolean;
    sourceBuiltInId?: string;
    request: MathScreenerRequest;
  }): SavedMathModel {
    const state = this.modelStore.get();
    const existing = state.models ?? [];
    const builtInMatch = BUILTIN_MATH_MODELS.find((m) => m.id === input.id);
    const prevCustom = existing.find((m) => m.id === input.id);
    const id =
      input.id && !builtInMatch ? input.id : `custom-${crypto.randomUUID().slice(0, 8)}`;

    const model: SavedMathModel = {
      id,
      name: input.name.trim() || '未命名量化模型',
      description: input.description?.trim() ?? prevCustom?.description ?? '',
      category: input.category ?? prevCustom?.category ?? builtInMatch?.category ?? 'custom',
      builtIn: false,
      pinned: input.pinned ?? prevCustom?.pinned ?? false,
      sourceBuiltInId: input.sourceBuiltInId ?? (builtInMatch ? builtInMatch.id : prevCustom?.sourceBuiltInId),
      request: input.request,
      updatedAt: Date.now(),
    };

    const next = existing.some((m) => m.id === id)
      ? existing.map((m) => (m.id === id ? model : m))
      : [model, ...existing];
    this.modelStore.update({ ...state, models: next });
    return model;
  }

  updateModelMeta(
    id: string,
    patch: {
      name?: string;
      description?: string;
      category?: SavedMathModel['category'];
      pinned?: boolean;
    },
  ): SavedMathModel {
    const state = this.modelStore.get();
    const existing = state.models ?? [];
    const customTarget = existing.find((m) => m.id === id);
    if (customTarget) {
      const updated: SavedMathModel = {
        ...customTarget,
        name: patch.name !== undefined ? patch.name.trim() || customTarget.name : customTarget.name,
        description:
          patch.description !== undefined ? patch.description.trim() : customTarget.description,
        category: patch.category ?? customTarget.category,
        pinned: patch.pinned !== undefined ? patch.pinned : customTarget.pinned,
        updatedAt: Date.now(),
      };
      this.modelStore.update({
        ...state,
        models: existing.map((m) => (m.id === id ? updated : m)),
      });
      return updated;
    }

    // If user renames or pins a built-in model, seamlessly clone it as an editable custom model
    const builtInTarget = BUILTIN_MATH_MODELS.find((m) => m.id === id);
    if (!builtInTarget) {
      throw new Error(`未找到模型: ${id}`);
    }
    return this.saveModel({
      name: patch.name?.trim() || `${builtInTarget.name} (自定义)`,
      description: patch.description ?? builtInTarget.description,
      category: patch.category ?? builtInTarget.category,
      pinned: patch.pinned ?? false,
      sourceBuiltInId: builtInTarget.id,
      request: builtInTarget.request,
    });
  }

  duplicateModel(id: string, customName?: string): SavedMathModel {
    const src = this.getModelById(id);
    if (!src) throw new Error(`未找到要复制的模型: ${id}`);
    return this.saveModel({
      name: customName?.trim() || `${src.name} (副本)`,
      description: src.description,
      category: src.category,
      pinned: false,
      sourceBuiltInId: src.builtIn ? src.id : src.sourceBuiltInId,
      request: JSON.parse(JSON.stringify(src.request)) as MathScreenerRequest,
    });
  }

  deleteModel(id: string): void {
    const state = this.modelStore.get();
    const existing = state.models ?? [];
    this.modelStore.update({
      ...state,
      models: existing.filter((m) => m.id !== id),
    });
  }

  listCombinations(): SavedModelCombination[] {
    const custom = this.modelStore.get().combinations ?? [];
    return [...custom, ...BUILTIN_COMBINATIONS];
  }

  saveCombination(input: {
    id?: string;
    name: string;
    description?: string;
    request: MultiModelSetRequest;
  }): SavedModelCombination {
    const state = this.modelStore.get();
    const existing = state.combinations ?? [];
    const isBuiltIn = BUILTIN_COMBINATIONS.some((c) => c.id === input.id);
    const id = input.id && !isBuiltIn ? input.id : `combo-${crypto.randomUUID().slice(0, 8)}`;
    const combo: SavedModelCombination = {
      id,
      name: input.name.trim() || '未命名多模型组合',
      description: input.description?.trim() || '',
      request: input.request,
      updatedAt: Date.now(),
    };
    const next = existing.some((c) => c.id === id)
      ? existing.map((c) => (c.id === id ? combo : c))
      : [combo, ...existing];
    this.modelStore.update({ ...state, combinations: next });
    return combo;
  }

  deleteCombination(id: string): void {
    const state = this.modelStore.get();
    const existing = state.combinations ?? [];
    this.modelStore.update({
      ...state,
      combinations: existing.filter((c) => c.id !== id),
    });
  }

  /**
   * Custom SQL may project only a few columns. Re-reads the full factor row for each code so the
   * result table, exports and AI prompts see real values instead of nulls. Keeps order and score.
   */
  async hydrateRows(rows: StockFactorRow[]): Promise<StockFactorRow[]> {
    const codes = quoteThscodes(rows.map((r) => r.thscode));
    if (codes.length === 0) return rows;
    const { rows: fullRows } = await this.db.queryRows<Record<string, unknown>>(
      `SELECT * FROM v_stock_factors WHERE thscode IN (${codes.join(', ')})`,
    );
    const byCode = new Map(
      fullRows.map((r) => [String(r.thscode), FdcDuckDB.normalizeFactorRow(r)]),
    );
    return rows.map((r) => {
      const full = byCode.get(r.thscode.toUpperCase());
      return full ? { ...full, model_score: r.model_score } : r;
    });
  }

  async execute(req: MathScreenerRequest): Promise<MathScreenerResponse> {
    const started = performance.now();
    try {
      if (req.mode === 'sql') {
        const safeSql = validateReadOnlySql(req.customSql ?? '');
        const scopeFilters: string[] = [];
        if (req.onlyWatchlist) {
          scopeFilters.push(`user_q.thscode IN (SELECT thscode FROM watchlist)`);
        }
        const scopedCodes = quoteThscodes(req.thscodes);
        if (scopedCodes.length > 0) {
          scopeFilters.push(`user_q.thscode IN (${scopedCodes.join(', ')})`);
        }
        const scopeSql = scopeFilters.length > 0 ? ` WHERE ${scopeFilters.join(' AND ')}` : '';
        const wrappedSql = `SELECT * FROM (\n${safeSql}\n) AS user_q${scopeSql} LIMIT ${Math.max(1, Math.min(10000, req.limit || 200))}`;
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
      const safeCodes = quoteThscodes(req.thscodes);
      if (safeCodes.length > 0) {
        baseFilters.push(`thscode IN (${safeCodes.join(', ')})`);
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
      const limit = Math.max(1, Math.min(10000, req.limit || 200));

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

  /**
   * Executes algebraic Set Operations across multiple quantitative models:
   * - intersect (A ∩ B ∩ ...)
   * - union (A ∪ B ∪ ...)
   * - difference (Primary A − (B ∪ C ...))
   * - complement (Universe U − (A ∪ B ...))
   * - symmetric_diff ((A ∪ B ...) − (hits >= 2), i.e., exclusive single-model hits)
   * - at_least_k (K-of-N multi-model voting resonance)
   */
  async executeSetOperation(req: MultiModelSetRequest): Promise<MultiModelSetResponse> {
    const started = performance.now();
    try {
      const catalog = this.listModels();
      const dedupedSpecs: Array<{ model: SavedMathModel; weight: number }> = [];
      const seenIds = new Set<string>();
      for (const spec of req.models ?? []) {
        if (!spec.modelId || seenIds.has(spec.modelId)) continue;
        const found = catalog.find((m) => m.id === spec.modelId);
        if (!found) {
          throw new Error(`未找到参与集合运算的量化模型 ID: ${spec.modelId}`);
        }
        seenIds.add(spec.modelId);
        dedupedSpecs.push({
          model: found,
          weight: Number.isFinite(Number(spec.weight)) && Number(spec.weight) > 0 ? Number(spec.weight) : 1,
        });
      }

      if (dedupedSpecs.length === 0) {
        throw new Error('请至少选择 1 个参与集合运算的量化模型');
      }
      if (req.operator !== 'complement' && dedupedSpecs.length < 2) {
        throw new Error('交集、并集、差集、异或集与 K-of-N 共振至少需要选择 2 个不同的量化模型');
      }

      const primaryId =
        req.primaryModelId && seenIds.has(req.primaryModelId)
          ? req.primaryModelId
          : dedupedSpecs[0].model.id;

      // Evaluate each selected model across the full scoped universe (limit=10000 prevents truncation)
      const perModelRuns = await Promise.all(
        dedupedSpecs.map(async ({ model, weight }) => {
          const scopedReq: MathScreenerRequest = {
            ...model.request,
            onlyWatchlist: req.onlyWatchlist || model.request.onlyWatchlist,
            exchangeFilter: req.exchangeFilter || model.request.exchangeFilter,
            searchQuery: req.searchQuery || model.request.searchQuery,
            thscodes: req.thscodes && req.thscodes.length > 0 ? req.thscodes : model.request.thscodes,
            limit: 10000,
          };
          const out = await this.execute(scopedReq);
          if (!out.ok) {
            throw new Error(`子模型「${model.name}」运行失败: ${out.error}`);
          }
          if (model.request.mode === 'sql') {
            if (out.rows.length === 0 && out.totalMatched > 0) {
              throw new Error(`子模型「${model.name}」的 SQL 缺少 thscode 列，无法参与集合运算`);
            }
            return { model, weight, out: { ...out, rows: await this.hydrateRows(out.rows) } };
          }
          return { model, weight, out };
        }),
      );

      const breakdown: MultiModelBreakdownItem[] = perModelRuns.map(({ model, out }) => ({
        modelId: model.id,
        modelName: model.name,
        matchedCount: out.rows.length,
        role:
          req.operator === 'difference'
            ? model.id === primaryId
              ? 'primary'
              : 'excluded'
            : req.operator === 'complement'
              ? 'excluded'
              : model.id === primaryId
                ? 'primary'
                : 'member',
      }));

      const rowMap = new Map<string, StockFactorRow>();
      const attrMap = new Map<string, ModelSetAttribution>();
      const weightByModelId = new Map<string, number>();
      let totalWeightSum = 0;

      for (const { model, weight, out } of perModelRuns) {
        weightByModelId.set(model.id, weight);
        totalWeightSum += weight;
        for (const r of out.rows) {
          if (!rowMap.has(r.thscode)) {
            rowMap.set(r.thscode, r);
          }
          const existing = attrMap.get(r.thscode) ?? {
            matchedModelIds: [],
            matchedModelNames: [],
            hitCount: 0,
            perModelScores: {},
          };
          existing.matchedModelIds.push(model.id);
          existing.matchedModelNames.push(model.name);
          existing.hitCount += 1;
          existing.perModelScores[model.id] = r.model_score ?? null;
          attrMap.set(r.thscode, existing);
        }
      }

      const modelCount = perModelRuns.length;
      const minK = Math.max(1, Math.min(modelCount, Math.floor(Number(req.minHitCount) || 2)));
      let matchedCodes: string[] = [];

      if (req.operator === 'complement') {
        const universeRes = await this.execute({
          mode: 'hybrid',
          logic: 'AND',
          conditions: [],
          filterFormula: '',
          scoreFormula: '',
          sortBy: 'turnover',
          sortOrder: 'DESC',
          onlyWatchlist: req.onlyWatchlist,
          exchangeFilter: req.exchangeFilter,
          searchQuery: req.searchQuery,
          thscodes: req.thscodes,
          limit: 10000,
        });
        if (!universeRes.ok) {
          throw new Error(`基础股票池查询失败: ${universeRes.error}`);
        }
        for (const r of universeRes.rows) {
          if (!attrMap.has(r.thscode)) {
            rowMap.set(r.thscode, r);
            attrMap.set(r.thscode, {
              matchedModelIds: [],
              matchedModelNames: [],
              hitCount: 0,
              perModelScores: {},
            });
            matchedCodes.push(r.thscode);
          }
        }
      } else {
        for (const [code, attr] of attrMap.entries()) {
          switch (req.operator) {
            case 'intersect':
              if (attr.hitCount === modelCount) matchedCodes.push(code);
              break;
            case 'union':
              if (attr.hitCount >= 1) matchedCodes.push(code);
              break;
            case 'difference': {
              const inPrimary = attr.matchedModelIds.includes(primaryId);
              const inOthers = attr.matchedModelIds.some((id) => id !== primaryId);
              if (inPrimary && !inOthers) matchedCodes.push(code);
              break;
            }
            case 'symmetric_diff':
              if (attr.hitCount === 1) matchedCodes.push(code);
              break;
            case 'at_least_k':
              if (attr.hitCount >= minK) matchedCodes.push(code);
              break;
          }
        }
      }

      // Compute aggregated model_score for each matched row
      const scoredRows: StockFactorRow[] = matchedCodes.map((code) => {
        const baseRow = rowMap.get(code)!;
        const attr = attrMap.get(code)!;
        let compositeScore: number | null = null;

        if (req.operator !== 'complement' && attr.hitCount > 0) {
          const effScores = attr.matchedModelIds.map((id) => {
            const raw = attr.perModelScores[id];
            return raw !== null && raw !== undefined && Number.isFinite(raw) ? raw : 70.0;
          });
          const avgMatched = effScores.reduce((a, b) => a + b, 0) / effScores.length;

          switch (req.scoreStrategy) {
            case 'primary_model': {
              const pScore = attr.perModelScores[primaryId];
              compositeScore =
                pScore !== null && pScore !== undefined && Number.isFinite(pScore)
                  ? pScore
                  : avgMatched;
              break;
            }
            case 'weighted_sum': {
              let weighted = 0;
              for (const id of attr.matchedModelIds) {
                const w = weightByModelId.get(id) ?? 1;
                const s = attr.perModelScores[id];
                weighted += w * (s !== null && s !== undefined && Number.isFinite(s) ? s : 70.0);
              }
              compositeScore = totalWeightSum > 0 ? weighted / totalWeightSum : avgMatched;
              break;
            }
            case 'hit_count_first': {
              compositeScore = (attr.hitCount / Math.max(1, modelCount)) * 50.0 + avgMatched * 0.5;
              break;
            }
            case 'equal_avg':
            default:
              compositeScore = avgMatched;
              break;
          }
        }

        return {
          ...baseRow,
          model_score:
            compositeScore !== null && Number.isFinite(compositeScore)
              ? Number(compositeScore.toFixed(2))
              : null,
        };
      });

      const sortCol = (FIELD_ALIASES[req.sortBy ?? ''] ?? req.sortBy) || 'model_score';
      const sortAsc = req.sortOrder === 'ASC';
      scoredRows.sort((a, b) => {
        const va = (a as unknown as Record<string, unknown>)[sortCol];
        const vb = (b as unknown as Record<string, unknown>)[sortCol];
        const na = typeof va === 'number' && Number.isFinite(va) ? va : null;
        const nb = typeof vb === 'number' && Number.isFinite(vb) ? vb : null;
        if (na === null && nb === null) return a.thscode.localeCompare(b.thscode);
        if (na === null) return 1;
        if (nb === null) return -1;
        if (na !== nb) return sortAsc ? na - nb : nb - na;
        return a.thscode.localeCompare(b.thscode);
      });

      const totalMatched = scoredRows.length;
      const outLimit = Math.max(1, Math.min(2000, req.limit || 200));
      const limitedRows = scoredRows.slice(0, outLimit);

      const attributions: Record<string, ModelSetAttribution> = {};
      for (const r of limitedRows) {
        const a = attrMap.get(r.thscode);
        if (a) attributions[r.thscode] = a;
      }

      const opLabels: Record<MultiModelSetRequest['operator'], string> = {
        intersect: 'INTERSECT (多模型交集共振 A ∩ B)',
        union: 'UNION (多模型并集合并 A ∪ B)',
        difference: 'DIFFERENCE (主模型排他差集 A − B)',
        complement: 'COMPLEMENT (全市场未命中补集 U − A)',
        symmetric_diff: 'SYMMETRIC_DIFF (单模型独有异或集 A ⊕ B)',
        at_least_k: `AT_LEAST_K (多模型投票共振 >= ${minK}/${modelCount} 命中)`,
      };
      const traceLines = [
        `-- 集合代数运算: ${opLabels[req.operator]}`,
        ...breakdown.map(
          (b) =>
            `-- [${b.role === 'primary' ? '主模型 A' : b.role === 'excluded' ? '排除集 B' : '成员集'}] ${b.modelName} (${b.modelId}) -> 独立命中 ${b.matchedCount} 只`,
        ),
        `-- 最终集合命中: ${totalMatched} 只股票 (打分聚合策略: ${req.scoreStrategy})`,
      ];

      return {
        ok: true,
        operator: req.operator,
        elapsedMs: Number((performance.now() - started).toFixed(1)),
        compiledSql: traceLines.join('\n'),
        totalMatched,
        rows: limitedRows,
        breakdown,
        attributions,
        summary: computeSummary(limitedRows),
      };
    } catch (err) {
      return {
        ok: false,
        operator: req.operator,
        elapsedMs: Number((performance.now() - started).toFixed(1)),
        compiledSql: '',
        totalMatched: 0,
        rows: [],
        breakdown: [],
        attributions: {},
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
