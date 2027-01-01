import crypto from 'node:crypto';
import type {
  AiChatMessage,
  AiCreatedExtensionArtifact,
  AiExecutedScreeningPayload,
  AiScreeningDeliverable,
  AiToolCallTrace,
  DeepSeekSettings,
} from '../../shared/types';
import { buildDeepSeekAccountInferenceHeaders } from './deepseek-account';
import { LlmProviderRegistry } from './llm-providers';
import { PluginRegistry } from './plugin-registry';
import { SkillRegistry } from './skill-registry';

export type AiStreamEvent =
  | { type: 'start'; sessionId?: string; messageId: string; activeSkill?: string; providerLabel?: string }
  | { type: 'reasoning-delta'; sessionId?: string; messageId: string; delta: string }
  | { type: 'content-delta'; sessionId?: string; messageId: string; delta: string }
  | { type: 'tool-trace'; sessionId?: string; messageId: string; trace: AiToolCallTrace }
  | { type: 'deliverable'; sessionId?: string; messageId: string; deliverable: AiScreeningDeliverable }
  | { type: 'executed-screening'; sessionId?: string; messageId: string; payload: AiExecutedScreeningPayload }
  | { type: 'extension-created'; sessionId?: string; messageId: string; artifact: AiCreatedExtensionArtifact }
  | { type: 'done'; sessionId?: string; messageId: string; message: AiChatMessage }
  | { type: 'error'; sessionId?: string; messageId: string; error: string };

interface GenericToolCall {
  id: string;
  name: string;
  argumentsText: string;
}

function normalizeOpenAiChatUrl(baseURL: string): string {
  const clean = baseURL.trim().replace(/\/+$/, '') || 'https://api.deepseek.com';
  if (clean.endsWith('/chat/completions')) return clean;
  return `${clean}/chat/completions`;
}

function normalizeOpenAiModelsUrl(baseURL: string): string {
  const clean = baseURL.trim().replace(/\/+$/, '') || 'https://api.deepseek.com';
  if (clean.endsWith('/models')) return clean;
  return `${clean}/models`;
}

function normalizeMessagesUrl(baseURL: string): string {
  const clean = baseURL.trim().replace(/\/+$/, '') || 'https://api.deepseek.com';
  if (clean.endsWith('/messages')) return clean;
  if (clean.endsWith('/v1')) return `${clean}/messages`;
  return `${clean}/v1/messages`;
}

