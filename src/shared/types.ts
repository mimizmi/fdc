// Shared contracts between Electron Host (Main) and DSH-styled React Client (Renderer)

export type ThsAccountStatus =
  | 'healthy'
  | 'rate_limited'
  | 'daily_limited'
  | 'invalid'
  | 'unchecked'
  | 'disabled';

export interface ThsAccountView {
  id: string;
  label: string;
  accountHint: string;
  maskedKey: string;
  partitionId: string;
  enabled: boolean;
  qpsLimit: number;
  concurrencyLimit: number;
  inFlight: number;
  status: ThsAccountStatus;
  cooldownUntil: number | null;
  dailyExhaustedDate: string | null;
  todayRequests: number;
  totalRequests: number;
  successCount: number;
  rateLimitHits: number;
  avgLatencyMs: number | null;
  lastCheckedAt: number | null;
  lastError: string | null;
  createdAt: number;
}

export interface ThsPoolSummary {
  totalAccounts: number;
  enabledAccounts: number;
  healthyAccounts: number;
  rateLimitedAccounts: number;
  dailyLimitedAccounts: number;
  aggregateQpsCapacity: number;
  activeInFlight: number;
  todayTotalRequests: number;
  totalFailovers: number;
}

export type SyncTaskKind =
  | 'universe'
  | 'snapshots'
  | 'auction_snapshot'
  | 'special_market_data'
  | 'ths_indices_sectors'
  | 'auto_kline_sync'
  | 'market_dump_10d'
  | 'market_dump_full'
  | 'adjustment_factors'
  | 'financials_batch'
  | 'single_stock_deep';

export type KlineAdjustMode = 'forward' | 'none' | 'backward';

export interface SyncProgressEvent {
  jobId: string;
  kind: SyncTaskKind;
  title: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  completedUnits: number;
  totalUnits: number;
  percent: number;
  activeWorkers: number;
  requestsPerSec: number;
  message: string;
  logs: string[];
  startedAt: number;
  finishedAt?: number;
}

export interface DbCoverageStats {
  dbPath: string;
  isDemoData: boolean;
  tickerCount: number;
  quoteCount: number;
  latestQuoteTimeMs: number | null;
  dailyBarCount: number;
  dailyBarStocks: number;
  earliestBarDateMs: number | null;
  latestBarDateMs: number | null;
  upToDateBarStocks: number;
  laggingBarStocks: number;
  mixedAdjustBarCount: number;
  adjustmentEventCount: number;
  valuationCount: number;
  incomeCount: number;
  balanceCount: number;
  cashflowCount: number;
  indicatorStockCount: number;
  watchlistCount: number;
  auctionCount: number;
  limitPoolCount: number;
  dragonTigerCount: number;
  hotStockCount: number;
  sectorIndexCount: number;
}

