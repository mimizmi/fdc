---
name: growth-momentum-resonance
title: 业绩加速与量价共振选股
description: 结合 GARP 业绩高增长（营收/净利同比双增、合理 PEG）与技术面多头趋势（站上均线、20日动量突破）捕捉主升浪景气标的。
tags: [成长股, GARP, 量价共振, 均线突破, 动量]
slashCommand: /growth-momentum
---

# 业绩加速与量价共振选股 (Growth & Momentum Resonance)

当用户寻找**高景气成长股、业绩超预期且右侧技术形态走强（基本面+技术面戴维斯双击）**的标的时，执行以下流程：

## 第一步：基本面成长 + 右侧趋势联合初筛
调用 `run_math_screener` 工具执行复合条件筛选：
- 核心过滤条件：`revenue_yoy >= 12 and net_profit_yoy >= 15 and last_price > ma20 and coalesce(pe_ttm, 30) > 0`
- 复合评分公式：`35 * rank_pct(net_profit_yoy) + 25 * rank_pct(revenue_yoy) + 25 * rank_pct(ret_20d) + 15 * rank_pct(coalesce(rd_ratio_pct, 0))`
- 若用户指定了特定偏好（如硬科技高研发、低 PEG），在 `filterFormula` 中加入 `(pe_ttm / max(net_profit_yoy, 1)) <= 2.0` 或 `rd_ratio_pct >= 5`。

## 第二步：核验成长质量与近期量价位置
对候选股调用 `inspect_stock_financials` 核查：
1. 营业利润增速与净利润增速是否同步（排除靠变卖资产或补贴带来的假增长）；
2. 当前股价相对 `MA20` 乖离率 (`ma20_bias_pct`) 是否过大（若乖离率 > 18%，在风险提示中注明追高回调风险）。

## 第三步：生成可联动研究的选股交付单
调用 `publish_screening_result` 输出精选池，标注每只股票的成长驱动标签（如「高研发+右侧突破」「低PEG业绩加速」），方便用户一键点击查看 K 线与多期利润表。
