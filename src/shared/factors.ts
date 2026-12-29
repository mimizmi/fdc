import type { SavedMathModel } from './types';

export interface FactorMeta {
  field: string;
  label: string;
  group: 'quote' | 'technical' | 'valuation' | 'profitability' | 'growth' | 'solvency' | 'cashflow';
  unit: string;
  description: string;
  defaultOp?: '>' | '<' | '>=' | '<=';
  suggestedValue?: number;
}

export const FACTOR_GROUPS: Record<FactorMeta['group'], string> = {
  quote: '实时行情与量额',
  technical: '均线与量价动量',
  valuation: '估值指标 (PE/PB/PS)',
  profitability: '盈利与回报率',
  growth: '成长加速度',
  solvency: '偿债与营运健康',
  cashflow: '现金流与排雷质量',
};

export const FACTOR_CATALOG: FactorMeta[] = [
  // Quote
  { field: 'last_price', label: '最新价', group: 'quote', unit: '元', description: '最新成交价格 (CNY)', defaultOp: '>', suggestedValue: 5 },
  { field: 'price_change_ratio_pct', label: '今日涨跌幅', group: 'quote', unit: '%', description: '相对前收盘涨跌幅百分比', defaultOp: '>', suggestedValue: 0 },
  { field: 'turnover', label: '成交额', group: 'quote', unit: '元', description: '当日成交金额（原币元，1亿 = 1e8）', defaultOp: '>', suggestedValue: 100000000 },
  { field: 'volume', label: '成交量', group: 'quote', unit: '股', description: '当日成交股数', defaultOp: '>', suggestedValue: 1000000 },
  // Technical
  { field: 'ma5', label: 'MA5 五日均线', group: 'technical', unit: '元', description: '近5个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'ma10', label: 'MA10 十日均线', group: 'technical', unit: '元', description: '近10个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'ma20', label: 'MA20 二十日均线', group: 'technical', unit: '元', description: '近20个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'ma60', label: 'MA60 六十日均线', group: 'technical', unit: '元', description: '近60个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'ma20_bias_pct', label: 'MA20 乖离率', group: 'technical', unit: '%', description: '(最新价 - MA20) / MA20 * 100', defaultOp: '>', suggestedValue: 0 },
  { field: 'ret_5d', label: '5日涨跌幅', group: 'technical', unit: '%', description: '近5个交易日累计收益率', defaultOp: '>', suggestedValue: 2 },
  { field: 'ret_20d', label: '20日动量收益', group: 'technical', unit: '%', description: '近20个交易日累计收益率', defaultOp: '>', suggestedValue: 5 },
  { field: 'ret_60d', label: '60日中期趋势', group: 'technical', unit: '%', description: '近60个交易日累计收益率', defaultOp: '>', suggestedValue: 10 },
  { field: 'volatility_20d', label: '20日年化波动率', group: 'technical', unit: '%', description: '近20日日收益率标准差年化百分比', defaultOp: '<', suggestedValue: 45 },
  { field: 'vol_ratio_5d', label: '5日量比', group: 'technical', unit: '倍', description: '最近成交量相对5日均量倍数', defaultOp: '>', suggestedValue: 1.2 },
  { field: 'high_52w_pct', label: '距250日高点比例', group: 'technical', unit: '%', description: '当前价相对近一年最高价的百分比 (100代表创一年新高)', defaultOp: '>', suggestedValue: 85 },
  // Valuation
  { field: 'pe_ttm', label: '市盈率 PE(TTM)', group: 'valuation', unit: '倍', description: '滚动12个月市盈率', defaultOp: '<', suggestedValue: 25 },
  { field: 'pe_mrq', label: '市盈率 PE(MRQ)', group: 'valuation', unit: '倍', description: '最新报告期市盈率', defaultOp: '<', suggestedValue: 25 },
  { field: 'pb_mrq', label: '市净率 PB(MRQ)', group: 'valuation', unit: '倍', description: '最新报告期市净率', defaultOp: '<', suggestedValue: 4 },
  { field: 'ps_ttm', label: '市销率 PS(TTM)', group: 'valuation', unit: '倍', description: '滚动12个月市销率', defaultOp: '<', suggestedValue: 5 },
  { field: 'pcf_ttm', label: '市现率 PCF(TTM)', group: 'valuation', unit: '倍', description: '滚动12个月市现率', defaultOp: '<', suggestedValue: 20 },
  // Profitability
  { field: 'roe', label: '净资产收益率 ROE', group: 'profitability', unit: '%', description: '加权平均净资产收益率 (index_weighted_avg_roe)', defaultOp: '>=', suggestedValue: 15 },
  { field: 'deduct_roe', label: '扣非加权 ROE', group: 'profitability', unit: '%', description: '扣除非经常性损益后的加权ROE', defaultOp: '>=', suggestedValue: 12 },
  { field: 'roa', label: '总资产收益率 ROA', group: 'profitability', unit: '%', description: '总资产净利率 (total_assets_net_ratio)', defaultOp: '>=', suggestedValue: 6 },
  { field: 'gross_margin', label: '销售毛利率', group: 'profitability', unit: '%', description: '主营业务毛利率 (sale_gross_margin)', defaultOp: '>=', suggestedValue: 30 },
  { field: 'net_margin', label: '销售净利率', group: 'profitability', unit: '%', description: '销售净利率 (sale_net_interest_ratio)', defaultOp: '>=', suggestedValue: 10 },
  { field: 'basic_eps', label: '基本每股收益 EPS', group: 'profitability', unit: '元', description: '最新财报基本每股收益', defaultOp: '>', suggestedValue: 0.5 },
  { field: 'rd_ratio_pct', label: '研发费用率', group: 'profitability', unit: '%', description: '研发费用占营业收入比重', defaultOp: '>=', suggestedValue: 5 },
  // Growth
  { field: 'revenue_yoy', label: '营收同比增长率', group: 'growth', unit: '%', description: '营业收入同比增长率', defaultOp: '>=', suggestedValue: 12 },
  { field: 'net_profit_yoy', label: '净利润同比增长率', group: 'growth', unit: '%', description: '净利润同比增长率', defaultOp: '>=', suggestedValue: 15 },
  { field: 'operating_profit_yoy', label: '营业利润同比增速', group: 'growth', unit: '%', description: '营业利润同比增长率', defaultOp: '>=', suggestedValue: 15 },
  { field: 'assets_growth_yoy', label: '总资产增长率', group: 'growth', unit: '%', description: '总资产同比增长率', defaultOp: '>', suggestedValue: 5 },
  // Solvency & Operation
  { field: 'debt_to_assets', label: '资产负债率', group: 'solvency', unit: '%', description: '总负债/总资产百分比 (assets_debt_ratio)', defaultOp: '<=', suggestedValue: 55 },
  { field: 'current_ratio', label: '流动比率', group: 'solvency', unit: '倍', description: '流动资产/流动负债', defaultOp: '>=', suggestedValue: 1.5 },
  { field: 'quick_ratio', label: '速动比率', group: 'solvency', unit: '倍', description: '速动资产/流动负债', defaultOp: '>=', suggestedValue: 1.0 },
  { field: 'asset_turnover', label: '总资产周转率', group: 'solvency', unit: '次', description: '营业收入/平均总资产', defaultOp: '>=', suggestedValue: 0.5 },
  // Cashflow
  { field: 'net_profit_cash_content', label: '净利润现金含量', group: 'cashflow', unit: '%', description: '经营现金流净额/净利润百分比 (>=80%含金量优秀)', defaultOp: '>=', suggestedValue: 85 },
  { field: 'ocf_to_revenue', label: '销售现金比率', group: 'cashflow', unit: '%', description: '经营现金流净额/营业收入百分比', defaultOp: '>=', suggestedValue: 12 },
  { field: 'ocf_yoy', label: '经营现金流同比增速', group: 'cashflow', unit: '%', description: '经营现金流量净额同比增长率', defaultOp: '>', suggestedValue: 10 },
];

