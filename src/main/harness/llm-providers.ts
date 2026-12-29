import crypto from 'node:crypto';
import path from 'node:path';
import type {
  CatalogProviderPreset,
  ConfiguredModelProvider,
  DeepSeekSettings,
  LlmProtocolKind,
  LlmRegistrySnapshot,
  SelectableModelOption,
} from '../../shared/types';
import { JsonStateStore, SecretStore } from '../security/secret-store';
import { DeepSeekOfficialAccountService } from './deepseek-account';

export interface RawCatalogEntry {
  id: string;
  displayName: string;
  protocol: 'openai' | 'anthropic';
  defaultBaseURL: string;
  envVars: string[];
  defaultModels: string[];
}

/**
 * Curated from `E:\code\_github\deepseek-harness\packages\llm\llm-pi-ai\src\provider-data.generated.ts`
 */
export const DSH_PROVIDER_CATALOG: RawCatalogEntry[] = [
  {
    id: 'openai',
    displayName: 'openai (OpenAI)',
    protocol: 'openai',
    defaultBaseURL: 'https://api.openai.com/v1',
    envVars: ['OPENAI_API_KEY'],
    defaultModels: ['gpt-4.1', 'gpt-4o', 'o3-mini'],
  },
  {
    id: 'anthropic',
    displayName: 'anthropic (Claude)',
    protocol: 'anthropic',
    defaultBaseURL: 'https://api.anthropic.com',
    envVars: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    defaultModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest'],
  },
  {
    id: 'moonshotai-cn',
    displayName: 'moonshotai-cn (Kimi 月之暗面)',
    protocol: 'openai',
    defaultBaseURL: 'https://api.moonshot.cn/v1',
    envVars: ['MOONSHOT_API_KEY', 'KIMI_API_KEY'],
    defaultModels: ['kimi-k2-0711-preview', 'moonshot-v1-128k'],
  },
  {
    id: 'qwen-token-plan-cn',
    displayName: 'qwen-cn (通义千问 DashScope)',
    protocol: 'openai',
    defaultBaseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    envVars: ['DASHSCOPE_API_KEY', 'QWEN_TOKEN_PLAN_CN_API_KEY'],
    defaultModels: ['qwen-max', 'qwen-plus', 'qwq-plus'],
  },
  {
    id: 'zai-coding-cn',
    displayName: 'zai-coding-cn (智谱 GLM)',
    protocol: 'openai',
    defaultBaseURL: 'https://open.bigmodel.cn/api/paas/v4',
    envVars: ['ZAI_CODING_CN_API_KEY', 'ZHIPU_API_KEY'],
    defaultModels: ['glm-4.5', 'glm-4-plus'],
  },
  {
    id: 'minimax-cn',
    displayName: 'minimax-cn (MiniMax 稀宇)',
    protocol: 'anthropic',
    defaultBaseURL: 'https://api.minimaxi.com/anthropic',
    envVars: ['MINIMAX_CN_API_KEY'],
    defaultModels: ['MiniMax-M1', 'MiniMax-Text-01'],
  },
  {
    id: 'siliconflow',
    displayName: 'siliconflow (硅基流动)',
    protocol: 'openai',
    defaultBaseURL: 'https://api.siliconflow.cn/v1',
    envVars: ['SILICONFLOW_API_KEY'],
    defaultModels: ['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-R1'],
  },
  {
    id: 'openrouter',
    displayName: 'openrouter (OpenRouter)',
    protocol: 'openai',
    defaultBaseURL: 'https://openrouter.ai/api/v1',
    envVars: ['OPENROUTER_API_KEY'],
    defaultModels: ['deepseek/deepseek-chat-v3-0324', 'anthropic/claude-sonnet-4'],
  },
  {
    id: 'google',
    displayName: 'google (Gemini OpenAI Compatible)',
    protocol: 'openai',
    defaultBaseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    envVars: ['GEMINI_API_KEY'],
    defaultModels: ['gemini-2.5-pro', 'gemini-2.5-flash'],
  },
  {
    id: 'xai',
    displayName: 'xai (Grok)',
    protocol: 'openai',
    defaultBaseURL: 'https://api.x.ai/v1',
    envVars: ['XAI_API_KEY'],
    defaultModels: ['grok-3', 'grok-3-mini'],
  },
  {
    id: 'groq',
    displayName: 'groq',
    protocol: 'openai',
    defaultBaseURL: 'https://api.groq.com/openai/v1',
    envVars: ['GROQ_API_KEY'],
    defaultModels: ['llama-3.3-70b-versatile'],
  },
  {
    id: 'amazon-bedrock',
    displayName: 'amazon-bedrock',
    protocol: 'openai',
    defaultBaseURL: 'https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1',
    envVars: ['AWS_BEARER_TOKEN_BEDROCK'],
    defaultModels: ['anthropic.claude-3-5-sonnet-20241022-v2:0'],
  },
];