export interface StockFactorRow {
  thscode: string;
  ticker: string;
  name: string;
  exchange: string | null;
  industry: string | null;
  list_date: string | null;
  in_watchlist: boolean;
  // Price, OHLCV, VWAP & Market Cap / Turnover Rate
  last_price: number | null;
  close: number | null;
  bar_close: number | null;
  price_change: number | null;
  price_change_ratio_pct: number | null;
  open_price: number | null;
  high_price: number | null;
  low_price: number | null;
  prev_price: number | null;
  vwap: number | null;
  vwap_bias_pct: number | null;
  amplitude_pct: number | null;
  gap_pct: number | null;
  intraday_ret_pct: number | null;
  close_position_pct: number | null;
  volume: number | null;
  turnover: number | null;
  float_market_cap: number | null;
  implied_market_cap: number | null;
  turnover_rate_pct: number | null;
  // Moving Averages, Multi-day VWAP, Momentum, Oscillators & Money Flow Proxies
  ma5: number | null;
  ma10: number | null;
  ma20: number | null;
  ma60: number | null;
  ma120: number | null;
  ma250: number | null;
  vwap_5d: number | null;
  vwap_20d: number | null;
  vwap_60d: number | null;
  vwap20_bias_pct: number | null;
  ma20_bias_pct: number | null;
  ma60_bias_pct: number | null;
  ret_5d: number | null;
  ret_10d: number | null;
  ret_20d: number | null;
  ret_60d: number | null;
  ret_120d: number | null;
  ret_250d: number | null;
  volatility_20d: number | null;
  volatility_60d: number | null;
  atr_14: number | null;
  atr_pct: number | null;
  rsi_14: number | null;
  mfi_14: number | null;
  cmf_20d: number | null;
  bb_width_pct: number | null;
  bb_pct_b: number | null;
  max_drawdown_60d_pct: number | null;
  sharpe_60d: number | null;
  vol_ratio_5d: number | null;
  turnover_ma20: number | null;
  high_52w_pct: number | null;
  low_52w_rebound_pct: number | null;
  industry_change_pct: number | null;
  alpha_vs_industry_pct: number | null;
  // Valuation & Yields
  pe_ttm: number | null;
  pe_mrq: number | null;
  pb_mrq: number | null;
  ps_ttm: number | null;
  pcf_ttm: number | null;
  ep_yield_pct: number | null;
  bp_yield_pct: number | null;
  peg_ratio: number | null;
  fcf_yield_pct: number | null;
  dividend_payout_yield_pct: number | null;
  // All 24 Official Financial Indicators & Three-Statement Forensic Factors
  latest_report: string | null;
  roe: number | null;
  deduct_roe: number | null;
  roa: number | null;
  gross_margin: number | null;
  net_margin: number | null;
  revenue_yoy: number | null;
  net_profit_yoy: number | null;
  operating_profit_yoy: number | null;
  assets_growth_yoy: number | null;
  debt_to_assets: number | null;
  long_term_debt_equity_ratio: number | null;
  current_ratio: number | null;
  quick_ratio: number | null;
  cash_ratio: number | null;
  earned_interest_multiple: number | null;
  asset_turnover: number | null;
  inventory_turnover: number | null;
  current_asset_turnover: number | null;
  ar_turnover: number | null;
  ocf_yoy: number | null;
  net_profit_cash_content: number | null;
  ocf_to_revenue: number | null;
  cash_operating_index: number | null;
  cash_meet_invest_ratio: number | null;
  operating_income: number | null;
  operating_profit: number | null;
  parent_holder_net_profit: number | null;
  research_and_development_expenses: number | null;
  rd_ratio_pct: number | null;
  expense_ratio_pct: number | null;
  act_cash_flow_net: number | null;
  fcf: number | null;
  cash: number | null;
  accounts_receivable: number | null;
  cash_to_assets_pct: number | null;
  ar_to_revenue_pct: number | null;
  assets_total: number | null;
  total_debt: number | null;
  holder_equity_total: number | null;
  basic_eps: number | null;
  // Public Call Auction, Limit Pool, Dragon-Tiger, Hot List & Anomaly Factors
  auction_price: number | null;
  auction_pct: number | null;
  auction_volume: number | null;
  auction_amount: number | null;
  auction_unmatched: number | null;
  auction_turnover_pct: number | null;
  auction_yesterday_ratio_pct: number | null;
  auction_volume_ratio: number | null;
  is_limit_up: number | null;
  is_limit_down: number | null;
  is_limit_break: number | null;
  limit_up_days: number | null;
  seal_money: number | null;
  max_seal_money: number | null;
  limit_open_times: number | null;
  lhb_net_value: number | null;
  lhb_net_rate_pct: number | null;
  org_net_value: number | null;
  org_net_rate_pct: number | null;
  hot_money_net_value: number | null;
  hot_rank: number | null;
  hot_heat: number | null;
  hot_rank_change: number | null;
  skyrocket_rank: number | null;
  abnormal_monitor_type: number | null;
  model_score?: number | null;
}

export interface KlineBar {
  date_ms: number;
  open_price: number;
  high_price: number;
  low_price: number;
  close_price: number;
  volume: number;
  turnover: number;
}

export interface FinancialIndicatorItem {
  ability: 'growth' | 'profitability' | 'solvency' | 'operation' | 'cash-flow';
  index_id: string;
  label: string;
  unit: '%' | '倍' | '次' | '';
  value: number | null;
  raw_value: string | null;
}

export interface IncomeStatementRow {
  fiscal_year: number;
  fiscal_period: string;
  period_end_ms: number;
  operating_income: number | null;
  operating_costs: number | null;
  sales_fee: number | null;
  manage_fee: number | null;
  research_and_development_expenses: number | null;
  operating_profit: number | null;
  profit_total: number | null;
  net_profit: number | null;
  parent_holder_net_profit: number | null;
  basic_eps: number | null;
}

