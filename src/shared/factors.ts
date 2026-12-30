import type { SavedMathModel } from './types';

export interface FactorMeta {
  field: string;
  label: string;
  group:
    | 'quote'
    | 'technical'
    | 'valuation'
    | 'profitability'
    | 'growth'
    | 'solvency'
    | 'cashflow'
    | 'special';
  unit: string;
  description: string;
  defaultOp?: '>' | '<' | '>=' | '<=' | '==' | '!=';
  suggestedValue?: number;
}

export const FACTOR_GROUPS: Record<FactorMeta['group'], string> = {
  quote: '基础行情·VWAP·市值换手',
  technical: '均线·多日VWAP·技术震荡与资金流',
  valuation: '估值倍数与盈利收益率',
  profitability: '盈利质量与费用回报',
  growth: '营收与利润成长加速度',
  solvency: '偿债安全与营运周转',
  cashflow: '自由现金流与财务排雷',
  special: '集合竞价·涨跌停·龙虎榜·热度',
};

export const FACTOR_CATALOG: FactorMeta[] = [
  // Quote, OHLCV, VWAP & Market Cap / Turnover Rate
  { field: 'close', label: '收盘价 / 最新价 (close)', group: 'quote', unit: '元', description: '优先取实时快照最新价，休市或缺失回退最近日K收盘价', defaultOp: '>', suggestedValue: 5 },
  { field: 'last_price', label: '最新成交价', group: 'quote', unit: '元', description: '实时行情最新成交价 (与 close 等价)', defaultOp: '>', suggestedValue: 5 },
  { field: 'bar_close', label: '日K收盘价', group: 'quote', unit: '元', description: '本地历史日K表最近一个交易日收盘价', defaultOp: '>', suggestedValue: 5 },
  { field: 'open_price', label: '开盘价 (open)', group: 'quote', unit: '元', description: '当日开盘价', defaultOp: '>', suggestedValue: 5 },
  { field: 'high_price', label: '最高价 (high)', group: 'quote', unit: '元', description: '当日最高价', defaultOp: '>', suggestedValue: 5 },
  { field: 'low_price', label: '最低价 (low)', group: 'quote', unit: '元', description: '当日最低价', defaultOp: '>', suggestedValue: 5 },
  { field: 'prev_price', label: '前收盘价 (prev_close)', group: 'quote', unit: '元', description: '上一交易日收盘价', defaultOp: '>', suggestedValue: 5 },
  { field: 'price_change', label: '今日涨跌额', group: 'quote', unit: '元', description: '相对前收盘涨跌金额', defaultOp: '>', suggestedValue: 0 },
  { field: 'price_change_ratio_pct', label: '今日涨跌幅', group: 'quote', unit: '%', description: '相对前收盘涨跌幅百分比', defaultOp: '>', suggestedValue: 0 },
  { field: 'vwap', label: '当日成交均价 (VWAP)', group: 'quote', unit: '元', description: '当日成交额 / 成交量 (turnover / volume) 精确成交量加权均价', defaultOp: '>', suggestedValue: 5 },
  { field: 'vwap_bias_pct', label: '当日VWAP偏离率', group: 'quote', unit: '%', description: '(close - vwap) / vwap * 100，正值代表收盘站上日内平均持仓成本', defaultOp: '>', suggestedValue: 0 },
  { field: 'amplitude_pct', label: '当日振幅', group: 'quote', unit: '%', description: '(high - low) / prev_close * 100', defaultOp: '<', suggestedValue: 8 },
  { field: 'gap_pct', label: '开盘跳空幅度', group: 'quote', unit: '%', description: '(open - prev_close) / prev_close * 100', defaultOp: '>', suggestedValue: 0 },
  { field: 'intraday_ret_pct', label: '日内实体涨跌幅', group: 'quote', unit: '%', description: '(close - open) / open * 100', defaultOp: '>', suggestedValue: 0 },
  { field: 'close_position_pct', label: '日内收盘位置强度', group: 'quote', unit: '%', description: '(close - low) / (high - low) * 100，接近100代表最高价附近强势收盘', defaultOp: '>=', suggestedValue: 70 },
  { field: 'turnover', label: '当日成交额', group: 'quote', unit: '元', description: '当日成交金额（原币元，1亿 = 1e8）', defaultOp: '>', suggestedValue: 100000000 },
  { field: 'volume', label: '当日成交量', group: 'quote', unit: '股', description: '当日成交股数', defaultOp: '>', suggestedValue: 1000000 },
  { field: 'float_market_cap', label: '流通市值', group: 'quote', unit: '元', description: 'A股流通市值（来自公开集合竞价快照，100亿 = 1e10）', defaultOp: '>=', suggestedValue: 5000000000 },
  { field: 'implied_market_cap', label: '隐含总市值', group: 'quote', unit: '元', description: '由 PB*净资产 或 PS*营收 推算的市值规模', defaultOp: '>=', suggestedValue: 10000000000 },
  { field: 'turnover_rate_pct', label: '当日换手率', group: 'quote', unit: '%', description: '当日成交额 / 流通市值 * 100（或涨跌停池官方换手率）', defaultOp: '>=', suggestedValue: 1.5 },

  // Technical, Multi-day VWAP, Oscillators & Money Flow Proxies
  { field: 'ma5', label: 'MA5 五日均线', group: 'technical', unit: '元', description: '近5个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'ma10', label: 'MA10 十日均线', group: 'technical', unit: '元', description: '近10个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'ma20', label: 'MA20 二十日均线', group: 'technical', unit: '元', description: '近20个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'ma60', label: 'MA60 六十日均线', group: 'technical', unit: '元', description: '近60个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'ma120', label: 'MA120 半年均线', group: 'technical', unit: '元', description: '近120个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'ma250', label: 'MA250 年线', group: 'technical', unit: '元', description: '近250个交易日收盘均价', defaultOp: '>', suggestedValue: 10 },
  { field: 'vwap_5d', label: '5日滚动 VWAP', group: 'technical', unit: '元', description: '近5日累计成交额 / 近5日累计成交量', defaultOp: '>', suggestedValue: 10 },
  { field: 'vwap_20d', label: '20日滚动 VWAP', group: 'technical', unit: '元', description: '近20日累计成交额 / 近20日累计成交量（月度机构持仓成本锚）', defaultOp: '>', suggestedValue: 10 },
  { field: 'vwap_60d', label: '60日滚动 VWAP', group: 'technical', unit: '元', description: '近60日累计成交额 / 近60日累计成交量（季度持仓成本锚）', defaultOp: '>', suggestedValue: 10 },
  { field: 'vwap20_bias_pct', label: '20日VWAP偏离率', group: 'technical', unit: '%', description: '(close - vwap_20d) / vwap_20d * 100', defaultOp: '>', suggestedValue: 0 },
  { field: 'ma20_bias_pct', label: 'MA20 乖离率', group: 'technical', unit: '%', description: '(close - MA20) / MA20 * 100', defaultOp: '>', suggestedValue: 0 },
  { field: 'ma60_bias_pct', label: 'MA60 乖离率', group: 'technical', unit: '%', description: '(close - MA60) / MA60 * 100', defaultOp: '>', suggestedValue: 0 },
  { field: 'ret_5d', label: '5日涨跌幅', group: 'technical', unit: '%', description: '近5个交易日累计收益率', defaultOp: '>', suggestedValue: 2 },
  { field: 'ret_10d', label: '10日涨跌幅', group: 'technical', unit: '%', description: '近10个交易日累计收益率', defaultOp: '>', suggestedValue: 3 },
  { field: 'ret_20d', label: '20日动量收益', group: 'technical', unit: '%', description: '近20个交易日累计收益率', defaultOp: '>', suggestedValue: 5 },
  { field: 'ret_60d', label: '60日中期趋势', group: 'technical', unit: '%', description: '近60个交易日累计收益率', defaultOp: '>', suggestedValue: 10 },
  { field: 'ret_120d', label: '120日半年收益', group: 'technical', unit: '%', description: '近120个交易日累计收益率', defaultOp: '>', suggestedValue: 15 },
  { field: 'ret_250d', label: '250日年度收益', group: 'technical', unit: '%', description: '近250个交易日累计收益率', defaultOp: '>', suggestedValue: 20 },
  { field: 'rsi_14', label: 'RSI(14) 相对强弱', group: 'technical', unit: '', description: '14日相对强弱指标 (0~100，30以下超卖，50~75多头强势)', defaultOp: '>=', suggestedValue: 50 },
  { field: 'mfi_14', label: 'MFI(14) 量价资金流', group: 'technical', unit: '', description: '14日成交量加权资金流量指标 (0~100，典型价*成交量正负流比)', defaultOp: '>=', suggestedValue: 50 },
  { field: 'cmf_20d', label: 'CMF(20) 蔡金资金流', group: 'technical', unit: '', description: '20日Chaikin资金流强度 (-1~+1，>0表示持续吸筹流入)', defaultOp: '>', suggestedValue: 0.05 },
  { field: 'atr_14', label: 'ATR(14) 真实波幅', group: 'technical', unit: '元', description: '14日平均真实波幅 Average True Range', defaultOp: '>', suggestedValue: 0.5 },
  { field: 'atr_pct', label: 'ATR 标准化波幅比', group: 'technical', unit: '%', description: 'ATR(14) / close * 100', defaultOp: '<', suggestedValue: 4.5 },
  { field: 'bb_width_pct', label: '布林带带宽(20日)', group: 'technical', unit: '%', description: '4 * 20日收盘标准差 / MA20 * 100（低值代表波动率极致收敛）', defaultOp: '<', suggestedValue: 18 },
  { field: 'bb_pct_b', label: '布林带位置 %B', group: 'technical', unit: '%', description: '股价在20日布林带上下轨间的位置 (0=下轨, 50=中轨, 100=上轨)', defaultOp: '>=', suggestedValue: 55 },
  { field: 'volatility_20d', label: '20日年化波动率', group: 'technical', unit: '%', description: '近20日日收益率标准差年化百分比', defaultOp: '<', suggestedValue: 45 },
  { field: 'volatility_60d', label: '60日年化波动率', group: 'technical', unit: '%', description: '近60日日收益率标准差年化百分比', defaultOp: '<', suggestedValue: 42 },
  { field: 'max_drawdown_60d_pct', label: '60日最大回撤', group: 'technical', unit: '%', description: '近60日从滚动峰值最大回撤百分比 (越小越抗跌)', defaultOp: '<=', suggestedValue: 20 },
  { field: 'sharpe_60d', label: '60日年化夏普比', group: 'technical', unit: '', description: '近60日日均收益/日收益标准差 * sqrt(250)', defaultOp: '>=', suggestedValue: 1.0 },
  { field: 'vol_ratio_5d', label: '5日量比', group: 'technical', unit: '倍', description: '最近成交量相对5日均量倍数', defaultOp: '>', suggestedValue: 1.2 },
  { field: 'turnover_ma20', label: '20日日均成交额', group: 'technical', unit: '元', description: '近20个交易日平均成交额（流动性门槛过滤核心字段）', defaultOp: '>=', suggestedValue: 100000000 },
  { field: 'high_52w_pct', label: '距250日高点比例', group: 'technical', unit: '%', description: '当前价相对近一年最高价的百分比 (100代表创一年新高)', defaultOp: '>', suggestedValue: 85 },
  { field: 'low_52w_rebound_pct', label: '距250日低点反弹', group: 'technical', unit: '%', description: '当前价相对近一年最低价的累计涨幅百分比', defaultOp: '>', suggestedValue: 15 },
  { field: 'industry_change_pct', label: '所属行业指数涨幅', group: 'technical', unit: '%', description: '同花顺行业板块指数今日涨跌幅', defaultOp: '>', suggestedValue: 0 },
  { field: 'alpha_vs_industry_pct', label: '相对行业超额涨幅', group: 'technical', unit: '%', description: '个股今日涨跌幅 - 所属行业指数涨跌幅', defaultOp: '>', suggestedValue: 0.5 },

  // Valuation & Yields
  { field: 'pe_ttm', label: '市盈率 PE(TTM)', group: 'valuation', unit: '倍', description: '滚动12个月市盈率', defaultOp: '<', suggestedValue: 25 },
  { field: 'pe_mrq', label: '市盈率 PE(MRQ)', group: 'valuation', unit: '倍', description: '最新报告期市盈率', defaultOp: '<', suggestedValue: 25 },
  { field: 'pb_mrq', label: '市净率 PB(MRQ)', group: 'valuation', unit: '倍', description: '最新报告期市净率', defaultOp: '<', suggestedValue: 4 },
  { field: 'ps_ttm', label: '市销率 PS(TTM)', group: 'valuation', unit: '倍', description: '滚动12个月市销率', defaultOp: '<', suggestedValue: 5 },
  { field: 'pcf_ttm', label: '市现率 PCF(TTM)', group: 'valuation', unit: '倍', description: '滚动12个月市现率', defaultOp: '<', suggestedValue: 20 },
  { field: 'ep_yield_pct', label: '盈利收益率 E/P', group: 'valuation', unit: '%', description: '100 / PE(TTM)（仅正PE有效，横截面打分避免负PE扭曲）', defaultOp: '>=', suggestedValue: 4 },
  { field: 'bp_yield_pct', label: '账面市值比 B/P', group: 'valuation', unit: '%', description: '100 / PB(MRQ)（Fama-French 经典价值因子口径）', defaultOp: '>=', suggestedValue: 25 },
  { field: 'peg_ratio', label: 'PEG 估值成长比', group: 'valuation', unit: '倍', description: 'PE(TTM) / 净利润同比增速（正PE且正增长时计算，<=1.2性价比优异）', defaultOp: '<=', suggestedValue: 1.2 },
  { field: 'fcf_yield_pct', label: '自由现金流收益率', group: 'valuation', unit: '%', description: '自由现金流 FCF / 隐含总市值 * 100', defaultOp: '>=', suggestedValue: 3.5 },
  { field: 'dividend_payout_yield_pct', label: '分红偿息现金率', group: 'valuation', unit: '%', description: '分配股利及偿息支付现金 / 隐含总市值 * 100', defaultOp: '>=', suggestedValue: 2.5 },

  // Profitability
  { field: 'roe', label: '净资产收益率 ROE', group: 'profitability', unit: '%', description: '加权平均净资产收益率 (index_weighted_avg_roe)', defaultOp: '>=', suggestedValue: 15 },
  { field: 'deduct_roe', label: '扣非加权 ROE', group: 'profitability', unit: '%', description: '扣除非经常性损益后的加权ROE', defaultOp: '>=', suggestedValue: 12 },
  { field: 'roa', label: '总资产收益率 ROA', group: 'profitability', unit: '%', description: '总资产净利率 (total_assets_net_ratio)', defaultOp: '>=', suggestedValue: 6 },
  { field: 'gross_margin', label: '销售毛利率', group: 'profitability', unit: '%', description: '主营业务毛利率 (sale_gross_margin)', defaultOp: '>=', suggestedValue: 30 },
  { field: 'net_margin', label: '销售净利率', group: 'profitability', unit: '%', description: '销售净利率 (sale_net_interest_ratio)', defaultOp: '>=', suggestedValue: 10 },
  { field: 'basic_eps', label: '基本每股收益 EPS', group: 'profitability', unit: '元', description: '最新财报基本每股收益', defaultOp: '>', suggestedValue: 0.5 },
  { field: 'rd_ratio_pct', label: '研发费用率', group: 'profitability', unit: '%', description: '研发费用占营业收入比重', defaultOp: '>=', suggestedValue: 5 },
  { field: 'expense_ratio_pct', label: '三费及研发占收比', group: 'profitability', unit: '%', description: '(销售+管理+研发费用) / 营业收入 * 100', defaultOp: '<=', suggestedValue: 25 },
  { field: 'operating_income', label: '最新期营业收入', group: 'profitability', unit: '元', description: '最新财报营业收入（原币元）', defaultOp: '>=', suggestedValue: 1000000000 },
  { field: 'operating_profit', label: '最新期营业利润', group: 'profitability', unit: '元', description: '最新财报营业利润（原币元）', defaultOp: '>', suggestedValue: 100000000 },
  { field: 'parent_holder_net_profit', label: '最新期归母净利润', group: 'profitability', unit: '元', description: '最新财报归母净利润（原币元）', defaultOp: '>', suggestedValue: 100000000 },

  // Growth
  { field: 'revenue_yoy', label: '营收同比增长率', group: 'growth', unit: '%', description: '营业收入同比增长率', defaultOp: '>=', suggestedValue: 12 },
  { field: 'net_profit_yoy', label: '净利润同比增长率', group: 'growth', unit: '%', description: '净利润同比增长率', defaultOp: '>=', suggestedValue: 15 },
  { field: 'operating_profit_yoy', label: '营业利润同比增速', group: 'growth', unit: '%', description: '营业利润同比增长率', defaultOp: '>=', suggestedValue: 15 },
  { field: 'assets_growth_yoy', label: '总资产增长率', group: 'growth', unit: '%', description: '总资产同比增长率', defaultOp: '>', suggestedValue: 5 },

  // Solvency & Operation (All Official Indicators + Balance Sheet Ratios)
  { field: 'debt_to_assets', label: '资产负债率', group: 'solvency', unit: '%', description: '总负债/总资产百分比 (assets_debt_ratio)', defaultOp: '<=', suggestedValue: 55 },
  { field: 'long_term_debt_equity_ratio', label: '长期负债权益比', group: 'solvency', unit: '%', description: '官方五维指标 long_term_debt_equity_ratio', defaultOp: '<=', suggestedValue: 35 },
  { field: 'current_ratio', label: '流动比率', group: 'solvency', unit: '倍', description: '流动资产/流动负债', defaultOp: '>=', suggestedValue: 1.5 },
  { field: 'quick_ratio', label: '速动比率', group: 'solvency', unit: '倍', description: '速动资产/流动负债', defaultOp: '>=', suggestedValue: 1.0 },
  { field: 'cash_ratio', label: '现金比率', group: 'solvency', unit: '%', description: '现金及等价物/流动负债百分比', defaultOp: '>=', suggestedValue: 50 },
  { field: 'earned_interest_multiple', label: '已获利息倍数', group: 'solvency', unit: '倍', description: '息税前利润/利息费用倍数 (earned_interest_multiple)', defaultOp: '>=', suggestedValue: 5 },
  { field: 'asset_turnover', label: '总资产周转率', group: 'solvency', unit: '次', description: '营业收入/平均总资产 (total_assets_turnover_ratio)', defaultOp: '>=', suggestedValue: 0.5 },
  { field: 'current_asset_turnover', label: '流动资产周转率', group: 'solvency', unit: '次', description: '官方五维指标 current_assets_turnover_ratio', defaultOp: '>=', suggestedValue: 1.0 },
  { field: 'inventory_turnover', label: '存货周转率', group: 'solvency', unit: '次', description: '官方五维指标 inventory_turnover_ratio', defaultOp: '>=', suggestedValue: 3.0 },
  { field: 'ar_turnover', label: '应收账款周转率', group: 'solvency', unit: '次', description: '官方五维指标 receive_account_turnover_ratio', defaultOp: '>=', suggestedValue: 5.0 },
  { field: 'assets_total', label: '总资产规模', group: 'solvency', unit: '元', description: '最新资产负债表资产总计', defaultOp: '>=', suggestedValue: 5000000000 },
  { field: 'holder_equity_total', label: '归母/股东净资产', group: 'solvency', unit: '元', description: '最新资产负债表股东权益合计', defaultOp: '>=', suggestedValue: 2000000000 },

  // Cashflow & Forensic Quality
  { field: 'net_profit_cash_content', label: '净利润现金含量', group: 'cashflow', unit: '%', description: '经营现金流净额/净利润百分比 (>=80%含金量优秀)', defaultOp: '>=', suggestedValue: 85 },
  { field: 'ocf_to_revenue', label: '销售现金比率', group: 'cashflow', unit: '%', description: '经营现金流净额/营业收入百分比', defaultOp: '>=', suggestedValue: 12 },
  { field: 'ocf_yoy', label: '经营现金流同比增速', group: 'cashflow', unit: '%', description: '经营现金流量净额同比增长率', defaultOp: '>', suggestedValue: 10 },
  { field: 'cash_operating_index', label: '现金营运指数', group: 'cashflow', unit: '倍', description: '官方五维指标 cash_operating_index', defaultOp: '>=', suggestedValue: 0.9 },
  { field: 'cash_meet_invest_ratio', label: '现金满足投资比率', group: 'cashflow', unit: '%', description: '官方五维指标 cash_meet_invest_ratio', defaultOp: '>=', suggestedValue: 80 },
  { field: 'act_cash_flow_net', label: '经营现金流量净额', group: 'cashflow', unit: '元', description: '最新期经营活动现金流净额', defaultOp: '>', suggestedValue: 100000000 },
  { field: 'fcf', label: '自由现金流 (FCF)', group: 'cashflow', unit: '元', description: '经营现金流净额 - 资本开支 (pay_fixed_assets_etc_cash)', defaultOp: '>', suggestedValue: 50000000 },
  { field: 'cash_to_assets_pct', label: '货币资金占总资产比', group: 'cashflow', unit: '%', description: '货币资金 / 资产总计 * 100', defaultOp: '>=', suggestedValue: 15 },
  { field: 'ar_to_revenue_pct', label: '应收账款占营收比', group: 'cashflow', unit: '%', description: '应收账款 / 营业收入 * 100（过高警惕赊销虚增收入）', defaultOp: '<=', suggestedValue: 30 },

  // Public Call Auction, Limit-Up Pool, Dragon-Tiger List & Hot Rank
  { field: 'auction_price', label: '集合竞价价格', group: 'special', unit: '元', description: '公开集合竞价快照匹配价格', defaultOp: '>', suggestedValue: 5 },
  { field: 'auction_pct', label: '集合竞价涨跌幅', group: 'special', unit: '%', description: '公开集合竞价涨跌幅百分比', defaultOp: '>', suggestedValue: 1 },
  { field: 'auction_amount', label: '集合竞价成交额', group: 'special', unit: '元', description: '9:25集合竞价成交金额（元）', defaultOp: '>=', suggestedValue: 10000000 },
  { field: 'auction_volume_ratio', label: '集合竞价量比', group: 'special', unit: '倍', description: '公开集合竞价快照量比', defaultOp: '>=', suggestedValue: 1.5 },
  { field: 'auction_yesterday_ratio_pct', label: '竞价量占昨量比', group: 'special', unit: '%', description: '集合竞价成交量占昨日全天成交量百分比', defaultOp: '>=', suggestedValue: 5 },
  { field: 'auction_unmatched', label: '竞价未匹配量', group: 'special', unit: '股', description: '9:25集合竞价未匹配委托量', defaultOp: '>', suggestedValue: 0 },
  { field: 'is_limit_up', label: '今日涨停标记', group: 'special', unit: '', description: '位于涨停股票池为 1，否则为 0', defaultOp: '==', suggestedValue: 1 },
  { field: 'is_limit_break', label: '今日炸板标记', group: 'special', unit: '', description: '位于炸板股票池为 1，否则为 0', defaultOp: '==', suggestedValue: 0 },
  { field: 'is_limit_down', label: '今日跌停标记', group: 'special', unit: '', description: '位于跌停股票池为 1，否则为 0', defaultOp: '==', suggestedValue: 0 },
  { field: 'limit_up_days', label: '连板高度天数', group: 'special', unit: '板', description: '涨停股票池连板计数 continue_day_cnt（非涨停为 0）', defaultOp: '>=', suggestedValue: 1 },
  { field: 'seal_money', label: '涨停封单额', group: 'special', unit: '元', description: '涨停池当前封单金额（元）', defaultOp: '>=', suggestedValue: 50000000 },
  { field: 'limit_open_times', label: '炸板开板次数', group: 'special', unit: '次', description: '炸板股票池开板次数 open_times', defaultOp: '<=', suggestedValue: 1 },
  { field: 'lhb_net_value', label: '龙虎榜净买额', group: 'special', unit: '元', description: '最新一期公开龙虎榜买卖席位净买入额（元）', defaultOp: '>', suggestedValue: 30000000 },
  { field: 'lhb_net_rate_pct', label: '龙虎榜净买占比', group: 'special', unit: '%', description: '龙虎榜净买额占总成交额百分比', defaultOp: '>', suggestedValue: 5 },
  { field: 'org_net_value', label: '龙虎榜机构净买额', group: 'special', unit: '元', description: '公开龙虎榜机构专用席位合计净买入额（元）', defaultOp: '>', suggestedValue: 20000000 },
  { field: 'hot_money_net_value', label: '龙虎榜游资净买额', group: 'special', unit: '元', description: '公开龙虎榜知名游资合计净买入额（元）', defaultOp: '>', suggestedValue: 20000000 },
  { field: 'hot_rank', label: '同花顺热股排名', group: 'special', unit: '名', description: '同花顺公开A股热股榜排名（数值越小热度越高，1~100）', defaultOp: '<=', suggestedValue: 50 },
  { field: 'hot_rank_change', label: '热股排名升降', group: 'special', unit: '名', description: '热榜排名变化（正数代表排名上升）', defaultOp: '>', suggestedValue: 0 },
  { field: 'skyrocket_rank', label: '热度飙升榜排名', group: 'special', unit: '名', description: '同花顺热度飙升榜排名（1~100）', defaultOp: '<=', suggestedValue: 30 },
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
    description: '筛选高ROE (>=14%)、高毛利率 (>=28%)、估值合理 (0 < PE <= 28) 且经营现金流含金量充沛的优质公司，按ROE与盈利收益率 E/P 综合打分。',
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
      scoreFormula: '40 * rank_pct(roe) + 30 * rank_pct(ep_yield_pct) + 15 * rank_pct(gross_margin) + 15 * rank_pct(net_profit_cash_content)',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-vwap-volume-flow',
    name: 'VWAP 机构成本支撑与量价资金共振',
    description: '利用收盘价 close 站稳 20 日滚动 VWAP 机构成本线、当日 close >= vwap、蔡金资金流 CMF(20) > 0 且 RSI(14) 处于多头舒适区，叠加同行业 ROE 分位优选。',
    category: 'momentum',
    builtIn: true,
    updatedAt: 1735430400000,
    request: {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 'v1', enabled: true, field: 'close', operator: '>', valueType: 'field', value: 0, compareField: 'vwap_20d' },
        { id: 'v2', enabled: true, field: 'rsi_14', operator: 'between', valueType: 'number', value: 45, value2: 80 },
        { id: 'v3', enabled: true, field: 'cmf_20d', operator: '>', valueType: 'number', value: -0.05 },
      ],
      filterFormula: 'close >= vwap * 0.995 and turnover_ma20 >= 1e8',
      scoreFormula: '30 * rank_pct(cmf_20d) + 25 * rank_pct(mfi_14) + 25 * rank_pct(vwap20_bias_pct) + 20 * ind_rank_pct(roe)',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-garp-growth',
    name: 'GARP 业绩加速合理估值模型',
    description: '兼顾成长性与估值安全边际：营收同比 >= 12%、净利同比 >= 15%、ROE >= 12%，且 PEG <= 1.8。',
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
      filterFormula: 'peg_ratio <= 1.8',
      scoreFormula: '35 * rank_pct(net_profit_yoy) + 25 * rank_pct(revenue_yoy) + 20 * rank_pct(roe) + 20 * (1 - rank_pct(peg_ratio))',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-trend-breakout',
    name: '均线多头与行业超额阿尔法共振',
    description: '纯技术与行业相对强弱结合：close > MA20 > MA60 多头排列、相对所属行业跑出正超额收益且近60日回撤可控。',
    category: 'momentum',
    builtIn: true,
    updatedAt: 1735430400000,
    request: {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 'm1', enabled: true, field: 'close', operator: '>', valueType: 'field', value: 0, compareField: 'ma20' },
        { id: 'm2', enabled: true, field: 'ma20', operator: '>', valueType: 'field', value: 0, compareField: 'ma60' },
        { id: 'm3', enabled: true, field: 'ret_20d', operator: '>', valueType: 'number', value: 2 },
      ],
      filterFormula: 'ma5 >= ma20 and coalesce(max_drawdown_60d_pct, 15) <= 28',
      scoreFormula: '35 * rank_pct(ret_20d) + 25 * rank_pct(sharpe_60d) + 20 * rank_pct(vol_ratio_5d) + 20 * rank_pct(high_52w_pct)',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-cashflow-shield',
    name: '真金白银自由现金流排雷模型',
    description: '严苛三表与现金流审计：净利现金含量 >= 95%、自由现金流 FCF > 0、低应收账款占收比且资产负债率 <= 55%。',
    category: 'quality',
    builtIn: true,
    updatedAt: 1735430400000,
    request: {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 'q1', enabled: true, field: 'net_profit_cash_content', operator: '>=', valueType: 'number', value: 95 },
        { id: 'q2', enabled: true, field: 'ocf_to_revenue', operator: '>=', valueType: 'number', value: 15 },
        { id: 'q3', enabled: true, field: 'debt_to_assets', operator: '<=', valueType: 'number', value: 55 },
        { id: 'q4', enabled: true, field: 'roe', operator: '>=', valueType: 'number', value: 10 },
      ],
      filterFormula: 'current_ratio >= 1.2 and coalesce(fcf, 1) > 0 and coalesce(ar_to_revenue_pct, 10) <= 35',
      scoreFormula: '30 * rank_pct(fcf_yield_pct) + 30 * rank_pct(net_profit_cash_content) + 20 * rank_pct(ocf_to_revenue) + 20 * (1 - rank_pct(debt_to_assets))',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-auction-special-active',
    name: '早盘竞价异动与换手热度活跃模型',
    description: '结合公开集合竞价快照、真实换手率与龙虎榜/热榜情绪因子，捕捉早盘竞价高开且量比放大的活跃标的。',
    category: 'momentum',
    builtIn: true,
    updatedAt: 1735430400000,
    request: {
      mode: 'hybrid',
      logic: 'AND',
      conditions: [
        { id: 'a1', enabled: true, field: 'turnover_rate_pct', operator: '>=', valueType: 'number', value: 0.8 },
        { id: 'a2', enabled: true, field: 'close', operator: '>=', valueType: 'field', value: 0, compareField: 'vwap' },
      ],
      filterFormula: 'coalesce(auction_pct, price_change_ratio_pct) > -1 and coalesce(is_limit_down, 0) == 0',
      scoreFormula: '30 * rank_pct(coalesce(auction_volume_ratio, vol_ratio_5d)) + 25 * rank_pct(turnover_rate_pct) + 25 * rank_pct(coalesce(org_net_value, 0)) + 20 * rank_pct(close_position_pct)',
      sortBy: 'model_score',
      sortOrder: 'DESC',
      limit: 100,
    },
  },
  {
    id: 'builtin-tech-rd-leader',
    name: '高研发高毛利硬科技龙头模型',
    description: '聚焦科技与高端制造：研发费用率 >= 6%、毛利率 >= 35%、营收正向增长且负债结构稳健。',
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
