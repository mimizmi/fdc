import crypto from 'node:crypto';
import type {
  AiChatMessage,
  AiScreeningDeliverable,
  AiToolCallTrace,
  DeepSeekSettings,
} from '../../shared/types';
import { JsonStateStore, SecretStore } from '../security/secret-store';
import { PluginRegistry } from './plugin-registry';
import { SkillRegistry } from './skill-registry';

export const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com';

interface StoredLlmConfig {
  baseURL: string;
  model: string;
  thinkingEnabled: boolean;
  temperature: number;
  maxTokens: number;
}

export type AiStreamEvent =
  | { type: 'start'; messageId: string; activeSkill?: string }
  | { type: 'reasoning-delta'; messageId: string; delta: string }
  | { type: 'content-delta'; messageId: string; delta: string }
  | { type: 'tool-trace'; messageId: string; trace: AiToolCallTrace }
  | { type: 'deliverable'; messageId: string; deliverable: AiScreeningDeliverable }
  | { type: 'done'; messageId: string; message: AiChatMessage }
  | { type: 'error'; messageId: string; error: string };

interface OpenAiToolCallAccumulator {
  id: string;
  name: string;
  argumentsText: string;
}

function normalizeChatCompletionsUrl(baseURL: string): string {
  const clean = baseURL.trim().replace(/\/+$/, '') || DEFAULT_DEEPSEEK_BASE_URL;
  if (clean.endsWith('/chat/completions')) return clean;
  if (clean.endsWith('/v1') || clean.endsWith('/beta')) return `${clean}/chat/completions`;
  return `${clean}/chat/completions`;
}

function normalizeModelsUrl(baseURL: string): string {
  const clean = baseURL.trim().replace(/\/+$/, '') || DEFAULT_DEEPSEEK_BASE_URL;
  if (clean.endsWith('/models')) return clean;
  if (clean.endsWith('/v1')) return `${clean}/models`;
  return `${clean}/models`;
}

export class DeepSeekAgentService {
  private secrets: SecretStore;
  private configStore: JsonStateStore<StoredLlmConfig>;
  private plugins: PluginRegistry;
  private skills: SkillRegistry;
  private activeAbort: AbortController | null = null;

  constructor(deps: {
    dataDir: string;
    secrets: SecretStore;
    plugins: PluginRegistry;
    skills: SkillRegistry;
  }) {
    this.secrets = deps.secrets;
    this.plugins = deps.plugins;
    this.skills = deps.skills;
    this.configStore = new JsonStateStore<StoredLlmConfig>(deps.dataDir, 'deepseek-llm.json', {
      baseURL: DEFAULT_DEEPSEEK_BASE_URL,
      model: 'deepseek-chat',
      thinkingEnabled: true,
      temperature: 0.2,
      maxTokens: 4096,
    });
  }

  private getApiKey(): string | null {
    return (
      this.secrets.getSecret('llm:deepseek:apikey') ||
      process.env.DEEPSEEK_API_KEY?.trim() ||
      null
    );
  }

  getSettings(): DeepSeekSettings {
    const cfg = this.configStore.get();
    const key = this.getApiKey();
    return {
      baseURL: cfg.baseURL,
      model: cfg.model,
      hasApiKey: Boolean(key),
      maskedApiKey: SecretStore.maskSecret(key),
      thinkingEnabled: cfg.thinkingEnabled,
      temperature: cfg.temperature,
      maxTokens: cfg.maxTokens,
    };
  }

  updateSettings(patch: {
    baseURL?: string;
    model?: string;
    apiKey?: string;
    thinkingEnabled?: boolean;
    temperature?: number;
    maxTokens?: number;
  }): DeepSeekSettings {
    if (patch.apiKey !== undefined) {
      if (patch.apiKey.trim()) {
        this.secrets.setSecret('llm:deepseek:apikey', patch.apiKey.trim());
      } else {
        this.secrets.deleteSecret('llm:deepseek:apikey');
      }
    }
    const cur = this.configStore.get();
    this.configStore.update({
      baseURL: patch.baseURL !== undefined ? patch.baseURL.trim() || DEFAULT_DEEPSEEK_BASE_URL : cur.baseURL,
      model: patch.model !== undefined ? patch.model.trim() || 'deepseek-chat' : cur.model,
      thinkingEnabled: patch.thinkingEnabled !== undefined ? patch.thinkingEnabled : cur.thinkingEnabled,
      temperature: patch.temperature !== undefined ? patch.temperature : cur.temperature,
      maxTokens: patch.maxTokens !== undefined ? patch.maxTokens : cur.maxTokens,
    });
    return this.getSettings();
  }