export interface BalanceSheetRow {
  fiscal_year: number;
  fiscal_period: string;
  period_end_ms: number;
  assets_total: number | null;
  total_current_assets: number | null;
  non_current_nets_total: number | null;
  cash: number | null;
  accounts_receivable: number | null;
  total_debt: number | null;
  holder_equity_total: number | null;
}

export interface CashFlowRow {
  fiscal_year: number;
  fiscal_period: string;
  period_end_ms: number;
  act_cash_flow_net: number | null;
  invest_cash_flow_net: number | null;
  financing_cash_flow_net: number | null;
  pay_fixed_assets_etc_cash: number | null;
  pay_dividends_profits_interest_cash: number | null;
  cash_equivalents_net_addition: number | null;
}

export interface StockSpecialSnapshot {
  poolStatus: string | null;
  limitTime: string | null;
  limitReason: string | null;
  continueDays: number | null;
  sealMoney: number | null;
  openTimes: number | null;
  lhbTradeDate: string | null;
  lhbNetValue: number | null;
  orgNetValue: number | null;
  hotMoneyNetValue: number | null;
  hotRank: number | null;
  hotRankChange: number | null;
  skyrocketRank: number | null;
  abnormalLabel: string | null;
  anomalyTag: string | null;
  anomalyReason: string | null;
  auctionWarnName: string | null;
}

export interface StockDetailBundle {
  overview: StockFactorRow | null;
  klines: KlineBar[];
  klineMeta?: {
    totalBarsInDb: number;
    earliestDateMs: number | null;
    latestDateMs: number | null;
    adjustApplied: KlineAdjustMode;
    adjustmentEventsCount: number;
    appendedLiveQuoteBar: boolean;
  };
  indicators: {
    report: string | null;
    items: FinancialIndicatorItem[];
  };
  incomeStatements: IncomeStatementRow[];
  balanceSheets: BalanceSheetRow[];
  cashFlows: CashFlowRow[];
  special?: StockSpecialSnapshot | null;
}

// ==================== Consecutive Limit-Up / Limit-Down Leaderboard ====================

export interface LimitStreakItem {
  thscode: string;
  name: string;
  industry: string | null;
  inWatchlist: boolean;
  direction: 'up' | 'down';
  streakDays: number;
  /** Streak rebuilt from local bars; null when the stock only appears in the official pool. */
  computedDays: number | null;
  daysSource: 'official' | 'computed';
  streakStartMs: number | null;
  streakGainPct: number | null;
  hitsIn10Days: number | null;
  limitPct: number | null;
  isOnePrice: boolean;
  /** Price, change and turnover are those of the board's session, not necessarily the latest. */
  lastPrice: number | null;
  changePct: number | null;
  turnover: number | null;
  turnoverRatePct: number | null;
  floatMarketCap: number | null;
  /** Ex-rights adjusted return since the board's session; null on the latest board. */
  sinceGainPct: number | null;
  sealMoney: number | null;
  limitReason: string | null;
  limitTime: string | null;
}

export interface LimitStreakBoard {
  asOfMs: number | null;
  /** Most recent trading sessions, newest first; index n is the session n trading days ago. */
  sessions: number[];
  latestBarMs: number | null;
  poolUpdatedMs: number | null;
  /** Weekdays between the latest local bar and the current session (holidays not excluded). */
  missingSessions: number;
  up: LimitStreakItem[];
  down: LimitStreakItem[];
}

// ==================== Ping An Securities AI Insight ====================

export interface PinganAiSection {
  tags: string[];
  points: string[];
}

export interface PinganAiInsight {
  thscode: string;
  name: string | null;
  /** `restricted`: Ping An withholds analysis of its own affiliates for compliance. */
  status: 'ok' | 'restricted' | 'empty';
  star: number | null;
  summary: string | null;
  news: PinganAiSection;
  capital: PinganAiSection;
  skill: PinganAiSection;
  sourceUpdatedMs: number | null;
  fetchedAtMs: number;
}

export interface PinganInsightFetchResult {
  insights: PinganAiInsight[];
  unchanged: number;
  failed: Array<{ thscode: string; error: string }>;
}

// ==================== Math Model Screener ====================