interface PersistedProviderProfile {
  id: string;
  providerKey: string;
  displayName: string;
  kind: 'deepseek-official' | 'catalog' | 'custom';
  protocol: 'openai' | 'anthropic';
  baseURL: string;
  models: string[];
  defaultModel: string;
  envVars?: string[];
}

interface StoredRegistryState {
  activeProviderId: string;
  activeModel: string;
  thinkingEnabled: boolean;
  temperature: number;
  maxTokens: number;
  profiles: PersistedProviderProfile[];
}

function detectEnvKey(envVars: string[] = []): { name: string; value: string } | null {
  for (const name of envVars) {
    const val = process.env[name]?.trim();
    if (val) return { name, value: val };
  }
  return null;
}

export class LlmProviderRegistry {
  private secrets: SecretStore;
  private accountService: DeepSeekOfficialAccountService;
  private store: JsonStateStore<StoredRegistryState>;
  private configFilePath: string;

  constructor(deps: {
    dataDir: string;
    secrets: SecretStore;
    accountService: DeepSeekOfficialAccountService;
  }) {
    this.secrets = deps.secrets;
    this.accountService = deps.accountService;
    this.configFilePath = path.join(deps.dataDir, 'llm-providers.json');

    this.store = new JsonStateStore<StoredRegistryState>(deps.dataDir, 'llm-providers.json', {
      activeProviderId: 'deepseek-official',
      activeModel: 'deepseek-chat',
      thinkingEnabled: false,
      temperature: 0.2,
      maxTokens: 4096,
      profiles: [
        {
          id: 'deepseek-official',
          providerKey: 'deepseek',
          displayName: 'DeepSeek',
          kind: 'deepseek-official',
          protocol: 'openai',
          baseURL: 'https://api.deepseek.com',
          models: ['deepseek-chat', 'deepseek-reasoner'],
          defaultModel: 'deepseek-chat',
          envVars: ['DEEPSEEK_API_KEY'],
        },
      ],
    });
  }

  private secretKeyOf(profileId: string): string {
    if (profileId === 'deepseek-official') return 'llm:deepseek:apikey';
    return `llm:provider:${profileId}:apikey`;
  }

  resolveCredentialForProvider(providerId: string): {
    protocol: LlmProtocolKind;
    baseURL: string;
    tokenOrKey: string | null;
    displayName: string;
  } {
    if (providerId === 'deepseek-account') {
      const token = this.accountService.getToken();
      return {
        protocol: 'deepseek-account',
        baseURL: 'https://api.deepseek.com',
        tokenOrKey: token,
        displayName: 'DeepSeek 账号',
      };
    }

    const st = this.store.get();
    const prof = st.profiles.find((p) => p.id === providerId) || st.profiles[0];
    const storedKey = this.secrets.getSecret(this.secretKeyOf(prof.id));
    const envMatch = detectEnvKey(prof.envVars);
    return {
      protocol: prof.protocol,
      baseURL: prof.baseURL,
      tokenOrKey: storedKey || envMatch?.value || null,
      displayName: prof.displayName,
    };
  }

