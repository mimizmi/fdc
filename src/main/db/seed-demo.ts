import type { FdcDuckDB } from './duckdb-engine';
import type { KlineBar } from '../../shared/types';

interface DemoStockSeed {
  thscode: string;
  name: string;
  industry: string;
  listDate: string;
  price: number;
  drift: number; // daily drift tendency
  vol: number; // daily volatility
  pe: number;
  pb: number;
  ps: number;
  roe: number;
  grossMargin: number;
  netMargin: number;
  revYoy: number;
  profitYoy: number;
  debtRatio: number;
  cashContent: number;
  rdRatio: number;
  revBillions: number; // annual revenue in CNY billions (亿)
  eps: number;
}

const DEMO_STOCKS: DemoStockSeed[] = [
  { thscode: '600519.SH', name: '贵州茅台', industry: '白酒消费', listDate: '2001-08-27', price: 1528.0, drift: 0.0006, vol: 0.013, pe: 21.4, pb: 7.3, ps: 10.6, roe: 32.8, grossMargin: 91.8, netMargin: 52.1, revYoy: 15.2, profitYoy: 15.8, debtRatio: 18.4, cashContent: 106.5, rdRatio: 0.3, revBillions: 1738, eps: 68.5 },
  { thscode: '300750.SZ', name: '宁德时代', industry: '动力电池', listDate: '2018-06-11', price: 266.5, drift: 0.0015, vol: 0.022, pe: 20.8, pb: 4.9, ps: 2.9, roe: 24.6, grossMargin: 26.2, netMargin: 14.3, revYoy: 12.4, profitYoy: 18.9, debtRatio: 64.2, cashContent: 142.0, rdRatio: 5.4, revBillions: 3820, eps: 12.1 },
  { thscode: '300033.SZ', name: '同花顺', industry: '金融科技', listDate: '2009-12-25', price: 289.4, drift: 0.0021, vol: 0.032, pe: 62.5, pb: 19.2, ps: 33.4, roe: 24.8, grossMargin: 89.2, netMargin: 41.5, revYoy: 22.8, profitYoy: 28.4, debtRatio: 25.1, cashContent: 115.2, rdRatio: 31.4, revBillions: 42.6, eps: 4.63 },
  { thscode: '002594.SZ', name: '比亚迪', industry: '新能源汽车', listDate: '2011-06-30', price: 308.2, drift: 0.0014, vol: 0.021, pe: 22.6, pb: 5.4, ps: 1.3, roe: 23.9, grossMargin: 21.5, netMargin: 5.6, revYoy: 24.3, profitYoy: 27.6, debtRatio: 74.8, cashContent: 138.4, rdRatio: 6.8, revBillions: 7450, eps: 13.6 },
  { thscode: '300308.SZ', name: '中际旭创', industry: 'AI光模块', listDate: '2012-04-10', price: 142.6, drift: 0.0024, vol: 0.034, pe: 26.5, pb: 8.1, ps: 6.4, roe: 28.4, grossMargin: 34.2, netMargin: 22.4, revYoy: 86.4, profitYoy: 112.5, debtRatio: 31.2, cashContent: 94.6, rdRatio: 5.8, revBillions: 238, eps: 5.38 },
  { thscode: '002371.SZ', name: '北方华创', industry: '半导体设备', listDate: '2010-03-16', price: 396.0, drift: 0.0018, vol: 0.026, pe: 35.8, pb: 7.4, ps: 7.2, roe: 21.2, grossMargin: 44.1, netMargin: 19.6, revYoy: 34.8, profitYoy: 43.2, debtRatio: 51.6, cashContent: 88.5, rdRatio: 11.8, revBillions: 298, eps: 11.06 },
  { thscode: '600036.SH', name: '招商银行', industry: '股份制银行', listDate: '2002-04-09', price: 41.8, drift: 0.0009, vol: 0.014, pe: 7.1, pb: 0.98, ps: 3.1, roe: 14.9, grossMargin: 56.0, netMargin: 43.8, revYoy: 1.8, profitYoy: 3.4, debtRatio: 89.8, cashContent: 120.4, rdRatio: 4.1, revBillions: 3390, eps: 5.86 },
  { thscode: '601899.SH', name: '紫金矿业', industry: '黄金铜矿', listDate: '2008-04-25', price: 18.25, drift: 0.0012, vol: 0.021, pe: 14.8, pb: 3.6, ps: 1.5, roe: 24.1, grossMargin: 19.8, netMargin: 10.6, revYoy: 8.9, profitYoy: 46.2, debtRatio: 56.4, cashContent: 129.0, rdRatio: 0.8, revBillions: 3180, eps: 1.23 },
  { thscode: '000333.SZ', name: '美的集团', industry: '智能家电', listDate: '2013-09-18', price: 74.6, drift: 0.0011, vol: 0.015, pe: 13.8, pb: 2.8, ps: 1.3, roe: 21.4, grossMargin: 26.8, netMargin: 9.7, revYoy: 10.4, profitYoy: 14.2, debtRatio: 61.5, cashContent: 132.6, rdRatio: 3.8, revBillions: 4090, eps: 5.41 },
  { thscode: '300760.SZ', name: '迈瑞医疗', industry: '医疗器械', listDate: '2018-10-16', price: 258.0, drift: 0.0005, vol: 0.017, pe: 24.6, pb: 7.9, ps: 8.2, roe: 31.5, grossMargin: 65.8, netMargin: 33.1, revYoy: 11.8, profitYoy: 13.6, debtRatio: 26.4, cashContent: 104.2, rdRatio: 10.6, revBillions: 384, eps: 10.48 },
  { thscode: '600900.SH', name: '长江电力', industry: '水电高股息', listDate: '2003-11-18', price: 29.45, drift: 0.0007, vol: 0.011, pe: 20.6, pb: 3.3, ps: 8.4, roe: 16.2, grossMargin: 59.4, netMargin: 40.8, revYoy: 13.5, profitYoy: 19.2, debtRatio: 61.2, cashContent: 175.0, rdRatio: 1.1, revBillions: 862, eps: 1.43 },
  { thscode: '601088.SH', name: '中国神华', industry: '煤炭能源', listDate: '2007-10-09', price: 41.2, drift: 0.0006, vol: 0.014, pe: 13.6, pb: 1.95, ps: 2.4, roe: 14.8, grossMargin: 35.2, netMargin: 18.2, revYoy: -1.2, profitYoy: 1.6, debtRatio: 24.8, cashContent: 146.5, rdRatio: 1.2, revBillions: 3410, eps: 3.02 },
  { thscode: '000858.SZ', name: '五粮液', industry: '白酒消费', listDate: '1998-04-27', price: 144.8, drift: 0.0004, vol: 0.015, pe: 16.9, pb: 4.1, ps: 6.4, roe: 24.2, grossMargin: 76.4, netMargin: 37.8, revYoy: 8.8, profitYoy: 9.6, debtRatio: 19.2, cashContent: 112.4, rdRatio: 0.4, revBillions: 896, eps: 8.56 },
  { thscode: '600276.SH', name: '恒瑞医药', industry: '创新药', listDate: '2000-10-18', price: 49.8, drift: 0.0011, vol: 0.02, pe: 51.2, pb: 7.1, ps: 11.4, roe: 14.2, grossMargin: 85.4, netMargin: 22.8, revYoy: 18.6, profitYoy: 36.4, debtRatio: 10.8, cashContent: 116.8, rdRatio: 22.4, revBillions: 279, eps: 0.97 },
  { thscode: '002415.SZ', name: '海康威视', industry: '智能物联', listDate: '2010-05-28', price: 31.4, drift: 0.0003, vol: 0.016, pe: 21.2, pb: 3.7, ps: 3.1, roe: 17.5, grossMargin: 44.6, netMargin: 14.8, revYoy: 6.8, profitYoy: 4.2, debtRatio: 37.4, cashContent: 98.4, rdRatio: 12.6, revBillions: 928, eps: 1.48 },
  { thscode: '688981.SH', name: '中芯国际', industry: '晶圆代工', listDate: '2020-07-16', price: 94.5, drift: 0.0022, vol: 0.031, pe: 128.0, pb: 5.1, ps: 13.2, roe: 4.2, grossMargin: 20.5, netMargin: 9.8, revYoy: 26.4, profitYoy: 14.5, debtRatio: 34.2, cashContent: 265.0, rdRatio: 9.8, revBillions: 572, eps: 0.74 },
  { thscode: '688041.SH', name: '海光信息', industry: '国产算力芯片', listDate: '2022-08-12', price: 138.4, drift: 0.0025, vol: 0.031, pe: 152.0, pb: 15.8, ps: 36.5, roe: 10.8, grossMargin: 62.8, netMargin: 24.6, revYoy: 52.4, profitYoy: 61.8, debtRatio: 16.5, cashContent: 92.1, rdRatio: 34.2, revBillions: 88.2, eps: 0.91 },
  { thscode: '601138.SH', name: '工业富联', industry: 'AI服务器', listDate: '2018-06-08', price: 23.8, drift: 0.0014, vol: 0.025, pe: 19.4, pb: 3.1, ps: 0.82, roe: 16.8, grossMargin: 7.9, netMargin: 4.3, revYoy: 28.6, profitYoy: 22.4, debtRatio: 53.2, cashContent: 89.4, rdRatio: 2.1, revBillions: 5820, eps: 1.22 },
  { thscode: '300274.SZ', name: '阳光电源', industry: '光储逆变器', listDate: '2011-11-02', price: 79.4, drift: 0.0013, vol: 0.026, pe: 14.6, pb: 4.6, ps: 2.1, roe: 31.8, grossMargin: 31.4, netMargin: 14.6, revYoy: 16.8, profitYoy: 21.5, debtRatio: 62.8, cashContent: 108.6, rdRatio: 4.2, revBillions: 785, eps: 5.44 },
  { thscode: '300124.SZ', name: '汇川技术', industry: '工业自动化', listDate: '2010-09-28', price: 61.2, drift: 0.0009, vol: 0.021, pe: 31.5, pb: 5.9, ps: 4.5, roe: 19.2, grossMargin: 32.1, netMargin: 14.2, revYoy: 20.4, profitYoy: 12.8, debtRatio: 48.2, cashContent: 96.4, rdRatio: 9.6, revBillions: 368, eps: 1.94 },
  { thscode: '002475.SZ', name: '立讯精密', industry: '消费电子与汽车连接', listDate: '2010-09-15', price: 41.6, drift: 0.0012, vol: 0.023, pe: 22.8, pb: 4.4, ps: 1.15, roe: 20.1, grossMargin: 11.8, netMargin: 5.1, revYoy: 14.6, profitYoy: 21.8, debtRatio: 61.4, cashContent: 118.2, rdRatio: 3.7, revBillions: 2560, eps: 1.82 },
  { thscode: '600309.SH', name: '万华化学', industry: '精细化工龙头', listDate: '2001-01-05', price: 73.5, drift: -0.0002, vol: 0.017, pe: 14.9, pb: 2.45, ps: 1.25, roe: 16.9, grossMargin: 16.8, netMargin: 8.6, revYoy: 6.4, profitYoy: -4.8, debtRatio: 63.8, cashContent: 148.0, rdRatio: 2.4, revBillions: 1860, eps: 4.93 },
  { thscode: '600809.SH', name: '山西汾酒', industry: '白酒消费', listDate: '1994-01-06', price: 192.4, drift: 0.0007, vol: 0.018, pe: 19.2, pb: 6.8, ps: 6.5, roe: 35.6, grossMargin: 75.8, netMargin: 34.1, revYoy: 17.4, profitYoy: 20.2, debtRatio: 28.4, cashContent: 109.2, rdRatio: 0.3, revBillions: 368, eps: 10.02 },
  { thscode: '600887.SH', name: '伊利股份', industry: '乳品消费', listDate: '1996-03-12', price: 29.1, drift: 0.0004, vol: 0.013, pe: 16.4, pb: 3.3, ps: 1.48, roe: 20.4, grossMargin: 34.2, netMargin: 9.2, revYoy: 2.4, profitYoy: 11.2, debtRatio: 60.8, cashContent: 126.4, rdRatio: 0.7, revBillions: 1240, eps: 1.77 },
  { thscode: '300059.SZ', name: '东方财富', industry: '互联网券商', listDate: '2010-03-19', price: 24.6, drift: 0.0017, vol: 0.029, pe: 41.2, pb: 4.8, ps: 32.1, roe: 12.1, grossMargin: 64.5, netMargin: 74.2, revYoy: 14.2, profitYoy: 16.8, debtRatio: 71.2, cashContent: 114.0, rdRatio: 9.8, revBillions: 121, eps: 0.6 },
  { thscode: '688111.SH', name: '金山办公', industry: 'AI办公软件', listDate: '2019-11-18', price: 296.0, drift: 0.0016, vol: 0.027, pe: 88.5, pb: 12.8, ps: 26.4, roe: 14.8, grossMargin: 85.1, netMargin: 30.2, revYoy: 13.8, profitYoy: 18.4, debtRatio: 23.6, cashContent: 124.5, rdRatio: 32.6, revBillions: 51.8, eps: 3.34 },
  { thscode: '603501.SH', name: '韦尔股份', industry: 'CIS图像传感器', listDate: '2017-05-04', price: 109.5, drift: 0.0015, vol: 0.025, pe: 39.6, pb: 5.7, ps: 5.1, roe: 14.6, grossMargin: 29.8, netMargin: 12.8, revYoy: 25.4, profitYoy: 320.0, debtRatio: 42.1, cashContent: 112.0, rdRatio: 10.4, revBillions: 262, eps: 2.76 },
  { thscode: '603259.SH', name: '药明康德', industry: 'CXO医药研发', listDate: '2018-05-08', price: 56.8, drift: 0.0005, vol: 0.022, pe: 16.8, pb: 2.9, ps: 4.1, roe: 17.8, grossMargin: 41.2, netMargin: 24.6, revYoy: 3.2, profitYoy: 5.8, debtRatio: 26.8, cashContent: 122.4, rdRatio: 3.6, revBillions: 402, eps: 3.38 },
  { thscode: '002230.SZ', name: '科大讯飞', industry: 'AI大模型与教育', listDate: '2008-05-12', price: 51.2, drift: 0.0009, vol: 0.028, pe: 168.0, pb: 6.7, ps: 5.4, roe: 4.1, grossMargin: 42.8, netMargin: 3.2, revYoy: 15.8, profitYoy: -12.4, debtRatio: 55.4, cashContent: 48.0, rdRatio: 18.6, revBillions: 224, eps: 0.3 },
  { thscode: '688256.SH', name: '寒武纪-U', industry: 'AI训练推理芯片', listDate: '2020-07-20', price: 618.0, drift: 0.0029, vol: 0.038, pe: -420.0, pb: 46.5, ps: 185.0, roe: -9.8, grossMargin: 66.4, netMargin: -38.0, revYoy: 165.0, profitYoy: 45.0, debtRatio: 18.2, cashContent: -35.0, rdRatio: 82.0, revBillions: 14.2, eps: -1.47 },
];