export type ComparisonOperator =
  | '>'
  | '>='
  | '<'
  | '<='
  | '=='
  | '!='
  | 'between'
  | 'is_not_null';

export interface VisualCondition {
  id: string;
  enabled: boolean;
  field: string;
  operator: ComparisonOperator;
  valueType: 'number' | 'field';
  value: number;
  value2?: number;
  compareField?: string;
}

export interface MathScreenerRequest {
  mode: 'hybrid' | 'sql';
  logic: 'AND' | 'OR';
  conditions: VisualCondition[];
  filterFormula: string;
  scoreFormula: string;
  sortBy: string;
  sortOrder: 'DESC' | 'ASC';
  limit: number;
  onlyWatchlist?: boolean;
  exchangeFilter?: string;
  searchQuery?: string;
  thscodes?: string[];
  customSql?: string;
}

export interface SavedMathModel {
  id: string;
  name: string;
  description: string;
  category: 'value' | 'growth' | 'momentum' | 'quality' | 'custom';
  builtIn?: boolean;
  pinned?: boolean;
  sourceBuiltInId?: string;
  request: MathScreenerRequest;
  updatedAt: number;
}

export type MultiModelSetOperator =
  | 'intersect'
  | 'union'
  | 'difference'
  | 'complement'
  | 'symmetric_diff'
  | 'at_least_k';

export type MultiModelScoreStrategy =
  | 'equal_avg'
  | 'weighted_sum'
  | 'primary_model'
  | 'hit_count_first';

export interface MultiModelMemberSpec {
  modelId: string;
  weight?: number;
}

export interface MultiModelSetRequest {
  operator: MultiModelSetOperator;
  primaryModelId: string;
  models: MultiModelMemberSpec[];
  minHitCount?: number;
  scoreStrategy: MultiModelScoreStrategy;
  onlyWatchlist?: boolean;
  exchangeFilter?: string;
  searchQuery?: string;
  thscodes?: string[];
  sortBy?: string;
  sortOrder?: 'DESC' | 'ASC';
  limit?: number;
}

export interface ModelSetAttribution {
  matchedModelIds: string[];
  matchedModelNames: string[];
  hitCount: number;
  perModelScores: Record<string, number | null>;
}

export interface MultiModelBreakdownItem {
  modelId: string;
  modelName: string;
  matchedCount: number;
  role: 'primary' | 'member' | 'excluded';
}

export interface MultiModelSetResponse extends MathScreenerResponse {
  operator: MultiModelSetOperator;
  breakdown: MultiModelBreakdownItem[];
  attributions: Record<string, ModelSetAttribution>;
}

export interface SavedModelCombination {
  id: string;
  name: string;
  description: string;
  request: MultiModelSetRequest;
  updatedAt: number;
}

export interface MathScreenerResponse {
  ok: boolean;
  elapsedMs: number;
  compiledSql: string;
  totalMatched: number;
  rows: StockFactorRow[];
  columns?: string[];
  rawRows?: Record<string, unknown>[];
  summary: {
    avgChangePct: number | null;
    medianPe: number | null;
    medianRoe: number | null;
    avgRet20d: number | null;
  };
  error?: string;
}

// ==================== DeepSeek Harness Plugins & Skills ====================

export interface PluginToolManifest {
  name: string;
  description: string;
  parametersSchema: Record<string, unknown>;
}

export interface CustomPluginBoardSpec {
  title: string;
  subtitle?: string;
  sql: string;
}

export interface FdcPluginManifest {
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  category: 'data' | 'quant' | 'research' | 'workflow';
  enabled: boolean;
  builtIn: boolean;
  tools: PluginToolManifest[];
  board?: CustomPluginBoardSpec;
  filePath?: string;
}

export interface FdcSkillSummary {
  name: string;
  title: string;
  description: string;
  tags: string[];
  slashCommand: string;
  builtIn: boolean;
  enabled: boolean;
  filePath: string;
}

export interface FdcSkillDetail extends FdcSkillSummary {
  markdownBody: string;
  rawContent: string;
}

export interface AiScreenedStockItem {
  thscode: string;
  name: string;
  tag: string;
  conviction: 'high' | 'medium' | 'watch';
  thesis: string;
  riskNote: string;
  metricsSnapshot?: Record<string, number | string | null>;
}