function buildAutoDeliverableFromScreening(
  executed: AiExecutedScreeningPayload,
  activeSkill?: string,
): AiScreeningDeliverable {
  const top = executed.rows.slice(0, 10);
  const formulaDesc = [
    executed.filterFormula ? `过滤: ${executed.filterFormula}` : '',
    executed.scoreFormula ? `打分: ${executed.scoreFormula}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  return {
    title: `量化引擎实测命中精选池（共匹配 ${executed.totalMatched} 只）`,
    methodology: formulaDesc || '基于本地 DuckDB 全维因子横截面实时检索',
    skillUsed: activeSkill,
    generatedFormula: executed.filterFormula || undefined,
    scoreFormula: executed.scoreFormula || undefined,
    totalMatched: executed.totalMatched,
    autoSynthesized: true,
    createdAt: Date.now(),
    picks: top.map((r, idx) => ({
      thscode: r.thscode,
      name: r.name,
      tag:
        r.model_score !== null && r.model_score !== undefined
          ? `综合分 ${r.model_score.toFixed(1)} · ${r.industry || 'A股'}`
          : r.industry || '量化命中',
      conviction: idx < 3 ? 'high' : idx < 7 ? 'medium' : 'watch',
      thesis: [
        r.pe_ttm !== null ? `PE(TTM) ${r.pe_ttm.toFixed(1)}` : null,
        r.roe !== null ? `ROE ${r.roe.toFixed(1)}%` : null,
        r.net_profit_yoy !== null ? `净利同比 ${r.net_profit_yoy.toFixed(1)}%` : null,
        r.ret_20d !== null ? `20日涨跌 ${r.ret_20d > 0 ? '+' : ''}${r.ret_20d.toFixed(1)}%` : null,
      ]
        .filter(Boolean)
        .join('，'),
      riskNote:
        r.debt_to_assets !== null
          ? `资产负债率 ${r.debt_to_assets.toFixed(1)}%，净利现金含量 ${
              r.net_profit_cash_content !== null ? `${r.net_profit_cash_content.toFixed(0)}%` : '--'
            }`
          : '点击右侧展开K线与三表核查详细财报口径',
      metricsSnapshot: {
        price: r.last_price,
        changePct: r.price_change_ratio_pct,
        pe: r.pe_ttm,
        roe: r.roe,
        profitYoy: r.net_profit_yoy,
      },
    })),
  };
}

export class DeepSeekAgentService {
  private registry: LlmProviderRegistry;
  private plugins: PluginRegistry;
  private skills: SkillRegistry;
  private activeAbort: AbortController | null = null;

  constructor(deps: {
    registry: LlmProviderRegistry;
    plugins: PluginRegistry;
    skills: SkillRegistry;
  }) {
    this.registry = deps.registry;
    this.plugins = deps.plugins;
    this.skills = deps.skills;
  }

  getSettings(): DeepSeekSettings {
    return this.registry.getLegacyDeepSeekSettings();
  }

  updateSettings(
    patch: Partial<{
      baseURL: string;
      model: string;
      apiKey: string;
      thinkingEnabled: boolean;
      temperature: number;
      maxTokens: number;
    }>,
  ): DeepSeekSettings {
    return this.registry.updateLegacyDeepSeekSettings(patch);
  }

  async discoverModels(
    providerId?: string,
  ): Promise<{ ok: boolean; models: string[]; error?: string }> {
    const snap = this.registry.getSnapshot();
    const targetId = providerId || snap.activeProviderId;
    const cred = this.registry.resolveCredentialForProvider(targetId);

    if (!cred.tokenOrKey) {
      return {
        ok: false,
        models: ['deepseek-chat', 'deepseek-reasoner'],
        error: `提供商「${cred.displayName}」尚未配置密钥或登录账号`,
      };
    }

    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (cred.protocol === 'deepseek-account') {
        Object.assign(headers, buildDeepSeekAccountInferenceHeaders(cred.tokenOrKey));
      } else if (cred.protocol === 'anthropic') {
        headers['x-api-key'] = cred.tokenOrKey;
        headers['anthropic-version'] = '2023-06-01';
      } else {
        headers.Authorization = `Bearer ${cred.tokenOrKey}`;
      }

      const url =
        cred.protocol === 'deepseek-account'
          ? 'https://api.deepseek.com/v1/models'
          : normalizeOpenAiModelsUrl(cred.baseURL);

      const resp = await fetch(url, { headers });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as { data?: Array<{ id: string }> };
      const ids = (json.data ?? []).map((m) => m.id).filter(Boolean);
      return { ok: true, models: ids.length > 0 ? ids : ['deepseek-chat', 'deepseek-reasoner'] };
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

  private buildSystemPrompt(
    preloadedSkillContent?: { name: string; title: string; body: string },
    workspaceInfo?: { name: string; folderPath: string },
  ): string {
    const enabledSkills = this.skills.listSummaries().filter((s) => s.enabled);
    const skillCatalogText =
      enabledSkills.length > 0
        ? enabledSkills
            .map((s) => `- \`${s.name}\` (${s.slashCommand} · ${s.title}): ${s.description}`)
            .join('\n')
        : '（暂无启用的 Skill）';

    let prompt = `你是 FDC（扶摇金融决策工作台）内置的 AI 量化投研与扩展构建智能体，完整复刻 DeepSeek Harness（Everything is a Plugin + Progressive Skills + Creator Mode）。

## 核心行为准则（严禁违反）
1. **数据零幻觉原则**：所有股票代码、价格、涨跌幅、估值（PE/PB/PS/PCF）、ROE、毛利率、增速与财务三表金额，**必须**调用工具（\`run_math_screener\`、\`inspect_stock_financials\`、\`query_duckdb_sql\`、\`search_hithink_tickers\`）从本地 DuckDB 数仓或同花顺 API 读取！上游为 \`null\` 时如实写“未披露”。
2. **自然语言构建 Skills、Plugins 与多步骤自动化流水线 (Creator & Automation 能力)**：
   - 当用户提出“创建一个选股 Skill / 技能”“做一个监控插件 / 看板 / 工具”时，**先调用 \`inspect_extension_runtime\`**，再调用 \`create_or_update_skill\` 或 \`create_or_update_plugin\` 完成实测与热安装！
   - 当用户提出“创建一个定时/自动化任务”“每天盘前/盘后自动同步并选股”“编排一个多步骤自动化流水线”或使用 \`/automation-architect\` 时，**先调用 \`inspect_automation_capabilities\` 查看已保存量化模型、工作区与 8 类步骤契约**，再调用 \`create_or_update_automation_task\` 编排多步骤漏斗（支持数据同步、单模型、多模型交并补 \`multi_model_set\`、SQL、二次过滤排雷、AI 技能复核、自选股维护与 CSV/Markdown 导出归档）并自动完成实测落盘！
   - 当用户要求对多个量化模型做交集、并集、差集或补集对比时，可直接调用 \`run_multi_model_set_screener\`。
3. **选股结果强交付原则**：
   - 凡涉及选股、筛选、推荐候选池或多股对比，在运行 \`run_math_screener\` / \`query_duckdb_sql\` 拿到候选股后，**必须调用 \`publish_screening_result\`**（填入 \`generatedFormula\` 与 \`scoreFormula\` 及每只精选股的 \`thesis\` 和 \`riskNote\`），确保结果直接落地为工作台可交互选股交付卡！
4. **渐进式技能体系**：当需求契合下方某个 Skill 时，先调用 \`load_skill\` 加载完整规程再执行。
${workspaceInfo ? `\n## 当前挂载工作区\n- 工作目录名称：${workspaceInfo.name}\n- 本地隔离路径：${workspaceInfo.folderPath}\n` : ''}
## 当前可用 Skills 目录（摘要级）
${skillCatalogText}
`;

    if (preloadedSkillContent) {
      prompt += `\n## 用户已激活 Skill: ${preloadedSkillContent.title} (\`${preloadedSkillContent.name}\`)\n请严格按以下规程执行：\n\n${preloadedSkillContent.body}\n`;
    }
    return prompt;
  }

  async runChatTurn(
    history: Array<{ role: 'user' | 'assistant'; content: string }>,
    userPrompt: string,
    contextStockCode: string | null,
    emit: (evt: AiStreamEvent) => void,
    options: {
      sessionId?: string;
      workspace?: { name: string; folderPath: string };
      overrideProviderId?: string;
      overrideModelId?: string;
      creatorMode?: boolean;
      /** Scheduled pipeline turns must not abort, or be aborted as, the user's interactive chat. */
      background?: boolean;
    } = {},
  ): Promise<AiChatMessage> {
    const messageId = crypto.randomUUID();
    const snap = this.registry.getSnapshot();
    const providerId = options.overrideProviderId || snap.activeProviderId;
    const cred = this.registry.resolveCredentialForProvider(providerId);
    let modelId = options.overrideModelId || snap.activeModel;

    if (!cred.tokenOrKey) {
      const errMsg =
        providerId === 'deepseek-account'
          ? '尚未登录 DeepSeek 官方账号。请点击左下角打开「设置 → 账号与余额 / 模型」，直接登录绑定 DeepSeek 官方账号或填入模型提供商 API 密钥。'
          : `提供商「${cred.displayName}」尚未配置 API 密钥。请点击左下角打开「设置 → 模型」完成绑定。`;
      emit({ type: 'error', sessionId: options.sessionId, messageId, error: errMsg });
      throw new Error(errMsg);
    }

    let activeSkill: string | undefined;
    let preloadedSkill: { name: string; title: string; body: string } | undefined;
    let effectiveUserPrompt = userPrompt.trim();

    if (options.creatorMode && !effectiveUserPrompt.startsWith('/')) {
      const creatorSk = this.skills.getSkill('dsh-extension-creator');
      if (creatorSk) {
        activeSkill = creatorSk.name;
        preloadedSkill = {
          name: creatorSk.name,
          title: creatorSk.title,
          body: creatorSk.markdownBody,
        };
      }
    }

    const slashMatch = effectiveUserPrompt.match(/^\/([a-zA-Z0-9_-]+)(?:\s+(.*))?$/s);
    if (slashMatch) {
      const found = this.skills.getSkill(slashMatch[1]);
      if (found && found.enabled) {
        activeSkill = found.name;
        preloadedSkill = { name: found.name, title: found.title, body: found.markdownBody };
        const rest = (slashMatch[2] ?? '').trim();
        effectiveUserPrompt = rest
          ? `[已调用技能 /${found.name}] ${rest}`
          : `请按照「${found.title}」技能规程，在当前数据库中执行一轮完整的筛选与深度点评。`;
      }
    }

    if (contextStockCode) {
      effectiveUserPrompt = `[当前工作台焦点标的: ${contextStockCode}]\n${effectiveUserPrompt}`;
    }

    const controller = new AbortController();
    if (!options.background) {
      this.activeAbort?.abort();
      this.activeAbort = controller;
    }

    if (
      cred.protocol === 'openai' &&
      cred.baseURL.includes('api.deepseek.com') &&
      snap.thinkingEnabled &&
      modelId === 'deepseek-chat'
    ) {
      modelId = 'deepseek-reasoner';
    }

    const providerLabel = `${cred.displayName} · ${modelId}`;
    emit({
      type: 'start',
      sessionId: options.sessionId,
      messageId,
      activeSkill,
      providerLabel,
    });

    const systemPrompt = this.buildSystemPrompt(preloadedSkill, options.workspace);

    // Shared turn accumulator so EVEN IF a later step fails or aborts, executed tools & deliverables NEVER vanish!
    const acc = {
      fullContent: '',
      fullReasoning: '',
      activeSkill,
      toolTraces: [] as AiToolCallTrace[],
      latestDeliverable: undefined as AiScreeningDeliverable | undefined,
      latestExecutedScreening: undefined as AiExecutedScreeningPayload | undefined,
      createdExtensions: [] as AiCreatedExtensionArtifact[],
    };

    try {
      if (cred.protocol === 'deepseek-account' || cred.protocol === 'anthropic') {
        await this.runMessagesProtocolLoop({
          sessionId: options.sessionId,
          messageId,
          protocol: cred.protocol,
          baseURL: cred.baseURL,
          tokenOrKey: cred.tokenOrKey,
          modelId,
          providerLabel,
          thinkingEnabled: snap.thinkingEnabled,
          maxTokens: snap.maxTokens || 4096,
          systemPrompt,
          history,
          effectiveUserPrompt,
          acc,
          signal: controller.signal,
          emit,
        });
      } else {
        await this.runOpenAiProtocolLoop({
          sessionId: options.sessionId,
          messageId,
          baseURL: cred.baseURL,
          apiKey: cred.tokenOrKey,
          modelId,
          providerLabel,
          temperature: snap.temperature ?? 0.2,
          maxTokens: snap.maxTokens || 4096,
          systemPrompt,
          history,
          effectiveUserPrompt,
          acc,
          signal: controller.signal,
          emit,
        });
      }

      return this.finalizeTurnMessage(options.sessionId, messageId, providerLabel, acc, undefined, emit);
    } catch (err) {
      const msg = controller.signal.aborted
        ? '已停止生成'
        : err instanceof Error
          ? err.message
          : String(err);

      // CRITICAL GUARANTEE: If tools already produced screening results, extensions, or text,
      // DO NOT throw them away! Finalize and persist a rich partial message!
      if (
        acc.toolTraces.length > 0 ||
        acc.latestDeliverable ||
        acc.latestExecutedScreening ||
        acc.createdExtensions.length > 0 ||
        acc.fullContent.trim().length > 0
      ) {
        return this.finalizeTurnMessage(options.sessionId, messageId, providerLabel, acc, msg, emit);
      }

      emit({ type: 'error', sessionId: options.sessionId, messageId, error: msg });
      throw err;
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null;
      }
    }
  }

  private finalizeTurnMessage(
    sessionId: string | undefined,
    messageId: string,
    providerLabel: string,
    acc: {
      fullContent: string;
      fullReasoning: string;
      activeSkill?: string;
      toolTraces: AiToolCallTrace[];
      latestDeliverable?: AiScreeningDeliverable;
      latestExecutedScreening?: AiExecutedScreeningPayload;
      createdExtensions: AiCreatedExtensionArtifact[];
    },
    partialError: string | undefined,
    emit: (evt: AiStreamEvent) => void,
  ): AiChatMessage {
    // Auto-synthesize interactive Deliverable Card if a screening tool matched stocks
    // and the LLM forgot to call `publish_screening_result`!
    let deliverable = acc.latestDeliverable;
    if (!deliverable && acc.latestExecutedScreening && acc.latestExecutedScreening.rows.length > 0) {
      deliverable = buildAutoDeliverableFromScreening(
        acc.latestExecutedScreening,
        acc.activeSkill,
      );
      emit({ type: 'deliverable', sessionId, messageId, deliverable });
    } else if (deliverable && acc.latestExecutedScreening) {
      // Backfill generatedFormula / scoreFormula / totalMatched from the actual executed math query if LLM omitted them
      deliverable = {
        ...deliverable,
        generatedFormula:
          deliverable.generatedFormula || acc.latestExecutedScreening.filterFormula || undefined,
        scoreFormula:
          deliverable.scoreFormula || acc.latestExecutedScreening.scoreFormula || undefined,
        totalMatched:
          deliverable.totalMatched ?? acc.latestExecutedScreening.totalMatched,
      };
    }

    const fallbackSummary =
      acc.createdExtensions.length > 0
        ? `已完成 ${acc.createdExtensions.map((e) => `「${e.title}」`).join('、')} 的构建与热挂载，可直接在上方卡片中一键运行或打开看板。`
        : deliverable
          ? `已完成筛选并落地 ${deliverable.picks.length} 只核心候选标的至上方交互卡片。`
          : '已完成执行。';

    const finalMessage: AiChatMessage = {
      id: messageId,
      role: 'assistant',
      content: acc.fullContent.trim() || fallbackSummary,
      reasoning: acc.fullReasoning.trim() || undefined,
      activeSkill: acc.activeSkill,
      providerLabel,
      toolTraces: acc.toolTraces.length > 0 ? acc.toolTraces : undefined,
      deliverable,
      executedScreening: acc.latestExecutedScreening,
      createdExtensions: acc.createdExtensions.length > 0 ? acc.createdExtensions : undefined,
      error: partialError,
      createdAt: Date.now(),
    };

    emit({
      type: 'done',
      sessionId,
      messageId,
      message: finalMessage,
    });
    return finalMessage;
  }

  private async executeSingleToolCall(
    tc: GenericToolCall,
    sessionId: string | undefined,
    messageId: string,
    acc: {
      activeSkill?: string;
      toolTraces: AiToolCallTrace[];
      latestDeliverable?: AiScreeningDeliverable;
      latestExecutedScreening?: AiExecutedScreeningPayload;
      createdExtensions: AiCreatedExtensionArtifact[];
    },
    emit: (evt: AiStreamEvent) => void,
  ): Promise<{ ok: boolean; output: unknown }> {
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
      argsPreview: JSON.stringify(parsedArgs).slice(0, 160),
      status: 'running',
    };
    acc.toolTraces.push(trace);
    emit({ type: 'tool-trace', sessionId, messageId, trace: { ...trace } });

    const t0 = Date.now();
    try {
      const { pluginId, output } = await this.plugins.invokeTool(tc.name, parsedArgs, {
        onDeliverable: (deliv) => {
          acc.latestDeliverable = deliv;
          emit({ type: 'deliverable', sessionId, messageId, deliverable: deliv });
        },
        onExecutedScreening: (payload) => {
          acc.latestExecutedScreening = payload;
          emit({ type: 'executed-screening', sessionId, messageId, payload });
        },
        onExtensionCreated: (artifact) => {
          acc.createdExtensions.push(artifact);
          emit({ type: 'extension-created', sessionId, messageId, artifact });
        },
        onSkillActivated: (sk) => {
          acc.activeSkill = sk;
        },
      });

      trace.pluginId = pluginId;
      trace.status = 'done';
      trace.durationMs = Date.now() - t0;
      trace.resultSummary = summarizeToolOutput(tc.name, output);
      trace.rawPreviewJson = JSON.stringify(output, null, 2).slice(0, 2800);
      emit({ type: 'tool-trace', sessionId, messageId, trace: { ...trace } });
      return { ok: true, output };
    } catch (toolErr) {
      const errStr = toolErr instanceof Error ? toolErr.message : String(toolErr);
      trace.status = 'error';
      trace.durationMs = Date.now() - t0;
      trace.resultSummary = errStr;
      trace.rawPreviewJson = JSON.stringify({ ok: false, error: errStr }, null, 2);
      emit({ type: 'tool-trace', sessionId, messageId, trace: { ...trace } });
      return { ok: false, output: { ok: false, error: errStr } };
    }
  }

  private async runMessagesProtocolLoop(params: {
    sessionId?: string;
    messageId: string;
    protocol: 'deepseek-account' | 'anthropic';
    baseURL: string;
    tokenOrKey: string;
    modelId: string;
    providerLabel: string;
    thinkingEnabled: boolean;
    maxTokens: number;
    systemPrompt: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    effectiveUserPrompt: string;
    acc: {
      fullContent: string;
      fullReasoning: string;
      activeSkill?: string;
      toolTraces: AiToolCallTrace[];
      latestDeliverable?: AiScreeningDeliverable;
      latestExecutedScreening?: AiExecutedScreeningPayload;
      createdExtensions: AiCreatedExtensionArtifact[];
    };
    signal: AbortSignal;
    emit: (evt: AiStreamEvent) => void;
  }): Promise<void> {
    const openAiTools = this.plugins.getEnabledOpenAiTools();
    const anthropicTools = openAiTools.map((t) => ({
      name: t.function.name,
      description: t.function.description,
      input_schema: t.function.parameters,
    }));

    const wireMessages: Array<{ role: 'user' | 'assistant'; content: any[] }> = [
      ...params.history
        .slice(-10)
        .filter((m) => m.content.trim().length > 0)
        .map((m) => ({
          role: m.role,
          content: [{ type: 'text', text: m.content }],
        })),
      { role: 'user', content: [{ type: 'text', text: params.effectiveUserPrompt }] },
    ];

    for (let step = 0; step < 8; step++) {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        'anthropic-version': '2023-06-01',
      };
      if (params.protocol === 'deepseek-account') {
        Object.assign(headers, buildDeepSeekAccountInferenceHeaders(params.tokenOrKey));
      } else {
        headers['x-api-key'] = params.tokenOrKey;
      }

      const body: Record<string, any> = {
        model: params.modelId,
        max_tokens: params.maxTokens,
        system: params.systemPrompt,
        messages: wireMessages,
        stream: true,
      };
      if (anthropicTools.length > 0) {
        body.tools = anthropicTools;
      }
      if (params.protocol === 'deepseek-account') {
        body.thinking = { type: params.thinkingEnabled ? 'enabled' : 'disabled' };
        if (params.thinkingEnabled) {
          body.output_config = { effort: 'high' };
        }
      }

      const resp = await fetch(normalizeMessagesUrl(params.baseURL), {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: params.signal,
      });

      if (!resp.ok || !resp.body) {
        let detail = `HTTP ${resp.status}`;
        try {
          const errJson = await resp.json();
          detail = errJson?.error?.message || JSON.stringify(errJson);
        } catch {
          // ignore
        }
        throw new Error(`${params.providerLabel} 请求失败: ${detail}`);
      }

      const stepOut = await this.consumeMessagesSse(resp.body, (d) => {
        if (d.reasoning) {
          params.acc.fullReasoning += d.reasoning;
          params.emit({
            type: 'reasoning-delta',
            sessionId: params.sessionId,
            messageId: params.messageId,
            delta: d.reasoning,
          });
        }
        if (d.content) {
          params.acc.fullContent += d.content;
          params.emit({
            type: 'content-delta',
            sessionId: params.sessionId,
            messageId: params.messageId,
            delta: d.content,
          });
        }
      });

      if (stepOut.toolCalls.length === 0) break;

      wireMessages.push({
        role: 'assistant',
        content: stepOut.assistantBlocks,
      });

      const toolResultsContent: any[] = [];
      for (const tc of stepOut.toolCalls) {
        const res = await this.executeSingleToolCall(
          tc,
          params.sessionId,
          params.messageId,
          params.acc,
          params.emit,
        );
        // Exact DSH serialize.ts block structure: content is an array of text blocks!
        toolResultsContent.push({
          type: 'tool_result',
          tool_use_id: tc.id,
          ...(!res.ok ? { is_error: true } : {}),
          content: [{ type: 'text', text: JSON.stringify(res.output) }],
        });
      }

      wireMessages.push({
        role: 'user',
        content: toolResultsContent,
      });
    }
  }

  private async runOpenAiProtocolLoop(params: {
    sessionId?: string;
    messageId: string;
    baseURL: string;
    apiKey: string;
    modelId: string;
    providerLabel: string;
    temperature: number;
    maxTokens: number;
    systemPrompt: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    effectiveUserPrompt: string;
    acc: {
      fullContent: string;
      fullReasoning: string;
      activeSkill?: string;
      toolTraces: AiToolCallTrace[];
      latestDeliverable?: AiScreeningDeliverable;
      latestExecutedScreening?: AiExecutedScreeningPayload;
      createdExtensions: AiCreatedExtensionArtifact[];
    };
    signal: AbortSignal;
    emit: (evt: AiStreamEvent) => void;
  }): Promise<void> {
    let currentModel = params.modelId;
    const tools = this.plugins.getEnabledOpenAiTools();
    const wireMessages: Array<Record<string, any>> = [
      { role: 'system', content: params.systemPrompt },
      ...params.history
        .slice(-10)
        .filter((m) => m.content.trim().length > 0)
        .map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: params.effectiveUserPrompt },
    ];

    for (let step = 0; step < 8; step++) {
      const isReasoner =
        currentModel.includes('reasoner') || currentModel.toLowerCase().includes('r1');

      const buildPayload = (mId: string, reasonerMode: boolean) => {
        const p: Record<string, any> = {
          model: mId,
          messages: reasonerMode
            ? wireMessages
            : wireMessages.map(({ reasoning_content: _rc, ...rest }) => rest),
          stream: true,
          max_tokens: params.maxTokens,
        };
        if (!reasonerMode) {
          p.temperature = params.temperature;
        }
        if (tools.length > 0) {
          p.tools = tools;
        }
        return p;
      };

      let resp = await fetch(normalizeOpenAiChatUrl(params.baseURL), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify(buildPayload(currentModel, isReasoner)),
        signal: params.signal,
      });

      // Automatic fallback: if deepseek-reasoner rejects tool schemas or multi-step tool continuation with HTTP 400,
      // seamlessly fall back to deepseek-chat so tool execution & synthesis complete reliably!
      if (
        !resp.ok &&
        resp.status === 400 &&
        isReasoner &&
        params.baseURL.includes('api.deepseek.com')
      ) {
        currentModel = 'deepseek-chat';
        resp = await fetch(normalizeOpenAiChatUrl(params.baseURL), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${params.apiKey}`,
          },
          body: JSON.stringify(buildPayload('deepseek-chat', false)),
          signal: params.signal,
        });
      }

      if (!resp.ok || !resp.body) {
        let detail = `HTTP ${resp.status}`;
        try {
          const errJson = await resp.json();
          detail = errJson?.error?.message || JSON.stringify(errJson);
        } catch {
          // ignore
        }
        throw new Error(`${params.providerLabel} 调用失败: ${detail}`);
      }

      const stepResult = await this.consumeOpenAiSse(resp.body, (delta) => {
        if (delta.reasoning) {
          params.acc.fullReasoning += delta.reasoning;
          params.emit({
            type: 'reasoning-delta',
            sessionId: params.sessionId,
            messageId: params.messageId,
            delta: delta.reasoning,
          });
        }
        if (delta.content) {
          params.acc.fullContent += delta.content;
          params.emit({
            type: 'content-delta',
            sessionId: params.sessionId,
            messageId: params.messageId,
            delta: delta.content,
          });
        }
      });

      if (stepResult.toolCalls.length === 0) break;

      const assistantTurn: Record<string, any> = {
        role: 'assistant',
        content: stepResult.content || '',
        tool_calls: stepResult.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: tc.argumentsText || '{}' },
        })),
      };
      if (currentModel.includes('reasoner') || currentModel.toLowerCase().includes('r1')) {
        assistantTurn.reasoning_content = stepResult.reasoning || '';
      }
      wireMessages.push(assistantTurn);

      for (const tc of stepResult.toolCalls) {
        const res = await this.executeSingleToolCall(
          tc,
          params.sessionId,
          params.messageId,
          params.acc,
          params.emit,
        );
        wireMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(res.output),
        });
      }
    }
  }

  private async consumeMessagesSse(
    stream: ReadableStream<Uint8Array>,
    onDelta: (d: { reasoning?: string; content?: string }) => void,
  ): Promise<{
    assistantBlocks: any[];
    toolCalls: GenericToolCall[];
  }> {
    const reader = stream.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    interface ActiveBlock {
      type: 'text' | 'thinking' | 'tool_use';
      text?: string;
      thinking?: string;
      signature?: string;
      id?: string;
      name?: string;
      jsonBuf?: string;
      initialInput?: Record<string, unknown>;
    }
    const blocks = new Map<number, ActiveBlock>();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') continue;

        try {
          const ev = JSON.parse(dataStr);
          if (ev.type === 'content_block_start' && typeof ev.index === 'number') {
            const cb = ev.content_block || {};
            if (cb.type === 'thinking') {
              const initText = typeof cb.thinking === 'string' ? cb.thinking : '';
              blocks.set(ev.index, {
                type: 'thinking',
                thinking: initText,
                signature: cb.signature,
              });
              if (initText) onDelta({ reasoning: initText });
            } else if (cb.type === 'text') {
              const initText = typeof cb.text === 'string' ? cb.text : '';
              blocks.set(ev.index, { type: 'text', text: initText });
              if (initText) onDelta({ content: initText });
            } else if (cb.type === 'tool_use') {
              blocks.set(ev.index, {
                type: 'tool_use',
                id: cb.id || `toolu_${ev.index}_${Date.now()}`,
                name: cb.name || '',
                jsonBuf: '',
                initialInput: cb.input && typeof cb.input === 'object' ? cb.input : undefined,
              });
            }
          } else if (ev.type === 'content_block_delta' && typeof ev.index === 'number') {
            const blk = blocks.get(ev.index);
            const delta = ev.delta || {};
            if (!blk) continue;
            if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
              blk.thinking = (blk.thinking || '') + delta.thinking;
              onDelta({ reasoning: delta.thinking });
            } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
              blk.signature = (blk.signature || '') + delta.signature;
            } else if (delta.type === 'text_delta' && typeof delta.text === 'string') {
              blk.text = (blk.text || '') + delta.text;
              onDelta({ content: delta.text });
            } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
              blk.jsonBuf = (blk.jsonBuf || '') + delta.partial_json;
            }
          }
        } catch {
          // skip malformed SSE frame
        }
      }
    }

    const assistantBlocks: any[] = [];
    const toolCalls: GenericToolCall[] = [];

    for (const [, blk] of Array.from(blocks.entries()).sort((a, b) => a[0] - b[0])) {
      if (blk.type === 'thinking' && blk.thinking) {
        assistantBlocks.push({
          type: 'thinking',
          thinking: blk.thinking,
          ...(blk.signature ? { signature: blk.signature } : {}),
        });
      } else if (blk.type === 'text' && blk.text) {
        assistantBlocks.push({ type: 'text', text: blk.text });
      } else if (blk.type === 'tool_use' && blk.name) {
        const argText =
          blk.jsonBuf && blk.jsonBuf.trim().length > 0
            ? blk.jsonBuf
            : JSON.stringify(blk.initialInput || {});
        let parsedInput: Record<string, unknown> = {};
        try {
          parsedInput = JSON.parse(argText);
        } catch {
          parsedInput = {};
        }
        assistantBlocks.push({
          type: 'tool_use',
          id: blk.id,
          name: blk.name,
          input: parsedInput,
        });
        toolCalls.push({
          id: blk.id!,
          name: blk.name,
          argumentsText: argText,
        });
      }
    }

    return { assistantBlocks, toolCalls };
  }

  private async consumeOpenAiSse(
    stream: ReadableStream<Uint8Array>,
    onDelta: (d: { reasoning?: string; content?: string }) => void,
  ): Promise<{
    reasoning: string;
    content: string;
    toolCalls: GenericToolCall[];
  }> {
    const reader = stream.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let reasoning = '';
    let content = '';
    const toolMap = new Map<number, GenericToolCall>();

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
          // ignore partial frames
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
  if (output.ok === false && output.error) return `未通过: ${output.error}`;
  if (toolName === 'load_skill') return `已加载技能规程「${output.title || output.name}」`;
  if (toolName === 'inspect_extension_runtime') {
    return `已读取数仓 Schema 与已装扩展目录`;
  }
  if (toolName === 'create_or_update_skill') {
    return `已构建热挂载 Skill「${output.skill?.title} (${output.skill?.slashCommand})」`;
  }
  if (toolName === 'create_or_update_plugin') {
    return `已构建热挂载插件「${output.name} (${output.pluginId})」· ${output.dryRunSummary}`;
  }
  if (toolName === 'remove_custom_extension') {
    return `已移除自定义扩展 ${output.removed}`;
  }
  if (toolName === 'run_math_screener') {
    return `全市场命中 ${output.totalMatched ?? 0} 只股票，已捕获前 ${(output.candidates ?? []).length} 只落地工作台`;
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
  if (typeof output.totalMatched === 'number') {
    return `自定义工具命中 ${output.totalMatched} 只股票`;
  }
  if (typeof output.rowCount === 'number') {
    return `自定义工具返回 ${output.rowCount} 行数据`;
  }
  return '执行完成';
}
