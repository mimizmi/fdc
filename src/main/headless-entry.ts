// Headless exports for automated Node verification tests (no Electron dependency required)
export { FdcDuckDB } from './db/duckdb-engine';
export { seedDemoUniverse } from './db/seed-demo';
export { MathScreenerEngine, compileFormulaToDuckSql } from './screener/math-engine';
export { SecretStore } from './security/secret-store';
export { ThsAccountPool } from './ths/account-pool';
export { ThsSyncService } from './ths/sync-service';
export { SkillRegistry } from './harness/skill-registry';
export { PluginRegistry } from './harness/plugin-registry';
export { DeepSeekOfficialAccountService } from './harness/deepseek-account';
export { LlmProviderRegistry, DSH_PROVIDER_CATALOG } from './harness/llm-providers';
export { DeepSeekAgentService } from './harness/deepseek-agent';
export { WorkspaceSessionManager } from './workspace/workspace-manager';
export { AutomationSchedulerService } from './automation/automation-scheduler';
