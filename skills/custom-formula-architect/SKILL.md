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
- **可用字段**：`last_price`, `price_change_ratio_pct`, `turnover`, `volume`, `ma5`, `ma10`, `ma20`, `ma60`, `ma20_bias_pct`, `ret_5d`, `ret_20d`, `ret_60d`, `volatility_20d`, `vol_ratio_5d`, `high_52w_pct`, `pe_ttm`, `pe_mrq`, `pb_mrq`, `ps_ttm`, `pcf_ttm`, `roe`, `deduct_roe`, `roa`, `gross_margin`, `net_margin`, `revenue_yoy`, `net_profit_yoy`, `operating_profit_yoy`, `debt_to_assets`, `current_ratio`, `quick_ratio`, `asset_turnover`, `net_profit_cash_content`, `ocf_to_revenue`, `ocf_yoy`, `rd_ratio_pct`, `basic_eps`。
- **可用函数**：`abs(x)`, `sqrt(x)`, `ln(x)`, `log10(x)`, `min(a,b)`, `max(a,b)`, `clamp(x,lo,hi)`, `coalesce(x, fallback)`, `zscore(x)`, `rank_pct(x)`（全市场 0~1 分位排名）。
- **逻辑与算术**：`+`, `-`, `*`, `/`, `>`, `>=`, `<`, `<=`, `==`, `!=`, `and`, `or`, `not`。

## 执行步骤
1. 将用户需求拆解为 **硬性门槛过滤式 (`filterFormula`)** 与 **横截面分位权重打分式 (`scoreFormula`)**；
2. 必须调用 `run_math_screener` 实测该公式在当前数据库上的命中数量与 Top 样本表现，如有过严/过宽则自动迭代调优一次；
3. 调用 `publish_screening_result` 时务必填入 `generatedFormula` 字段（格式：`过滤式 | 打分式`），以便用户在界面上一键将该公式导入到「无 AI 数学模型工作台」持久保存！