  getSnapshot(): LlmRegistrySnapshot {
    const st = this.store.get();
    const accountState = this.accountService.getState();

    // Row 1: Always DeepSeek Official Account (matching DSH Models page Row 1!)
    const accountProvider: ConfiguredModelProvider = {
      id: 'deepseek-account',
      providerKey: 'deepseek-account',
      displayName: 'DeepSeek 账号',
      kind: 'deepseek-account',
      protocol: 'deepseek-account',
      baseURL: 'https://api.deepseek.com',
      models: ['deepseek-flash', 'deepseek-v4-pro'],
      defaultModel: 'deepseek-flash',
      hasKey: accountState.signedIn,
      maskedKey: accountState.signedIn ? '已登录绑定' : '未登录',
      usable: accountState.signedIn,
      builtIn: true,
    };

    const profileProviders: ConfiguredModelProvider[] = st.profiles.map((p) => {
      const storedKey = this.secrets.getSecret(this.secretKeyOf(p.id));
      const envMatch = !storedKey ? detectEnvKey(p.envVars) : null;
      const effectiveKey = storedKey || envMatch?.value || null;
      return {
        id: p.id,
        providerKey: p.providerKey,
        displayName: p.displayName,
        kind: p.kind,
        protocol: p.protocol,
        baseURL: p.baseURL,
        models: p.models.length > 0 ? p.models : [p.defaultModel],
        defaultModel: p.defaultModel,
        hasKey: Boolean(effectiveKey),
        usingEnvVar: envMatch?.name,
        maskedKey: storedKey
          ? SecretStore.maskSecret(storedKey)
          : envMatch
            ? `环境变量 (${envMatch.name})`
            : '未配置',
        usable: Boolean(effectiveKey),
        builtIn: p.id === 'deepseek-official',
      };
    });

    const allProviders = [accountProvider, ...profileProviders];

    // Auto-select first usable provider if current active provider is not usable
    let activeProviderId = st.activeProviderId;
    let activeModel = st.activeModel;
    const currentObj = allProviders.find((p) => p.id === activeProviderId);
    if (!currentObj || (!currentObj.usable && allProviders.some((p) => p.usable))) {
      const firstUsable = allProviders.find((p) => p.usable)!;
      activeProviderId = firstUsable.id;
      activeModel = firstUsable.defaultModel;
    }

    const selectableModels: SelectableModelOption[] = [];
    for (const prov of allProviders) {
      for (const m of prov.models) {
        selectableModels.push({
          routeId: `${prov.id}::${m}`,
          providerId: prov.id,
          providerName: prov.displayName,
          modelId: m,
          usable: prov.usable,
        });
      }
    }

    const catalogPresets: CatalogProviderPreset[] = DSH_PROVIDER_CATALOG.map((c) => {
      const env = detectEnvKey(c.envVars);
      return {
        id: c.id,
        displayName: c.displayName,
        protocol: c.protocol,
        defaultBaseURL: c.defaultBaseURL,
        envVars: c.envVars,
        envDetected: Boolean(env),
        detectedEnvName: env?.name,
        defaultModels: c.defaultModels,
      };
    });

    return {
      activeProviderId,
      activeModel,
      thinkingEnabled: st.thinkingEnabled,
      temperature: st.temperature,
      maxTokens: st.maxTokens,
      providers: allProviders,
      catalogPresets,
      selectableModels,
      configFilePath: this.configFilePath,
    };
  }

  selectActiveRoute(providerId: string, modelId?: string, thinkingEnabled?: boolean): LlmRegistrySnapshot {
    const snap = this.getSnapshot();
    const prov = snap.providers.find((p) => p.id === providerId) || snap.providers[0];
    this.store.update({
      activeProviderId: prov.id,
      activeModel: modelId || prov.defaultModel,
      ...(thinkingEnabled !== undefined ? { thinkingEnabled } : {}),
    });
    return this.getSnapshot();
  }

