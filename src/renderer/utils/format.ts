import type { StockFactorRow } from '../../shared/types';

export function fmtNum(val: number | null | undefined, digits = 2, suffix = ''): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--';
  return `${val.toFixed(digits)}${suffix}`;
}

export function fmtSignedPct(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--';
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(digits)}%`;
}

export function fmtCnyAmount(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '--';
  const abs = Math.abs(val);
  if (abs >= 1e8) {
    return `${(val / 1e8).toFixed(2)} 亿`;
  }
  if (abs >= 1e4) {
    return `${(val / 1e4).toFixed(1)} 万`;
  }
  return val.toFixed(0);
}

export function priceColorClass(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val === 0) {
    return 'text-[var(--dsw-label-secondary)]';
  }
  return val > 0 ? 'text-rise' : 'text-fall';
}

export function fmtDateTime(ms: number | null | undefined): string {
  if (!ms || !Number.isFinite(ms)) return '暂无记录';
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function buildScreenerCsv(rows: StockFactorRow[]): string {
  const headers = [
    '代码',
    '名称',
    '行业',
    '收盘/最新价',
    '涨跌幅(%)',
    '当日VWAP',
    '20日VWAP',
    '成交额(亿)',
    '换手率(%)',
    '流通市值(亿)',
    '20日涨幅(%)',
    'RSI(14)',
    'CMF(20)',
    'MA20乖离(%)',
    'PE(TTM)',
    'PB(MRQ)',
    'ROE(%)',
    '销售毛利率(%)',
    '营收同比(%)',
    '净利同比(%)',
    '资产负债率(%)',
    '净利现金含量(%)',
    '研发费用率(%)',
    '模型综合分',
  ];

  const escapeCsv = (v: unknown): string => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return s.includes(',') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.thscode,
        r.name,
        r.industry ?? '',
        r.close ?? r.last_price ?? '',
        r.price_change_ratio_pct?.toFixed(2) ?? '',
        r.vwap?.toFixed(2) ?? '',
        r.vwap_20d?.toFixed(2) ?? '',
        r.turnover !== null ? (r.turnover / 1e8).toFixed(2) : '',
        r.turnover_rate_pct?.toFixed(2) ?? '',
        r.float_market_cap !== null ? (r.float_market_cap / 1e8).toFixed(2) : '',
        r.ret_20d?.toFixed(2) ?? '',
        r.rsi_14?.toFixed(1) ?? '',
        r.cmf_20d?.toFixed(3) ?? '',
        r.ma20_bias_pct?.toFixed(2) ?? '',
        r.pe_ttm?.toFixed(2) ?? '',
        r.pb_mrq?.toFixed(2) ?? '',
        r.roe?.toFixed(2) ?? '',
        r.gross_margin?.toFixed(2) ?? '',
        r.revenue_yoy?.toFixed(2) ?? '',
        r.net_profit_yoy?.toFixed(2) ?? '',
        r.debt_to_assets?.toFixed(2) ?? '',
        r.net_profit_cash_content?.toFixed(2) ?? '',
        r.rd_ratio_pct?.toFixed(2) ?? '',
        r.model_score?.toFixed(2) ?? '',
      ]
        .map(escapeCsv)
        .join(','),
    );
  }
  return lines.join('\n');
}
