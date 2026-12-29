---
name: value-moat-screener
title: 护城河与安全边际价值选股
description: 基于巴菲特护城河（高ROE/高毛利/真现金流）与格雷厄姆安全边际（低PE/合理PB/低负债）筛选并深度对比核心价值股。
tags: [价值投资, 护城河, 低估值, ROE, 现金流]
slashCommand: /value-moat
---

# 护城河与安全边际价值选股 (Value & Moat Screener)

当用户希望寻找**低估值白马、高护城河优质龙头、长线安全边际标的**时，严格遵循本执行规程：

## 第一步：使用确定性数学筛选器做全市场初筛
不要凭记忆猜测股票指标！必须调用 `run_math_screener` 工具对本地 DuckDB 全市场截面数据进行精确量化初筛：
- 建议过滤条件：`pe_ttm > 0 and pe_ttm <= 28 and roe >= 14 and gross_margin >= 25 and debt_to_assets <= 65`
- 建议综合打分表达式：`40 * rank_pct(roe) + 30 * (1 - rank_pct(pe_ttm)) + 15 * rank_pct(gross_margin) + 15 * rank_pct(coalesce(net_profit_cash_content, 80))`
- 若初筛命中过少（< 3 只），可适度放宽 `pe_ttm <= 35` 或 `roe >= 12` 再运行一次。

## 第二步：调取重点候选标的的多期财务与现金流细节
从初筛 Top 5~8 只标的中，调用 `inspect_stock_financials` 检查其：
1. **盈利可持续性**：扣非加权 ROE (`deduct_roe`) 与毛利率是否稳定，有无大额非经常性损益粉饰；
2. **现金流含金量**：经营现金流净额 (`act_cash_flow_net`) 与净利润现金含量 (`net_profit_cash_content`) 是否匹配利润规模；
3. **资产负债健康度**：现金储备 (`cash`) 与总负债结构。

## 第三步：输出结构化选股交付卡片
必须调用 `publish_screening_result` 工具将最终精选的股票列表推送为可交互决策卡片（包含每只股票的核心逻辑 `thesis`、风险提示 `riskNote` 与置信度 `conviction`），随后在正文中给出简明扼要的横向对比总结。