  upsertProvider(input: {
    id?: string;
    kind: 'deepseek-official' | 'catalog' | 'custom';
    providerKey: string;
    displayName: string;
    protocol: 'openai' | 'anthropic';
    baseURL: string;
    apiKey?: string;
    models: string[];
    defaultModel?: string;
    setActive?: boolean;
  }): LlmRegistrySnapshot {
    const st = this.store.get();
    const catalogMatch = DSH_PROVIDER_CATALOG.find((c) => c.id === input.providerKey);
    const id =
      input.id ||
      (input.kind === 'deepseek-official'
        ? 'deepseek-official'
        : `${input.providerKey}-${crypto.randomUUID().slice(0, 6)}`);

    const cleanModels = input.models.map((m) => m.trim()).filter(Boolean);
    const defaultModel =
      input.defaultModel?.trim() ||
      cleanModels[0] ||
      catalogMatch?.defaultModels[0] ||
      'deepseek-chat';

    const record: PersistedProviderProfile = {
      id,
      providerKey: input.providerKey,
      displayName: input.displayName.trim() || catalogMatch?.displayName || input.providerKey,
      kind: input.kind,
      protocol: input.protocol,
      baseURL: input.baseURL.trim() || catalogMatch?.defaultBaseURL || 'https://api.openai.com/v1',
      models: cleanModels.length > 0 ? cleanModels : [defaultModel],
      defaultModel,
      envVars:
        id === 'deepseek-official'
          ? ['DEEPSEEK_API_KEY']
          : catalogMatch?.envVars,
    };

    if (input.apiKey !== undefined) {
      if (input.apiKey.trim()) {
        this.secrets.setSecret(this.secretKeyOf(id), input.apiKey.trim());
      } else if (input.id) {
        // Leave existing secret intact when editing other fields with blank password box unless explicitly cleared
      }
    }

    const exists = st.profiles.some((p) => p.id === id);
    const nextProfiles = exists
      ? st.profiles.map((p) => (p.id === id ? record : p))
      : [...st.profiles, record];

    this.store.update({
      profiles: nextProfiles,
      ...(input.setActive
        ? { activeProviderId: id, activeModel: record.defaultModel }
        : {}),
    });
    return this.getSnapshot();
  }

  removeProvider(id: string): LlmRegistrySnapshot {
    if (id === 'deepseek-official' || id === 'deepseek-account') {
      throw new Error('内置 DeepSeek 官方通道不可删除');
    }
    const st = this.store.get();
    this.secrets.deleteSecret(this.secretKeyOf(id));
    const nextProfiles = st.profiles.filter((p) => p.id !== id);
    const fallbackActive =
      st.activeProviderId === id ? 'deepseek-official' : st.activeProviderId;
    this.store.update({
      profiles: nextProfiles,
      activeProviderId: fallbackActive,
    });
    return this.getSnapshot();
  }

  // Legacy compatibility wrappers
  getLegacyDeepSeekSettings(): DeepSeekSettings {
    const snap = this.getSnapshot();
    const official = snap.providers.find((p) => p.id === 'deepseek-official')!;
    const account = snap.providers.find((p) => p.id === 'deepseek-account')!;
    const anyUsable = snap.providers.some((p) => p.usable);
    return {
      baseURL: official.baseURL,
      model: snap.activeModel,
      hasApiKey: anyUsable,
      maskedApiKey: account.usable ? 'DeepSeek 账号已登录' : official.maskedKey,
      thinkingEnabled: snap.thinkingEnabled,
      temperature: snap.temperature,
      maxTokens: snap.maxTokens,
    };
  }

  updateLegacyDeepSeekSettings(patch: {
    baseURL?: string;
    model?: string;
    apiKey?: string;
    thinkingEnabled?: boolean;
    temperature?: number;
    maxTokens?: number;
  }): DeepSeekSettings {
    const st = this.store.get();
    const official = st.profiles.find((p) => p.id === 'deepseek-official')!;
    if (patch.apiKey !== undefined) {
      if (patch.apiKey.trim()) {
        this.secrets.setSecret(this.secretKeyOf('deepseek-official'), patch.apiKey.trim());
      } else {
        this.secrets.deleteSecret(this.secretKeyOf('deepseek-official'));
      }
    }
    const updatedOfficial: PersistedProviderProfile = {
      ...official,
      baseURL: patch.baseURL?.trim() || official.baseURL,
      defaultModel: patch.model?.trim() || official.defaultModel,
    };
    this.store.update({
      profiles: st.profiles.map((p) => (p.id === 'deepseek-official' ? updatedOfficial : p)),
      ...(patch.model ? { activeModel: patch.model.trim() } : {}),
      ...(patch.thinkingEnabled !== undefined ? { thinkingEnabled: patch.thinkingEnabled } : {}),
      ...(patch.temperature !== undefined ? { temperature: patch.temperature } : {}),
      ...(patch.maxTokens !== undefined ? { maxTokens: patch.maxTokens } : {}),
    });
    return this.getLegacyDeepSeekSettings();
  }
}