export interface AiScreeningDeliverable {
  title: string;
  methodology: string;
  skillUsed?: string;
  generatedFormula?: string;
  scoreFormula?: string;
  totalMatched?: number;
  autoSynthesized?: boolean;
  picks: AiScreenedStockItem[];
  createdAt: number;
}

export interface AiCreatedExtensionArtifact {
  kind: 'skill' | 'plugin' | 'automation';
  id: string;
  title: string;
  description: string;
  slashCommand?: string;
  toolNames?: string[];
  hasBoard?: boolean;
  stepCount?: number;
  scheduleSummary?: string;
  dryRunSummary?: string;
  filePath: string;
  createdAt: number;
}

export interface AiExecutedScreeningPayload {
  filterFormula: string;
  scoreFormula: string;
  totalMatched: number;
  rows: StockFactorRow[];
}

export interface AiToolCallTrace {
  id: string;
  pluginId: string;
  toolName: string;
  argsPreview: string;
  status: 'running' | 'done' | 'error';
  resultSummary?: string;
  rawPreviewJson?: string;
  durationMs?: number;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning?: string;
  activeSkill?: string;
  providerLabel?: string;
  toolTraces?: AiToolCallTrace[];
  deliverable?: AiScreeningDeliverable;
  executedScreening?: AiExecutedScreeningPayload;
  createdExtensions?: AiCreatedExtensionArtifact[];
  createdAt: number;
  error?: string;
}

// ==================== DeepSeek Official Account & Multi-Provider Models ====================

export type DeepSeekAccountSignInPhase =
  | 'idle'
  | 'initializing'
  | 'waiting-browser'
  | 'exchanging'
  | 'succeeded'
  | 'cancelled'
  | 'expired'
  | 'failed';

export interface DeepSeekWalletItem {
  currency: 'CNY' | 'USD';
  balance: string;
}

export interface DeepSeekAccountState {
  signedIn: boolean;
  phase: DeepSeekAccountSignInPhase;
  attemptId?: string;
  authorizeUrl?: string;
  error?: string;
  profile: {
    id: string | null;
    name: string | null;
    contact: string | null;
    avatarUrl: string | null;
  } | null;
  balance: {
    normalWallets: DeepSeekWalletItem[];
    bonusWallets: DeepSeekWalletItem[];
  } | null;
  links: {
    accountUrl: string;
    usageUrl: string;
    topUpUrl: string;
  };
}

export type LlmProtocolKind = 'openai' | 'anthropic' | 'deepseek-account';

export interface CatalogProviderPreset {
  id: string;
  displayName: string;
  protocol: 'openai' | 'anthropic';
  defaultBaseURL: string;
  envVars: string[];
  envDetected: boolean;
  detectedEnvName?: string;
  defaultModels: string[];
}

export interface ConfiguredModelProvider {
  id: string;
  providerKey: string;
  displayName: string;
  kind: 'deepseek-account' | 'deepseek-official' | 'catalog' | 'custom';
  protocol: LlmProtocolKind;
  baseURL: string;
  models: string[];
  defaultModel: string;
  hasKey: boolean;
  usingEnvVar?: string;
  maskedKey: string;
  usable: boolean;
  builtIn: boolean;
}

export interface SelectableModelOption {
  routeId: string; // `${provider.id}::${modelId}`
  providerId: string;
  providerName: string;
  modelId: string;
  usable: boolean;
}

export interface LlmRegistrySnapshot {
  activeProviderId: string;
  activeModel: string;
  thinkingEnabled: boolean;
  temperature: number;
  maxTokens: number;
  providers: ConfiguredModelProvider[];
  catalogPresets: CatalogProviderPreset[];
  selectableModels: SelectableModelOption[];
  configFilePath: string;
}

// Legacy compatibility view
export interface DeepSeekSettings {
  baseURL: string;
  model: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  thinkingEnabled: boolean;
  temperature: number;
  maxTokens: number;
}

// ==================== Workspaces (Folders) & Persistent Mounted Sessions ====================

