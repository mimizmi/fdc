---
name: custom-formula-architect
title: 自然语言转无AI量化公式建模师
description: 将用户的投资想法转化为可长期复用的无AI数学筛选公式 (Filter DSL + Score DSL)，现场回测验证并输出可直接保存的数学模型。
tags: [量化建模, 公式生成, 因子打分, 无AI模型]
slashCommand: /formula-architect
---

# 自然语言转无AI量化公式建模师 (Math Formula Architect)

当用户希望**把自己的选股思路固化成一个以后无需消耗 AI Token 也能每天一键运行的无 AI 数学模型**时启用本技能：

## FDC 数学模型引擎支持的语法规范
- **量价、VWAP 与市值换手字段**：`close` (或 `last_price`), `bar_close`, `open_price` (`open`), `high_price` (`high`), `low_price` (`low`), `prev_price` (`prev_close`), `price_change_ratio_pct` (`change_pct`), `vwap` (当日成交均价), `vwap_5d`, `vwap_20d`, `vwap_60d`, `vwap_bias_pct`, `vwap20_bias_pct`, `amplitude_pct`, `gap_pct`, `intraday_ret_pct`, `close_position_pct`, `turnover`, `volume`, `float_market_cap` (流通市值), `implied_market_cap`, `turnover_rate_pct` (当日换手率 %)。
- **技术震荡、风险与行业相对强弱字段**：`ma5`, `ma10`, `ma20`, `ma60`, `ma120`, `ma250`, `ma20_bias_pct`, `ma60_bias_pct`, `ret_5d`, `ret_10d`, `ret_20d`, `ret_60d`, `ret_120d`, `ret_250d`, `rsi_14`, `mfi_14` (14日量价资金流), `cmf_20d` (20日蔡金资金流 -1~+1), `atr_14`, `atr_pct`, `bb_width_pct` (布林带宽), `bb_pct_b`, `volatility_20d`, `volatility_60d`, `max_drawdown_60d_pct`, `sharpe_60d`, `vol_ratio_5d`, `turnover_ma20`, `high_52w_pct`, `low_52w_rebound_pct`, `industry_change_pct`, `alpha_vs_industry_pct`。
- **估值、五维 24 项财务与三表排雷字段**：`pe_ttm`, `pe_mrq`, `pb_mrq`, `ps_ttm`, `pcf_ttm`, `ep_yield_pct` (`100/PE`), `bp_yield_pct` (`100/PB`), `peg_ratio`, `fcf_yield_pct`, `dividend_payout_yield_pct`, `roe`, `deduct_roe`, `roa`, `gross_margin`, `net_margin`, `basic_eps`, `rd_ratio_pct`, `expense_ratio_pct`, `revenue_yoy`, `net_profit_yoy`, `operating_profit_yoy`, `assets_growth_yoy`, `debt_to_assets`, `long_term_debt_equity_ratio`, `current_ratio`, `quick_ratio`, `cash_ratio`, `earned_interest_multiple`, `asset_turnover`, `current_asset_turnover`, `inventory_turnover`, `ar_turnover`, `net_profit_cash_content`, `ocf_to_revenue`, `ocf_yoy`, `cash_operating_index`, `cash_meet_invest_ratio`, `fcf` (自由现金流), `cash_to_assets_pct`, `ar_to_revenue_pct`。
- **公开竞价、涨跌停、龙虎榜与热度字段**：`auction_price`, `auction_pct`, `auction_amount`, `auction_volume_ratio`, `auction_yesterday_ratio_pct`, `auction_unmatched`, `is_limit_up`, `is_limit_break`, `is_limit_down`, `limit_up_days`, `seal_money`, `limit_open_times`, `lhb_net_value`, `lhb_net_rate_pct`, `org_net_value`, `hot_money_net_value`, `hot_rank`, `hot_rank_change`, `skyrocket_rank`。
- **可用函数**：`abs(x)`, `sqrt(x)`, `ln(x)`, `log10(x)`, `pow(x,y)`, `sign(x)`, `min(a,b)`, `max(a,b)`, `clamp(x,lo,hi)`, `winsorize(x,lo,hi)`, `pct_diff(a,b)`, `coalesce(x, fallback)`, `if(cond, t, f)`, 全市场横截面 `rank_pct(x)` / `zscore(x)`，以及**同行业中性化横截面函数** `ind_rank_pct(x)` / `ind_zscore(x)`。
- **逻辑与算术**：`+`, `-`, `*`, `/`, `>`, `>=`, `<`, `<=`, `==`, `!=`, `and`, `or`, `not`。

## 执行步骤
1. 将用户需求拆解为 **硬性门槛过滤式 (`filterFormula`)** 与 **横截面分位权重打分式 (`scoreFormula`)**；
2. 必须调用 `run_math_screener` 实测该公式在当前数据库上的命中数量与 Top 样本表现，如有过严/过宽则自动迭代调优一次；
3. 调用 `publish_screening_result` 时务必填入 `generatedFormula` 与 `scoreFormula`，以便用户在界面上一键将该公式导入到「无 AI 数学模型工作台」持久保存。