// Deterministic PRNG for reproducible K-line series
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateTradingDayTimestamps(count: number): number[] {
  const days: number[] = [];
  // Anchor around recent Shanghai midnight timestamps
  const anchor = new Date();
  anchor.setHours(0, 0, 0, 0);
  const cursor = new Date(anchor.getTime());
  while (days.length < count) {
    const dow = cursor.getDay();
    if (dow !== 0 && dow !== 6) {
      days.unshift(cursor.getTime());
    }
    cursor.setDate(cursor.getDate() - 1);
  }
  return days;
}

export async function seedDemoUniverse(db: FdcDuckDB): Promise<{ stocks: number; bars: number }> {
  const tradingDays = generateTradingDayTimestamps(260);
  let totalBars = 0;

  await db.upsertTickers(
    DEMO_STOCKS.map((s) => ({
      thscode: s.thscode,
      ticker: s.thscode.split('.')[0],
      name: s.name,
      exchange: s.thscode.split('.')[1],
      industry: s.industry,
      list_date: s.listDate,
    })),
  );

  const quoteRows: Parameters<FdcDuckDB['upsertQuotesSnapshot']>[0] = [];
  const valRows: Parameters<FdcDuckDB['upsertValuations']>[0] = [];
  const auctionRows: Parameters<FdcDuckDB['upsertAuctionSnapshots']>[0] = [];
  const incomeRows: Parameters<FdcDuckDB['upsertIncomeStatements']>[0] = [];
  const balanceRows: Parameters<FdcDuckDB['upsertBalanceSheets']>[0] = [];
  const cashflowRows: Parameters<FdcDuckDB['upsertCashFlows']>[0] = [];

  for (let idx = 0; idx < DEMO_STOCKS.length; idx++) {
    const s = DEMO_STOCKS[idx];
    const rand = mulberry32(100007 + idx * 7919);

    // Work backwards from target s.price so latest close == s.price
    const returns: number[] = [];
    for (let d = 0; d < tradingDays.length; d++) {
      const u1 = Math.max(1e-6, rand());
      const u2 = rand();
      const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
      const r = Math.max(-0.095, Math.min(0.098, s.drift + s.vol * z));
      returns.push(r);
    }

    const closes = new Array<number>(tradingDays.length);
    closes[tradingDays.length - 1] = s.price;
    for (let d = tradingDays.length - 2; d >= 0; d--) {
      closes[d] = Number((closes[d + 1] / (1 + returns[d + 1])).toFixed(2));
    }

    const bars: KlineBar[] = [];
    const baseDailyTurnover = Math.max(3.5e8, s.revBillions * 1e8 * 0.018);

    for (let d = 0; d < tradingDays.length; d++) {
      const close = closes[d];
      const prevClose = d > 0 ? closes[d - 1] : Number((close / (1 + returns[d])).toFixed(2));
      const open = Number((prevClose * (1 + (rand() - 0.5) * s.vol * 0.8)).toFixed(2));
      const spread = Math.max(open, close) * (0.004 + rand() * s.vol * 0.9);
      const high = Number((Math.max(open, close) + spread * 0.6).toFixed(2));
      const low = Number(Math.max(0.5, Math.min(open, close) - spread * 0.6).toFixed(2));
      const volMult = 0.6 + rand() * 1.1 + (Math.abs(returns[d]) > s.vol * 1.3 ? 0.85 : 0);
      const turnover = Math.round(baseDailyTurnover * volMult);
      const volume = Math.round(turnover / Math.max(1, close));

      bars.push({
        date_ms: tradingDays[d],
        open_price: open,
        high_price: high,
        low_price: low,
        close_price: close,
        volume,
        turnover,
      });
    }

    totalBars += await db.upsertDailyBars(s.thscode, bars, 'forward');

    const lastBar = bars[bars.length - 1];
    const prevBar = bars[bars.length - 2];
    const priceChange = Number((lastBar.close_price - prevBar.close_price).toFixed(2));
    const changePct = Number(((priceChange / prevBar.close_price) * 100).toFixed(2));

    quoteRows.push({
      thscode: s.thscode,
      ticker: s.thscode.split('.')[0],
      last_price: lastBar.close_price,
      price_change: priceChange,
      price_change_ratio_pct: changePct,
      open_price: lastBar.open_price,
      high_price: lastBar.high_price,
      low_price: lastBar.low_price,
      prev_price: prevBar.close_price,
      volume: lastBar.volume,
      turnover: lastBar.turnover,
    });

    valRows.push({
      thscode: s.thscode,
      ticker: s.thscode.split('.')[0],
      name: s.name,
      pe_ttm: s.pe,
      pe_mrq: Number((s.pe * 0.97).toFixed(2)),
      pb_mrq: s.pb,
      ps_ttm: s.ps,
      pcf_ttm: s.pe > 0 ? Number((s.pe * (100 / Math.max(40, s.cashContent))).toFixed(2)) : null,
    });

    const estFloatMarketCap = Math.round(Math.max(1.8e10, s.revBillions * 1e8 * Math.max(0.85, s.ps * 0.88)));
    const aucPct = Number((((lastBar.open_price - prevBar.close_price) / prevBar.close_price) * 100).toFixed(2));
    const aucVol = Math.round(lastBar.volume * (0.015 + rand() * 0.035));
    const aucAmt = Math.round(aucVol * lastBar.open_price);
    auctionRows.push({
      thscode: s.thscode,
      auction_price: lastBar.open_price,
      auction_pct: aucPct,
      auction_volume: aucVol,
      auction_amount: aucAmt,
      auction_unmatched: Math.round(aucVol * (rand() - 0.35) * 0.4),
      auction_turnover_pct: Number(((aucAmt / estFloatMarketCap) * 100).toFixed(3)),
      auction_yesterday_ratio_pct: Number(((aucVol / Math.max(1, prevBar.volume)) * 100).toFixed(2)),
      auction_volume_ratio: Number((0.8 + rand() * 1.9).toFixed(2)),
      pre_close_price: prevBar.close_price,
      float_market_cap: estFloatMarketCap,
    });

    // 4 Annual + 4 Quarterly periods
    const annualYears = [2023, 2024, 2025, 2026];
    for (let yIdx = 0; yIdx < annualYears.length; yIdx++) {
      const yr = annualYears[yIdx];
      const scale = Math.pow(1 + s.revYoy / 100, yIdx - (annualYears.length - 1));
      const rev = Math.round(s.revBillions * 1e8 * scale);
      const costs = Math.round(rev * (1 - s.grossMargin / 100));
      const rd = Math.round(rev * (s.rdRatio / 100));
      const netProfit = Math.round(rev * (s.netMargin / 100));
      const opProfit = Math.round(netProfit * 1.18);
      const periodEndMs = Date.UTC(yr, 11, 31) - 8 * 3600 * 1000;

      incomeRows.push({
        thscode: s.thscode,
        period: 'annual',
        fiscal_year: yr,
        fiscal_period: 'FY',
        period_end_ms: periodEndMs,
        operating_income: rev,
        operating_costs: costs,
        sales_fee: Math.round(rev * 0.045),
        manage_fee: Math.round(rev * 0.032),
        research_and_development_expenses: rd,
        operating_profit: opProfit,
        profit_total: opProfit,
        net_profit: netProfit,
        parent_holder_net_profit: Math.round(netProfit * 0.96),
        basic_eps: Number((s.eps * scale).toFixed(2)),
      });

      const equity = Math.round(Math.max(5e8, Math.abs(netProfit) / Math.max(0.04, Math.abs(s.roe) / 100)));
      const assets = Math.round(equity / Math.max(0.1, 1 - s.debtRatio / 100));
      const debt = assets - equity;

      balanceRows.push({
        thscode: s.thscode,
        period: 'annual',
        fiscal_year: yr,
        fiscal_period: 'FY',
        period_end_ms: periodEndMs,
        assets_total: assets,
        total_current_assets: Math.round(assets * 0.56),
        non_current_nets_total: Math.round(assets * 0.44),
        cash: Math.round(assets * 0.24),
        accounts_receivable: Math.round(rev * 0.11),
        total_debt: debt,
        holder_equity_total: equity,
      });

      const ocf = Math.round(netProfit * (s.cashContent / 100));
      const capex = Math.round(Math.abs(rev) * 0.055);
      const divPaid = netProfit > 0 ? Math.round(netProfit * 0.35) : 0;

      cashflowRows.push({
        thscode: s.thscode,
        period: 'annual',
        fiscal_year: yr,
        fiscal_period: 'FY',
        period_end_ms: periodEndMs,
        act_cash_flow_net: ocf,
        invest_cash_flow_net: -capex,
        financing_cash_flow_net: -divPaid,
        pay_fixed_assets_etc_cash: capex,
        pay_dividends_profits_interest_cash: divPaid,
        cash_equivalents_net_addition: ocf - capex - divPaid,
      });
    }

    // Quarterly snapshots for 2026 Q1-Q3
    const quarters: Array<{ q: string; month: number; day: number; ratio: number }> = [
      { q: 'Q1', month: 2, day: 31, ratio: 0.24 },
      { q: 'Q2', month: 5, day: 30, ratio: 0.49 },
      { q: 'Q3', month: 8, day: 30, ratio: 0.75 },
    ];
    for (const qt of quarters) {
      const rev = Math.round(s.revBillions * 1e8 * qt.ratio);
      const costs = Math.round(rev * (1 - s.grossMargin / 100));
      const rd = Math.round(rev * (s.rdRatio / 100));
      const netProfit = Math.round(rev * (s.netMargin / 100));
      const periodEndMs = Date.UTC(2026, qt.month, qt.day) - 8 * 3600 * 1000;

      incomeRows.push({
        thscode: s.thscode,
        period: 'quarterly',
        fiscal_year: 2026,
        fiscal_period: qt.q,
        period_end_ms: periodEndMs,
        operating_income: rev,
        operating_costs: costs,
        sales_fee: Math.round(rev * 0.044),
        manage_fee: Math.round(rev * 0.031),
        research_and_development_expenses: rd,
        operating_profit: Math.round(netProfit * 1.16),
        profit_total: Math.round(netProfit * 1.16),
        net_profit: netProfit,
        parent_holder_net_profit: Math.round(netProfit * 0.96),
        basic_eps: Number((s.eps * qt.ratio).toFixed(2)),
      });

      const equity = Math.round(
        Math.max(5e8, (s.revBillions * 1e8 * (Math.abs(s.netMargin) / 100)) / Math.max(0.04, Math.abs(s.roe) / 100)),
      );
      const assets = Math.round(equity / Math.max(0.1, 1 - s.debtRatio / 100));

      balanceRows.push({
        thscode: s.thscode,
        period: 'quarterly',
        fiscal_year: 2026,
        fiscal_period: qt.q,
        period_end_ms: periodEndMs,
        assets_total: assets,
        total_current_assets: Math.round(assets * 0.57),
        non_current_nets_total: Math.round(assets * 0.43),
        cash: Math.round(assets * 0.25),
        accounts_receivable: Math.round(rev * 0.14),
        total_debt: assets - equity,
        holder_equity_total: equity,
      });

      const ocf = Math.round(netProfit * (s.cashContent / 100));
      const capex = Math.round(Math.abs(rev) * 0.05);
      cashflowRows.push({
        thscode: s.thscode,
        period: 'quarterly',
        fiscal_year: 2026,
        fiscal_period: qt.q,
        period_end_ms: periodEndMs,
        act_cash_flow_net: ocf,
        invest_cash_flow_net: -capex,
        financing_cash_flow_net: -Math.round(Math.max(0, netProfit) * 0.2),
        pay_fixed_assets_etc_cash: capex,
        pay_dividends_profits_interest_cash: Math.round(Math.max(0, netProfit) * 0.2),
        cash_equivalents_net_addition: ocf - capex,
      });
    }

    // 24 official HiThink Financial Indicators
    const roa = Number((s.roe * (1 - s.debtRatio / 100)).toFixed(2));
    const currentRatio = Number(Math.max(0.9, 3.2 - s.debtRatio / 32).toFixed(2));
    const quickRatio = Number((currentRatio * 0.82).toFixed(2));
    const ocfToRev = Number(((s.netMargin * s.cashContent) / 100).toFixed(2));

    await db.upsertFinancialIndicators(s.thscode, '2026-3', [
      {
        ability: 'growth',
        indicators: [
          { index_id: 'total_assets_growth_ratio', value: (s.revYoy * 0.75).toFixed(2) },
          { index_id: 'net_profit_yoy_growth_ratio', value: s.profitYoy.toFixed(2) },
          { index_id: 'operating_income_yoy_growth_ratio', value: s.revYoy.toFixed(2) },
          { index_id: 'operating_profit_yoy_growth_ratio', value: (s.profitYoy * 0.96).toFixed(2) },
        ],
      },
      {
        ability: 'profitability',
        indicators: [
          { index_id: 'sale_gross_margin', value: s.grossMargin.toFixed(2) },
          { index_id: 'sale_net_interest_ratio', value: s.netMargin.toFixed(2) },
          { index_id: 'total_assets_net_ratio', value: roa.toFixed(2) },
          { index_id: 'index_deduct_weighted_avg_roe', value: (s.roe * 0.94).toFixed(2) },
          { index_id: 'index_weighted_avg_roe', value: s.roe.toFixed(2) },
        ],
      },
      {
        ability: 'solvency',
        indicators: [
          { index_id: 'current_ratio', value: currentRatio.toFixed(2) },
          { index_id: 'quick_ratio', value: quickRatio.toFixed(2) },
          { index_id: 'assets_debt_ratio', value: s.debtRatio.toFixed(2) },
          { index_id: 'cash_ratio', value: (quickRatio * 55).toFixed(2) },
          { index_id: 'earned_interest_multiple', value: s.roe > 0 ? '18.50' : null },
        ],
      },
      {
        ability: 'operation',
        indicators: [
          { index_id: 'long_term_debt_equity_ratio', value: (s.debtRatio * 0.35).toFixed(2) },
          { index_id: 'total_assets_turnover_ratio', value: Math.max(0.15, roa / Math.max(3, Math.abs(s.netMargin))).toFixed(2) },
          { index_id: 'inventory_turnover_ratio', value: '5.40' },
          { index_id: 'current_assets_turnover_ratio', value: '1.35' },
          { index_id: 'receive_account_turnover_ratio', value: '8.90' },
        ],
      },
      {
        ability: 'cash-flow',
        indicators: [
          { index_id: 'cash_operating_index', value: (s.cashContent / 100).toFixed(2) },
          { index_id: 'operating_cash_flow_net_divide_income', value: ocfToRev.toFixed(2) },
          { index_id: 'net_profit_cash_content', value: s.cashContent.toFixed(2) },
          { index_id: 'operating_cash_net_yoy_growth_ratio', value: (s.profitYoy * 1.05).toFixed(2) },
          { index_id: 'cash_meet_invest_ratio', value: '132.40' },
        ],
      },
    ]);
  }

  const nowTs = Date.now();
  await db.upsertQuotesSnapshot(quoteRows, nowTs);
  await db.upsertValuations(valRows, nowTs);
  await db.upsertAuctionSnapshots(auctionRows, 'final', nowTs);
  await db.upsertIncomeStatements(incomeRows);
  await db.upsertBalanceSheets(balanceRows);
  await db.upsertCashFlows(cashflowRows);

  // Seed public special-data samples (hot rank, dragon-tiger institution net buy, limit-up pool)
  await db.replaceHotRankSnapshot(
    DEMO_STOCKS.slice(0, 15).map((s, i) => ({
      thscode: s.thscode,
      rank: i + 1,
      heat: String(1850000 - i * 82000),
      rank_change: i % 3 === 0 ? 6 : i % 3 === 1 ? -2 : 3,
      rank_trend: i % 3 === 1 ? 'down' : 'up',
    })),
    [
      { thscode: '300308.SZ', rank: 1, heat: '1920000', rank_change: 18, rank_trend: 'up' },
      { thscode: '688041.SH', rank: 3, heat: '1540000', rank_change: 14, rank_trend: 'up' },
      { thscode: '300033.SZ', rank: 5, heat: '1410000', rank_change: 9, rank_trend: 'up' },
    ],
    nowTs,
  );
  await db.upsertDragonTigerItems(
    new Date(tradingDays[tradingDays.length - 1] + 8 * 3600 * 1000).toISOString().slice(0, 10),
    [
      {
        thscode: '300308.SZ',
        net_value: 286500000,
        net_rate: 0.084,
        buy_value: 612000000,
        sell_value: 325500000,
        org_net_value: 194000000,
        org_net_rate: 0.057,
        org_buy_num: 4,
        org_sell_num: 1,
        hot_money_net_value: 92500000,
        limit_reason: '800G/1.6T AI光模块景气超预期',
        range_days: 1,
      },
      {
        thscode: '002371.SZ',
        net_value: 174200000,
        net_rate: 0.062,
        buy_value: 448000000,
        sell_value: 273800000,
        org_net_value: 158000000,
        org_net_rate: 0.056,
        org_buy_num: 3,
        org_sell_num: 1,
        hot_money_net_value: 16200000,
        limit_reason: '半导体设备国产替代订单放量',
        range_days: 1,
      },
      {
        thscode: '300033.SZ',
        net_value: 132000000,
        net_rate: 0.051,
        buy_value: 389000000,
        sell_value: 257000000,
        org_net_value: 68000000,
        org_net_rate: 0.026,
        org_buy_num: 2,
        org_sell_num: 1,
        hot_money_net_value: 64000000,
        limit_reason: 'AI金融投研平台活跃度攀升',
        range_days: 1,
      },
    ],
    nowTs,
    true,
  );
  await db.replaceLimitPoolSnapshot(
    [
      {
        thscode: '300308.SZ',
        pool_status: 'limit_up',
        continue_day_cnt: 1,
        continue_day_text: '首板',
        seal_money: 168000000,
        max_seal_money: 295000000,
        limit_time: '10:18',
        limit_reason: 'AI算力光模块',
      },
    ],
    nowTs,
  );

  await db.recomputeTechnicalFactors();
  await db.addBatchToWatchlist(['600519.SH', '300750.SZ', '300033.SZ', '300308.SZ', '002371.SZ']);
  await db.setMeta('is_demo_data', 'true');

  return { stocks: DEMO_STOCKS.length, bars: totalBars };
}