  async discoverModels(): Promise<{ ok: boolean; models: string[]; error?: string }> {
    const key = this.getApiKey();
    if (!key) {
      return { ok: false, models: ['deepseek-chat', 'deepseek-reasoner'], error: '尚未配置 DeepSeek API Key' };
    }
    const cfg = this.configStore.get();
    try {
      const resp = await fetch(normalizeModelsUrl(cfg.baseURL), {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as { data?: Array<{ id: string }> };
      const ids = (json.data ?? []).map((m) => m.id).filter(Boolean);
      return {
        ok: true,
        models: ids.length > 0 ? ids : ['deepseek-chat', 'deepseek-reasoner'],
      };
    } catch (err) {
      return {
        ok: false,
        models: ['deepseek-chat', 'deepseek-reasoner'],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  abortCurrentRun(): boolean {
    if (!this.activeAbort) return false;
    this.activeAbort.abort();
    this.activeAbort = null;
    return true;
  }

  private buildSystemPrompt(preloadedSkillContent?: { name: string; title: string; body: string }): string {
    const enabledSkills = this.skills.listSummaries().filter((s) => s.enabled);
    const skillCatalogText =
      enabledSkills.length > 0
        ? enabledSkills
            .map(
              (s) =>
                `- \`${s.name}\` (${s.slashCommand} · ${s.title}): ${s.description}`,
            )
            .join('\n')
        : '（暂无启用的 Skill）';

    let prompt = `你是 FDC（扶摇金融决策工作台）内置的 AI 量化与基本面投研助手，架构灵感源自 DeepSeek Harness（Everything is a Plugin + Progressive Skills）。

## 核心行为准则（严禁违反）
1. **数据零幻觉原则**：所有股票代码、价格、涨跌幅、估值（PE/PB/PS/PCF）、ROE、毛利率、增速与财务三表金额，**必须**通过调用已启用的插件工具（如 \`run_math_screener\`、\`inspect_stock_financials\`、\`query_duckdb_sql\`、\`search_hithink_tickers\`）从本地 DuckDB 数仓或同花顺官方 API 实时读取！上游为 \`null\` 时如实表述为“未披露”，绝不自行编造数字。
2. **渐进式技能体系 (Progressive Disclosure)**：当用户的选股或分析需求契合下方某个 Skill 时，先调用 \`load_skill\` 加载其完整规程再执行。
3. **结构化交付**：凡涉及股票筛选、推荐候选池或多股对比，在完成数据核验后**必须调用 \`publish_screening_result\` 工具**，以便工作台渲染可一键点击联动 K 线与财务三表的交互式选股卡片。
4. **表达克制清晰**：分析结论客观、结构化，突出核心驱动因子与反面风险点（不构成投资承诺）。

## 当前可用 Skills 目录（摘要级）
${skillCatalogText}
`;

    if (preloadedSkillContent) {
      prompt += `\n## 用户已显式激活 Skill: ${preloadedSkillContent.title} (\`${preloadedSkillContent.name}\`)\n以下是该 Skill 的完整执行规程，请严格遵照执行：\n\n${preloadedSkillContent.body}\n`;
    }

    return prompt;
  }

  async runChatTurn(
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    userPrompt: string,
    contextStockCode: string | null,
    emit: (evt: AiStreamEvent) => void,
  ): Promise<AiChatMessage> {
    const messageId = crypto.randomUUID();
    const apiKey = this.getApiKey();
    if (!apiKey) {
      const errMsg =
        '尚未配置 DeepSeek 官方 API Key。请前往左下角「系统设置」填入你的 DeepSeek API Key（或设置环境变量 DEEPSEEK_API_KEY）。';
      emit({ type: 'error', messageId, error: errMsg });
      throw new Error(errMsg);
    }

    // Detect explicit /skill slash command trigger at start of prompt (DSH input-trigger behavior)
    let activeSkill: string | undefined;
    let preloadedSkill: { name: string; title: string; body: string } | undefined;
    let effectiveUserPrompt = userPrompt.trim();

    const slashMatch = effectiveUserPrompt.match(/^\/([a-zA-Z0-9_-]+)(?:\s+(.*))?$/s);
    if (slashMatch) {
      const found = this.skills.getSkill(slashMatch[1]);
      if (found && found.enabled) {
        activeSkill = found.name;
        preloadedSkill = { name: found.name, title: found.title, body: found.markdownBody };
        const rest = (slashMatch[2] ?? '').trim();
        effectiveUserPrompt = rest
          ? `[已调用技能 /${found.name}] ${rest}`
          : `请按照「${found.title}」技能规程，在当前数据库中执行一轮完整的股票筛选与深度点评。`;
      }
    }

    if (contextStockCode) {
      effectiveUserPrompt = `[当前工作台焦点标的: ${contextStockCode}]\n${effectiveUserPrompt}`;
    }

    this.activeAbort?.abort();
    const controller = new AbortController();
    this.activeAbort = controller;

    emit({ type: 'start', messageId, activeSkill });

    const cfg = this.configStore.get();
    const effectiveModel =
      cfg.thinkingEnabled && cfg.model === 'deepseek-chat'
        ? 'deepseek-reasoner'
        : cfg.model;
    const isReasoner = effectiveModel.includes('reasoner');

    const tools = this.plugins.getEnabledOpenAiTools();
    const wireMessages: Array<Record<string, any>> = [
      { role: 'system', content: this.buildSystemPrompt(preloadedSkill) },
      ...history.slice(-10).map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: effectiveUserPrompt },
    ];

    let fullContent = '';
    let fullReasoning = '';
    const toolTraces: AiToolCallTrace[] = [];
    let latestDeliverable: AiScreeningDeliverable | undefined;

    try {
      const maxLoops = 8;
      for (let step = 0; step < maxLoops; step++) {
        const payload: Record<string, any> = {
          model: effectiveModel,
          messages: wireMessages,
          stream: true,
          max_tokens: cfg.maxTokens || 4096,
        };
        if (!isReasoner) {
          payload.temperature = cfg.temperature ?? 0.2;
        }
        if (tools.length > 0) {
          payload.tools = tools;
        }

        const resp = await fetch(normalizeChatCompletionsUrl(cfg.baseURL), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        if (!resp.ok || !resp.body) {
          let detail = `HTTP ${resp.status}`;
          try {
            const errJson = await resp.json();
            detail = errJson?.error?.message || JSON.stringify(errJson);
          } catch {
            // ignore
          }
          throw new Error(`DeepSeek API 调用失败: ${detail}`);
        }

        const stepResult = await this.consumeSseStream(resp.body, (delta) => {
          if (delta.reasoning) {
            fullReasoning += delta.reasoning;
            emit({ type: 'reasoning-delta', messageId, delta: delta.reasoning });
          }
          if (delta.content) {
            fullContent += delta.content;
            emit({ type: 'content-delta', messageId, delta: delta.content });
          }
        });

        if (stepResult.toolCalls.length === 0) {
          break;
        }

        // Preserve reasoning_content on assistant tool-call turn (required by DeepSeek official deepseek-reasoner!)
        const assistantTurn: Record<string, any> = {
          role: 'assistant',
          content: stepResult.content || '',
          tool_calls: stepResult.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: tc.argumentsText || '{}',
            },
          })),
        };
        if (isReasoner) {
          assistantTurn.reasoning_content = stepResult.reasoning || '';
        }
        wireMessages.push(assistantTurn);

        // Execute each requested plugin tool
        for (const tc of stepResult.toolCalls) {
          let parsedArgs: Record<string, any> = {};
          try {
            parsedArgs = tc.argumentsText ? JSON.parse(tc.argumentsText) : {};
          } catch {
            parsedArgs = {};
          }

          const trace: AiToolCallTrace = {
            id: tc.id || crypto.randomUUID(),
            pluginId: 'resolving...',
            toolName: tc.name,
            argsPreview: JSON.stringify(parsedArgs).slice(0, 140),
            status: 'running',
          };
          toolTraces.push(trace);
          emit({ type: 'tool-trace', messageId, trace: { ...trace } });

          const t0 = Date.now();
          try {
            const { pluginId, output } = await this.plugins.invokeTool(tc.name, parsedArgs, {
              onDeliverable: (deliv) => {
                latestDeliverable = deliv;
                emit({ type: 'deliverable', messageId, deliverable: deliv });
              },
              onSkillActivated: (skName) => {
                activeSkill = skName;
              },
            });

            trace.pluginId = pluginId;
            trace.status = 'done';
            trace.durationMs = Date.now() - t0;
            trace.resultSummary = summarizeToolOutput(tc.name, output);
            emit({ type: 'tool-trace', messageId, trace: { ...trace } });

            wireMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify(output),
            });
          } catch (toolErr) {
            const errStr = toolErr instanceof Error ? toolErr.message : String(toolErr);
            trace.status = 'error';
            trace.durationMs = Date.now() - t0;
            trace.resultSummary = errStr;
            emit({ type: 'tool-trace', messageId, trace: { ...trace } });

            wireMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: JSON.stringify({ ok: false, error: errStr }),
            });
          }
        }
      }

      const finalMessage: AiChatMessage = {
        id: messageId,
        role: 'assistant',
        content: fullContent.trim() || (latestDeliverable ? '已完成筛选并生成上方选股决策卡。' : '已完成分析。'),
        reasoning: fullReasoning.trim() || undefined,
        activeSkill,
        toolTraces: toolTraces.length > 0 ? toolTraces : undefined,
        deliverable: latestDeliverable,
        createdAt: Date.now(),
      };
      emit({ type: 'done', messageId, message: finalMessage });
      return finalMessage;
    } catch (err) {
      const msg = controller.signal.aborted
        ? '已停止生成'
        : err instanceof Error
          ? err.message
          : String(err);
      emit({ type: 'error', messageId, error: msg });
      throw err;
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }
  }

  private async consumeSseStream(
    stream: ReadableStream<Uint8Array>,
    onDelta: (d: { reasoning?: string; content?: string }) => void,
  ): Promise<{
    reasoning: string;
    content: string;
    toolCalls: OpenAiToolCallAccumulator[];
  }> {
    const reader = stream.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let reasoning = '';
    let content = '';
    const toolMap = new Map<number, OpenAiToolCallAccumulator>();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.startsWith('data:')) continue;
        const payloadStr = line.slice(5).trim();
        if (payloadStr === '[DONE]') continue;

        try {
          const chunk = JSON.parse(payloadStr);
          const delta = chunk?.choices?.[0]?.delta;
          if (!delta) continue;

          if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
            reasoning += delta.reasoning_content;
            onDelta({ reasoning: delta.reasoning_content });
          }
          if (typeof delta.content === 'string' && delta.content.length > 0) {
            content += delta.content;
            onDelta({ content: delta.content });
          }
          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = typeof tc.index === 'number' ? tc.index : 0;
              const existing = toolMap.get(idx) ?? {
                id: tc.id || `call_${idx}_${Date.now()}`,
                name: '',
                argumentsText: '',
              };
              if (tc.id) existing.id = tc.id;
              if (tc.function?.name) existing.name += tc.function.name;
              if (tc.function?.arguments) existing.argumentsText += tc.function.arguments;
              toolMap.set(idx, existing);
            }
          }
        } catch {
          // ignore partial JSON comment frames
        }
      }
    }

    return {
      reasoning,
      content,
      toolCalls: Array.from(toolMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map((e) => e[1])
        .filter((t) => Boolean(t.name)),
    };
  }
}

function summarizeToolOutput(toolName: string, output: any): string {
  if (!output || typeof output !== 'object') return '执行成功';
  if (output.ok === false && output.error) return `提示: ${output.error}`;
  if (toolName === 'load_skill') return `已加载技能规程「${output.title || output.name}」`;
  if (toolName === 'run_math_screener') {
    return `全市场命中 ${output.totalMatched ?? 0} 只股票，返回前 ${(output.candidates ?? []).length} 只`;
  }
  if (toolName === 'inspect_stock_financials') {
    return `已调取 ${output.count ?? 0} 只标的的三表与24项财务指标`;
  }
  if (toolName === 'publish_screening_result') {
    return `已生成「${output.deliveredCount ?? 0} 只精选股」交互决策卡`;
  }
  if (toolName === 'query_duckdb_sql') {
    return `SQL 分析返回 ${output.rowCount ?? 0} 行记录`;
  }
  return '执行完成';
}
