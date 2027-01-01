---
name: automation-workflow-architect
title: 自然语言构建多步骤自动化任务流水线
description: 将用户的日常盘前/盘中/盘后盯盘、数据同步、多模型交并补选股、二次排雷过滤、AI复核及报表导出需求，一键编排并实测落地为灵活的多步骤定时自动化流水线。
tags: [自动化流水线, 定时任务, 多步漏斗, 交并补编排, 自然语言构建]
slashCommand: /automation-architect
---

# 自然语言构建多步骤自动化任务流水线 (Multi-Step Automation Architect)

当用户希望**用自然语言创建、修改或编排一套定时或手动一键运行的多步骤投研自动化流水线**（例如盘前 09:26 竞价监控、盘中定时巡检、收盘 15:35 同步日 K -> 多模型交集/差集 -> 财务排雷 -> AI 技能点评 -> 更新自选/导出 CSV 报表）时启用本技能。

## 核心编排工程规程（严格按三步执行）

### 第一步：自检当前可用的模型、技能、工作区与步骤契约（必调）
首先调用 `inspect_automation_capabilities` 工具，获取：
1. 当前已保存的所有**无 AI 数学模型 ID 与名称**（`mathModels`），以便在 `math_model` 或 `multi_model_set`（交集 `intersect` / 并集 `union` / 差集 `difference` / 补集 `complement` / K-of-N 投票 `at_least_k`）步骤中准确引用真实 `modelId`；
2. 当前已安装的**投研 Skills 斜杠命令**（`skills`）与**本地挂载工作区 ID**（`workspaces`）；
3. 本地数仓 `v_stock_factors` 支持的字段字典及已存在的自动化任务列表。

### 第二步：设计灵活的多步骤漏斗流水线 (`steps[]`)
流水线支持 **8 种原子步骤**，且上一步产出的候选股票池（`thscodes`）会自动传递给下一步作为 `inputScope: "previous_pool"` 实现多级漏斗精筛：
1. `ths_sync`（数据采集同步）：
   - `syncKind` 可选：`auto_kline_sync`（推荐：智能日K+复权同步）、`snapshots`（实时行情+估值+竞价流通市值）、`auction_snapshot`（早盘竞价专项）、`special_market_data`（涨跌停池/龙虎榜/同花顺热榜/异动）、`ths_indices_sectors`（行业概念指数）、`financials_batch`（批量三表与五维指标）、或 **`single_stock_deep_pool`**（仅对上一步筛出的候选股池逐只深度补齐最新三表与机构龙虎榜！）。
2. `math_model`（单模型或内联公式筛选）：
   - 可绑定已有 `mathModelId`，也可直接写内联 `filterFormula` + `scoreFormula`（或两者叠加），支持 `inputScope: "full_market" | "watchlist" | "previous_pool"` 与 `topN` 截断。
3. `multi_model_set`（多模型交并补集合运算）：
   - `setOperator` 支持 `intersect`（交集共振 `A ∩ B`）、`union`（并集 `A ∪ B`）、`difference`（差集排他 `主模型 A - 排除集 B`，非常适合“成长模型 减去 财务暴雷黑名单模型”）、`complement`（补集）、`symmetric_diff`、`at_least_k`（例如 3 个模型至少命中 2 个）。
4. `duckdb_sql`（自定义跨表只读 SQL 提取）：
   - 直接跨 `v_stock_factors`、`dragon_tiger_latest`、`limit_pool_daily`、`income_statements` 等表做复杂聚合提取候选池。
5. `pool_filter`（候选池二次加工与排雷截断）：
   - 对上一步结果用 `filterFormula` 二次排雷、按 `scoreFormula` / `sortBy` 重新排序并截取 `topN`。
6. `ai_skill_research`（AI 技能深度复核）：
   - 将前置确定性漏斗筛出的精华候选池（建议 `topN` 控制在 5~12 只以兼顾深度与速度）传入指定 `skillCommand`（如 `/forensics-audit`、`/dupont-dive`、`/value-moat`）及定制 `prompt`，自动生成研报会话归档至 `targetWorkspaceId`。
7. `watchlist_update`（自选股池自动维护）：
   - `watchlistOp` 支持 `add`（增量并入自选）、`replace`（用今日最新池替换自选）、`remove`（从自选剔除风险股）。
8. `export_archive`（本地文件与会话归档）：
   - 自动向目标工作区 `exports/` 目录输出带时间戳的 `csv`、`markdown` 漏斗投研报告或 `workspace_session`。

漏斗衔接规则：
- 上一步候选池为 0 只时，后续筛选步骤保持 0 只，不会回退到全市场；自选股更新步骤会自动跳过。
- 需要“没选出来就换一套条件”时，给备用的 `math_model` 步骤设置 `when: "if_pool_empty"`，它默认从全市场重新筛选。
- `duckdb_sql` 结果必须包含 `thscode` 列；设置 `inputScope: "previous_pool"` 可只在上一步候选池内查询。
- `pool_filter` 不写 `scoreFormula` 时沿用上一步的综合分排序。

同时根据用户需求配置灵活调度触发器：
- `frequency`: `weekdays`（每个交易日，推荐）、`daily`、`weekly_days`（指定 `daysOfWeek: [1,3,5]`）、`interval_minutes` / `interval_hours`（可配 `onlyTradingHours: true` 限定仅 09:15-15:10 盘中交易时段运行）、或 `manual`（手动一键流水线）。
- `timeOfDay`: 支持单时点如 `"15:35"`，也支持**一日多时点逗号分隔**如 `"09:26, 14:50, 15:35"`！

### 第三步：调用 `create_or_update_automation_task` 实测 Dry-Run 并持久化落盘
- 调用 `create_or_update_automation_task` 时，底层会自动在当前本地 DuckDB 上对流水线中的所有量化公式、集合运算与 SQL 步骤做 **真实数据漏斗试跑校验（Dry-Run）**！
- 若返回 `ok: false` 报错（如字段名拼写错误），立即修正后重试，直到返回 `ok: true`。
- 创建成功后，向用户清晰汇报流水线的触发时间、每一步漏斗实测命中的股票数量与样本，并提示用户可直接在上方卡片点击「立即运行」，或在「自动化任务」标签页编辑每个步骤。定时任务只在应用打开时触发。