// Official HiThink 24 financial indicators metadata
export const HITHINK_INDICATOR_META: Record<
  string,
  { ability: 'growth' | 'profitability' | 'solvency' | 'operation' | 'cash-flow'; label: string; unit: '%' | '倍' | '次' | '' }
> = {
  // growth
  total_assets_growth_ratio: { ability: 'growth', label: '总资产增长率', unit: '%' },
  net_profit_yoy_growth_ratio: { ability: 'growth', label: '净利润同比增长率', unit: '%' },
  operating_income_yoy_growth_ratio: { ability: 'growth', label: '营业收入同比增长率', unit: '%' },
  operating_profit_yoy_growth_ratio: { ability: 'growth', label: '营业利润同比增长率', unit: '%' },
  // profitability
  sale_gross_margin: { ability: 'profitability', label: '销售毛利率', unit: '%' },
  sale_net_interest_ratio: { ability: 'profitability', label: '销售净利率', unit: '%' },
  total_assets_net_ratio: { ability: 'profitability', label: '总资产收益率 (ROA)', unit: '%' },
  index_deduct_weighted_avg_roe: { ability: 'profitability', label: '扣非加权净资产收益率', unit: '%' },
  index_weighted_avg_roe: { ability: 'profitability', label: '加权净资产收益率 (ROE)', unit: '%' },
  // solvency
  current_ratio: { ability: 'solvency', label: '流动比率', unit: '倍' },
  quick_ratio: { ability: 'solvency', label: '速动比率', unit: '倍' },
  assets_debt_ratio: { ability: 'solvency', label: '资产负债率', unit: '%' },
  cash_ratio: { ability: 'solvency', label: '现金比率', unit: '%' },
  earned_interest_multiple: { ability: 'solvency', label: '已获利息倍数', unit: '倍' },
  // operation
  long_term_debt_equity_ratio: { ability: 'operation', label: '长期负债权益比率', unit: '%' },
  total_assets_turnover_ratio: { ability: 'operation', label: '总资产周转率', unit: '次' },
  inventory_turnover_ratio: { ability: 'operation', label: '存货周转率', unit: '次' },
  current_assets_turnover_ratio: { ability: 'operation', label: '流动资产周转率', unit: '次' },
  receive_account_turnover_ratio: { ability: 'operation', label: '应收账款周转率', unit: '次' },
  // cash-flow
  cash_operating_index: { ability: 'cash-flow', label: '现金营运指数', unit: '倍' },
  operating_cash_flow_net_divide_income: { ability: 'cash-flow', label: '销售现金比率', unit: '%' },
  net_profit_cash_content: { ability: 'cash-flow', label: '净利润现金含量', unit: '%' },
  operating_cash_net_yoy_growth_ratio: { ability: 'cash-flow', label: '经营现金流净额增长率', unit: '%' },
  cash_meet_invest_ratio: { ability: 'cash-flow', label: '现金满足投资比率', unit: '%' },
};

