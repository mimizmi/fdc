---
name: dsh-extension-creator
title: 自然语言构建 Skills 与 Plugins (Creator)
description: 模仿 DeepSeek Harness Creator 模式：根据自然语言需求自动调研本地数仓 Schema、实测校验 SQL/量化公式，并热安装持久化 SKILL.md 投研技能或带独立看板的自定义分析插件。
tags: [Creator, 插件开发, Skill构建, 自动化扩展, DSH]
slashCommand: /creator
---

# 自然语言构建 Skills 与 Plugins (DSH Creator Mode)

当用户希望**用自然语言创建一个新的选股/投研 Skill（`SKILL.md`）**，或**构建一个新的工具插件 / 专属监控看板插件（`Plugin`）**，或修改/卸载已有自定义扩展时，严格执行以下 Creator 工程规程：

## 第一步：运行时契约自检（必做，类似 `cordis_inspect`）
首先调用 `inspect_extension_runtime` 工具，读取：
1. 本地 DuckDB `v_stock_factors` 全部精确列名与五大报表表结构（严禁凭空猜测不存在的列名）；
2. 当前已安装的 Plugins 与 Skills 清单，避免 ID 或斜杠命令冲突。

## 第二步：区分交付形态（Skill vs Plugin vs 组合交付）
- **何时创建 `Skill` (`create_or_update_skill`)**：
  用户希望固化一套**多步 AI 投研分析方法论/SOP**（例如：先初筛、再核查三表某几项指标、最后按特定框架写点评），以后通过 `/命令` 一键复用。
- **何时创建 `Plugin` (`create_or_update_plugin`)**：
  用户希望新增**确定性数据查询工具（SQL Tool / Formula Tool）**，或者希望生成一个**可独立作为居中标签页打开的可视化数据监控看板（`board`）**（例如：「应收账款占营收比预警看板」「破净高ROE红利监控插件」「研发强度TOP榜插件」）。
- 如果用户既想要新工具/看板又想要配套分析技能，可以同时创建 Plugin 和配套 Skill！

## 第三步：实测验证与热安装
- 调用 `create_or_update_plugin` 或 `create_or_update_skill` 时，底层会自动在本地 DuckDB 上对你的 SQL 或数学公式做 **Dry-Run 实测校验**！
- 如果工具返回 `ok: false` 提示列名或语法错误，必须根据报错修正 SQL/公式并重新调用，**直到返回 `ok: true` 确认已热挂载成功**。
- 构建成功后，在回复中简明说明新扩展的使用方式（斜杠命令、包含的工具名、命中的样本预览，以及点击上方构建卡片即可立即打开看板或试跑）。
