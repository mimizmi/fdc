---
name: dupont-deep-dive
title: 个股杜邦拆解与三表深度研究
description: 对单只或多只目标股票进行杜邦 ROE 三因子拆解（净利率 × 总资产周转率 × 权益乘数）、估值分位与多期三表趋势研判。
tags: [个股深研, 杜邦分析, 三大报表, 估值诊断]
slashCommand: /dupont-dive
---

# 个股杜邦拆解与三表深度研究 (DuPont & 3-Statement Deep Dive)

当用户针对某只具体股票（或对比 2~3 只同行业公司）发起深度基本面研究时执行：

## 分析框架
1. **实时获取/补齐数据**：先调用 `inspect_stock_financials` 查看本地行情、估值与三表数据；若本地尚无该股最新数据且同花顺账号池可用，可调用 `sync_live_stock_data` 即时从同花顺官方 API 补齐最新行情、估值与财报。
2. **杜邦 ROE 商业模式定性**：
   - **高净利率驱动型（茅台模式）**：`net_margin` 极高，品牌或技术壁垒极强；
   - **高周转驱动型（零售/制造效率模式）**：`asset_turnover` 高，运营供应链卓越；
   - **高杠杆驱动型（金融/重资产模式）**：`debt_to_assets` 高，需重点审视资产质量与现金流。
3. **三表勾稽与资本开支（自由现金流视角）**：
   - 计算近似自由现金流：`经营现金流净额 (act_cash_flow_net) - 资本开支 (pay_fixed_assets_etc_cash)`，并观察分红偿息力度 (`pay_dividends_profits_interest_cash`)。
4. **估值与量价位置总结**：结合 `PE-TTM`、`PB-MRQ`、均线排列与 20/60 日走势给出客观的多空研究结论与跟踪锚点。
