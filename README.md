# FDC · 扶摇金融决策工作台 (Financial Decision Console)

基于 **同花顺官方金融数据服务 ([Hithink-Tech-Org/Financial-API](https://github.com/Hithink-Tech-Org/Financial-API))** 与 **[DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness)** 设计理念与视觉语言构建的本地化金融数据采集、整理与双模股票研究筛选桌面工作台。

## 核心特性（Phase 1 雏形）

1. **DeepSeek Harness 风格双主题工作台**
   - 复刻 `deepseek-harness` (`--dsw-*` Bluish Neutral 蓝灰中性色阶 + DeepSeek 品牌蓝 + A股红涨绿跌 `tabular-nums` 等宽数字对齐)，支持暗色/明亮主题一键切换。
   - 主表与右侧 **个股深研穿透面板** 实时联动：内置 TradingView `lightweight-charts` 日 K 线 + 成交量 + MA5/20/60 均线，以及 **五维 24 项官方财务能力指标**、**多期合并利润表 / 资产负债表 / 现金流量表**。
2. **同花顺官方 API 多账号并发调度池**
   - Windows DPAPI (`safeStorage`) 本地加密保存多个同花顺扶摇 `X-api-key`。
   - **独立会话免串号扫码后台**：每个账号槽拥有独立的 Chromium `persist:ths-account-<id>` Cookie 隔离空间，支持同时扫码登录多个同花顺账号打开 `https://fuyao.aicubes.cn/admin/` 签发管理 Key。
   - **令牌桶 QPS + 429 自动故障转移**：精准识别官方 `code=4001` 的 `rate_limited`（秒级退避冷却并切号重试）与 `daily_limited`（自动熔断至次日 `00:00 Asia/Shanghai`），并结合官方 **Market Dumps Parquet** 3 步极速构建全市场十年日 K 数仓。
3. **双模股票筛选引擎**
   - **模式一：无 AI 数学模型筛选**：可视化多因子条件树 + 安全向量化数学公式编译器（支持 `rank_pct(x)`、`zscore(x)` 横截面多因子打分与算术逻辑组合）+ DuckDB 只读 SQL 专家模式，内置 5 套经典量化价值/成长/动量/现金流排雷预设模型。
   - **模式二：DSH 插件 & 渐进式 Skills AI 辅助筛选**：
     - 默认支持 **DeepSeek 官方 API**（`https://api.deepseek.com`，原生支持 `deepseek-chat` 与 `deepseek-reasoner` 深度思考流式展示与多轮工具调用）。
     - `Everything is a Plugin` 微内核插件架构 + 文件系统 `skills/<name>/SKILL.md` 渐进式加载体系（支持 `/value-moat`、`/growth-momentum`、`/forensics-audit`、`/dupont-dive`、`/formula-architect` 及界面内可视化新建编辑 `SKILL.md`），AI 调用确定性因子引擎取数后输出可交互选股交付卡，并支持**一键固化为无 AI 数学公式模型**。
4. **GitHub Releases 自动更新分发**
   - 内置 `electron-updater` 自动检测 `mimizmi/fdc` 最新 GitHub Release，支持客户端内检查更新、下载进度展示与一键重启安装，配齐 `.github/workflows/release.yml` 与 `release.ps1` 一键本地/云端发版流水线。

## 本地开发与启动

```powershell
# 安装依赖
pnpm install

# 类型检查与自动化引擎测试
pnpm typecheck
pnpm test:headless

# 构建并启动桌面客户端
pnpm start
```

## 发布新版本与触发自动更新

```powershell
# 方式 A：推送 Tag 触发 GitHub Actions 云端打包并自动发布 GitHub Release（推荐）
.\release.ps1 -Version 0.1.0 -Cloud -Notes "首个正式雏形版发布"

# 方式 B：本机打包 NSIS 安装包并通过 gh 上传 Release
.\release.ps1 -Bump patch -Notes "日常功能迭代"
```