export const BUILTIN_MATH_MODELS: SavedMathModel[] = [
  {
    id: 'builtin-value-moat',
    name: '护城河低估白马模型 (Buffett-Graham)',
    description: '筛选高ROE (>=14%)、高毛利率 (>=30%)、估值合理 (0 < PE <= 28) 且经营现金流含金量充沛的优质公司，按ROE与估值性价比综合打分。',
    category: 'value',
    builtIn: true,
    updatedAt: 1735430400000,
    request: {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 'c1', enabled: true, field: 'pe_ttm', operator: 'between', valueType: 'number', value: 1, value2: 28 },
        { id: 'c2', enabled: true, field: 'roe', operator: '>=', valueType: 'number', value: 14 },
        { id: 'c3', enabled: true, field: 'gross_margin', operator: '>=', valueType: 'number', value: 28 },
        { id: 'c4', enabled: true, field: 'net_profit_cash_content', operator: '>=', valueType: 'number', value: 80 },
      ],
      filterFormula: 'debt_to_assets < 65',
      scoreFormula: '40 * rank_pct(roe) + 30 * (1 - rank_pct(pe_ttm)) + 15 * rank_pct(gross_margin) + 15 * rank_pct(net_profit_cash_content)',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-garp-growth',
    name: 'GARP 业绩加速合理估值模型',
    description: '兼顾成长性与估值安全边际：营收同比 >= 12%、净利同比 >= 15%、ROE >= 12%，且等效 PEG (PE / 净利增速) < 1.8。',
    category: 'growth',
    builtIn: true,
    updatedAt: 1735430400000,
    request: {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 'g1', enabled: true, field: 'pe_ttm', operator: 'between', valueType: 'number', value: 5, value2: 45 },
        { id: 'g2', enabled: true, field: 'revenue_yoy', operator: '>=', valueType: 'number', value: 12 },
        { id: 'g3', enabled: true, field: 'net_profit_yoy', operator: '>=', valueType: 'number', value: 15 },
        { id: 'g4', enabled: true, field: 'roe', operator: '>=', valueType: 'number', value: 12 },
      ],
      filterFormula: '(pe_ttm / max(net_profit_yoy, 1)) <= 1.8',
      scoreFormula: '35 * rank_pct(net_profit_yoy) + 25 * rank_pct(revenue_yoy) + 20 * rank_pct(roe) + 20 * (1 - rank_pct(pe_ttm / max(net_profit_yoy, 1)))',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-trend-breakout',
    name: '均线多头与量价动量共振模型',
    description: '纯技术与基本面底线结合：股价站上 MA20、MA5 > MA20 > MA60 多头排列，量比活跃且剔除亏损股。',
    category: 'momentum',
    builtIn: true,
    updatedAt: 1735430400000,
    request: {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 'm1', enabled: true, field: 'last_price', operator: '>', valueType: 'field', value: 0, compareField: 'ma20' },
        { id: 'm2', enabled: true, field: 'ma20', operator: '>', valueType: 'field', value: 0, compareField: 'ma60' },
        { id: 'm3', enabled: true, field: 'ret_20d', operator: '>', valueType: 'number', value: 2 },
      ],
      filterFormula: 'ma5 >= ma20 and coalesce(pe_ttm, 20) > 0',
      scoreFormula: '40 * rank_pct(ret_20d) + 30 * rank_pct(vol_ratio_5d) + 30 * rank_pct(high_52w_pct)',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-cashflow-shield',
    name: '真金白银现金奶牛排雷模型',
    description: '严苛现金流审计：净利现金含量 >= 95%、销售现金比率 >= 15%、低有息负债风险（资产负债率 <= 50%），杜绝纸面富贵。',
    category: 'quality',
    builtIn: true,
    updatedAt: 1735430400000,
    request: {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 'q1', enabled: true, field: 'net_profit_cash_content', operator: '>=', valueType: 'number', value: 95 },
        { id: 'q2', enabled: true, field: 'ocf_to_revenue', operator: '>=', valueType: 'number', value: 15 },
        { id: 'q3', enabled: true, field: 'debt_to_assets', operator: '<=', valueType: 'number', value: 50 },
        { id: 'q4', enabled: true, field: 'roe', operator: '>=', valueType: 'number', value: 10 },
      ],
      filterFormula: 'current_ratio >= 1.3',
      scoreFormula: '35 * rank_pct(net_profit_cash_content) + 35 * rank_pct(ocf_to_revenue) + 30 * (1 - rank_pct(debt_to_assets))',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-tech-rd-leader',
    name: '高研发高毛利硬科技龙头模型',
    description: '聚焦科技与高端制造：研发费用率 >= 6%、毛利率 >= 35%、营收正向增长且现金流健康。',
    category: 'growth',
    builtIn: true,
    updatedAt: 1735430400000,
    request: {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 't1', enabled: true, field: 'rd_ratio_pct', operator: '>=', valueType: 'number', value: 6 },
        { id: 't2', enabled: true, field: 'gross_margin', operator: '>=', valueType: 'number', value: 35 },
        { id: 't3', enabled: true, field: 'revenue_yoy', operator: '>=', valueType: 'number', value: 10 },
      ],
      filterFormula: 'debt_to_assets <= 60',
      scoreFormula: '35 * rank_pct(rd_ratio_pct) + 35 * rank_pct(revenue_yoy) + 30 * rank_pct(gross_margin)',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
];