export interface WorkspaceFolder {
  id: string;
  name: string;
  folderPath: string;
  description?: string;
  pinned?: boolean;
  expanded: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceSessionSummary {
  id: string;
  workspaceId: string;
  title: string;
  pinned?: boolean;
  archived?: boolean;
  messageCount: number;
  lastPreview: string;
  focusStock: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspaceSessionDetail extends WorkspaceSessionSummary {
  messages: AiChatMessage[];
}

// ==================== Automation / Multi-Step Scheduled Pipelines ====================

export type AutomationTriggerFreq =
  | 'daily'
  | 'weekdays'
  | 'weekly_days'
  | 'interval_minutes'
  | 'interval_hours'
  | 'manual';

export type AutomationActionKind =
  | 'multi_step_pipeline'
  | 'sync_snapshots_and_math'
  | 'sync_10d_parquet_and_math'
  | 'run_ai_skill_to_workspace';

export type AutomationStepKind =
  | 'ths_sync'
  | 'math_model'
  | 'multi_model_set'
  | 'duckdb_sql'
  | 'pool_filter'
  | 'ai_skill_research'
  | 'watchlist_update'
  | 'export_archive';

export type AutomationStepCondition = 'always' | 'if_pool_non_empty' | 'if_pool_empty';

export interface AutomationPipelineStep {
  id: string;
  name: string;
  kind: AutomationStepKind;
  enabled: boolean;
  when?: AutomationStepCondition;
  onError?: 'abort' | 'continue';
  // ths_sync
  syncKind?: SyncTaskKind | 'single_stock_deep_pool';
  syncScope?: 'watchlist' | 'top200' | 'all';
  // math_model / pool_filter
  inputScope?: 'full_market' | 'watchlist' | 'previous_pool';
  mathModelId?: string;
  filterFormula?: string;
  scoreFormula?: string;
  // multi_model_set
  setOperator?: MultiModelSetOperator;
  primaryModelId?: string;
  setModelIds?: string[];
  minHitCount?: number;
  scoreStrategy?: MultiModelScoreStrategy;
  // duckdb_sql
  customSql?: string;
  // sorting & slicing
  sortBy?: string;
  sortOrder?: 'DESC' | 'ASC';
  topN?: number;
  // watchlist_update
  watchlistOp?: 'add' | 'replace' | 'remove';
  // ai_skill_research
  skillCommand?: string;
  prompt?: string;
  // export_archive & workspace target
  targetWorkspaceId?: string;
  exportFormats?: Array<'workspace_session' | 'csv' | 'markdown'>;
  fileNamePrefix?: string;
}

export interface AutomationStepTrace {
  stepId: string;
  stepName: string;
  kind: AutomationStepKind;
  status: 'success' | 'skipped' | 'error';
  durationMs: number;
  poolSizeBefore: number;
  poolSizeAfter: number;
  sampleStocks?: string[];
  outputFiles?: string[];
  detail: string;
}

export interface AutomationDryRunResult {
  ok: boolean;
  traces: AutomationStepTrace[];
  finalCodes: string[];
  summary: string;
  error?: string;
}

export interface AutomationTaskRecord {
  id: string;
  name: string;
  description?: string;
  enabled: boolean;
  frequency: AutomationTriggerFreq;
  timeOfDay: string; // Supports single "15:35" or comma-separated multi-times "09:26, 14:50, 15:35" (Asia/Shanghai)
  daysOfWeek?: number[]; // 0=Sun, 1=Mon ... 6=Sat when frequency === 'weekly_days'
  intervalMinutes?: number;
  intervalHours?: number;
  onlyTradingHours?: boolean; // Restrict interval triggers to 09:15-15:10 Mon-Fri Shanghai time
  actionKind: AutomationActionKind;
  steps?: AutomationPipelineStep[];
  // Legacy single-action fields kept for full backward compatibility
  mathModelId?: string;
  skillCommand?: string;
  prompt?: string;
  targetWorkspaceId?: string;
  autoAddWatchlist?: boolean;
  lastRunAt: number | null;
  lastRunStatus: 'idle' | 'running' | 'success' | 'error';
  lastRunSummary: string | null;
  lastStepTraces?: AutomationStepTrace[];
  lastMatchedCodes?: string[];
  nextRunAt: number | null;
  createdAt: number;
}

export interface UpdaterState {
  currentVersion: string;
  repoUrl: string;
  status:
    | 'idle'
    | 'checking'
    | 'available'
    | 'not-available'
    | 'downloading'
    | 'downloaded'
    | 'error';
  latestVersion?: string;
  releaseNotes?: string;
  releaseDate?: string;
  downloadPercent?: number;
  bytesPerSecond?: number;
  message?: string;
}
