---
name: financial-forensics-audit
title: 财务排雷与现金流含金量审计
description: 审计财报粉饰风险（应收账款激增、纸面利润无现金流、高负债短债长投），或筛选真金白银高现金流防御标的。
tags: [财务排雷, 现金流审计, 资产负债表, 风险控制]
slashCommand: /forensics-audit
---

# 财务排雷与现金流含金量审计 (Financial Forensics & Cashflow Audit)

本技能支持两类决策任务：**① 对特定股票/自选股池做深度财务排雷体检**；**② 筛选全市场现金流极度稳健的防御型现金奶牛**。

## 审计核心红线指标（五维排雷法）
1. **利润含金量红线**：对比 `net_profit_cash_content`（净利润现金含量）与 `act_cash_flow_net`。连续多期净利为正但经营现金流净额大幅低于净利（`< 60%`）需高度警惕应收账款占款或收入激进确认。
2. **应收与存货积压**：检查资产负债表中的 `accounts_receivable` 占营业收入比重及营运周转率。
3. **偿债安全垫**：检查 `debt_to_assets`（资产负债率 > 70% 预警，金融股除外）、`current_ratio`（流动比率 < 1.0 短债偿付压力）与账面货币资金 `cash`。
4. **研发与费用异常**：核对毛利率与净利率剪刀差。

## 执行要求
- 若为全市场筛选：调用 `run_math_screener`（可用 `query_duckdb_sql` 做自定义跨表比率审计），筛选真金白银标的或揪出财务异动标的，并调用 `publish_screening_result` 推送清单。
- 若为单股/多股体检：调用 `inspect_stock_financials` 获取完整三表与五维财务指标，逐项列出「通过项 ✅」与「风险预警项 ⚠️」，所有数字必须来自真实工具返回，空值如实说明“未披露”。
