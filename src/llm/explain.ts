import type { GuardReport, SemanticDiff } from '../types.js';

export interface LlmProviderStatus {
  configured: boolean;
  provider: string;
  baseUrl: string;
  model: string;
}

export interface ExplainOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  provider?: string;
  offline?: boolean;
  timeoutMs?: number;
}

export interface ExplainResult {
  mode: 'llm' | 'deterministic';
  provider: string;
  model: string;
  returnedModel?: string;
  baseUrl?: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
  summary: string;
  promptChars: number;
}

function inferProviderName(baseUrl: string, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  const lower = baseUrl.toLowerCase();
  if (lower.includes('deepseek')) return 'DeepSeek';
  if (lower.includes('dashscope') || lower.includes('aliyuncs')) return 'Alibaba Cloud Bailian (Qwen)';
  if (lower.includes('volces') || lower.includes('ark')) return 'Volcengine Ark (Doubao)';
  if (lower.includes('moonshot')) return 'Moonshot (Kimi)';
  if (lower.includes('bigmodel') || lower.includes('zhipu')) return 'Zhipu AI (GLM)';
  if (lower.includes('generativelanguage.googleapis')) return 'Google Gemini';
  if (lower.includes('anthropic')) return 'Anthropic Claude';
  if (lower.includes('openai.com')) return 'OpenAI';
  return 'OpenAI-Compatible';
}

export function getLlmProviderStatus(overrides?: ExplainOptions): LlmProviderStatus {
  const apiKey = overrides?.apiKey ?? process.env.EDAGIT_LLM_API_KEY ?? '';
  const baseUrl =
    overrides?.baseUrl ?? process.env.EDAGIT_LLM_BASE_URL ?? 'https://api.openai.com/v1';
  const model = overrides?.model ?? process.env.EDAGIT_LLM_MODEL ?? 'gpt-4o-mini';
  const provider = inferProviderName(
    baseUrl,
    overrides?.provider ?? process.env.EDAGIT_LLM_PROVIDER,
  );
  return {
    configured: apiKey.trim().length > 0,
    provider,
    baseUrl,
    model,
  };
}

export function buildDeterministicExplanation(diff: SemanticDiff, guard?: GuardReport): string {
  const lines: string[] = [];
  lines.push(`### 工程变更摘要（${diff.baseLabel} -> ${diff.targetLabel}）`);
  lines.push(
    `- **器件 (BOM)**：新增 ${diff.summary.componentsAdded}、删除 ${diff.summary.componentsRemoved}、修改 ${diff.summary.componentsModified}`,
  );
  lines.push(
    `- **网络拓扑 (Nets)**：新增 ${diff.summary.netsAdded}、删除 ${diff.summary.netsRemoved}、修改 ${diff.summary.netsModified}`,
  );
  lines.push(
    `- **PCB 物理几何**：逻辑走线 +${diff.summary.pcbRoutesAdded}/-${diff.summary.pcbRoutesRemoved}（${diff.summary.pcbTracksAdded} 段），过孔 +${diff.summary.pcbViasAdded}/-${diff.summary.pcbViasRemoved}，铺铜 ${diff.summary.pcbPoursChanged}，丝印 ${diff.summary.pcbSilksChanged}，叠层 ${diff.summary.pcbStackupChanged}，拼板 ${diff.summary.panelChanged}`,
  );
  lines.push(
    `- **设计规则**：变更 ${diff.summary.rulesChanged} 项（其中降级 ${diff.summary.rulesDowngraded} 项）`,
  );

  if (diff.components.length > 0) {
    lines.push('');
    lines.push('### 关键器件变动');
    for (const c of diff.components.slice(0, 12)) {
      if (c.kind === 'added') {
        lines.push(`- 新增 \`${c.designator}\`（${c.after?.value ?? '-'} / ${c.after?.footprint ?? '未填封装'} / LCSC: ${c.after?.lcscPart ?? '未填'}）`);
      } else if (c.kind === 'removed') {
        lines.push(`- 删除 \`${c.designator}\`（原值 ${c.before?.value ?? '-'}）`);
      } else {
        const detail = c.changes
          .map((ch) => `${ch.field}: ${JSON.stringify(ch.before)} -> ${JSON.stringify(ch.after)}`)
          .join('；');
        lines.push(`- 修改 \`${c.designator}\`：${detail}`);
      }
    }
  }

  if (diff.nets.length > 0) {
    lines.push('');
    lines.push('### 网络拓扑变动');
    for (const n of diff.nets.slice(0, 12)) {
      const parts: string[] = [];
      if (n.addedPins.length > 0) parts.push(`新增引脚 ${n.addedPins.join(', ')}`);
      if (n.removedPins.length > 0) parts.push(`移除引脚 ${n.removedPins.join(', ')}`);
      lines.push(`- [${n.kind.toUpperCase()}] \`${n.name}\`：${parts.join('；') || '拓扑已更新'}`);
    }
  }

  if (guard) {
    lines.push('');
    lines.push(`### 门禁与复查建议（${guard.passed ? 'PASS' : 'BLOCKED'}）`);
    if (guard.violations.length === 0) {
      lines.push('- 全部保护区、电气底线、叠层与 BOM 防呆规则均通过。');
    } else {
      for (const v of guard.violations) {
        lines.push(`- [${v.severity.toUpperCase()} / ${v.ruleId}] ${v.message}`);
      }
    }
    if (guard.suggestedCommands.length > 0) {
      lines.push(`- 建议局部回滚命令：\`${guard.suggestedCommands.join('` ; `')}\``);
    }
  } else {
    lines.push('');
    lines.push('### 复查建议');
    if (diff.summary.rulesDowngraded > 0) {
      lines.push('- ⚠️ 检测到设计规则降级，请重点核查线宽/间距/差分对阻抗是否满足板厂工艺。');
    } else if (diff.summary.pcbStackupChanged > 0) {
      lines.push('- ⚠️ 检测到物理叠层变动，请重新核算高速信号阻抗与板厚。');
    } else if (diff.summary.componentsRemoved > 0 || diff.summary.netsRemoved > 0) {
      lines.push('- 请确认删除的器件与网络是否为有意精简，避免误删去耦电容或断网。');
    } else {
      lines.push('- 当前改动范围清晰，建议在嘉立创 EDA 中同步确认 DRC 后提交。');
    }
  }

  lines.push('');
  lines.push('[解释来源: edagit 内置确定性工程规则引擎 / deterministic-v1]');
  return lines.join('\n');
}

function buildCompactPrompt(diff: SemanticDiff, guard?: GuardReport): string {
  const payload = {
    range: `${diff.baseLabel} -> ${diff.targetLabel}`,
    summary: diff.summary,
    components: diff.components.slice(0, 25).map((c) => ({
      designator: c.designator,
      kind: c.kind,
      value: c.after?.value ?? c.before?.value,
      footprint: c.after?.footprint ?? c.before?.footprint,
      lcscPart: c.after?.lcscPart ?? c.before?.lcscPart,
      changes: c.changes,
    })),
    nets: diff.nets.slice(0, 25).map((n) => ({
      name: n.name,
      kind: n.kind,
      addedPins: n.addedPins,
      removedPins: n.removedPins,
    })),
    rules: diff.rules.slice(0, 20).map((r) => ({
      key: r.key,
      before: r.before?.value,
      after: r.after?.value,
      downgraded: r.downgraded,
    })),
    guard: guard
      ? {
          passed: guard.passed,
          violations: guard.violations.slice(0, 20),
        }
      : null,
  };
  return [
    '你是一名资深硬件/PCB 评审工程师。请根据下面 edagit 提取的嘉立创EDA (.eprj3) 语义 Diff 数据，用简洁中文输出：',
    '1. 本次改版的核心改动一句话总结；',
    '2. 潜在硬件/制造风险点（如无明显风险请明确说明）；',
    '3. 面向工程师的 2~3 条具体复查或局部回滚建议。',
    '严禁编造数据中不存在的器件或网络名。',
    '',
    JSON.stringify(payload),
  ].join('\n');
}

export async function explainHardwareDiff(
  diff: SemanticDiff,
  guard?: GuardReport,
  options?: ExplainOptions,
): Promise<ExplainResult> {
  const status = getLlmProviderStatus(options);
  const apiKey = (options?.apiKey ?? process.env.EDAGIT_LLM_API_KEY ?? '').trim();
  const prompt = buildCompactPrompt(diff, guard);

  if (options?.offline || !apiKey) {
    return {
      mode: 'deterministic',
      provider: 'built-in-rules',
      model: 'deterministic-v1',
      fallbackUsed: false,
      summary: buildDeterministicExplanation(diff, guard),
      promptChars: prompt.length,
    };
  }

  const endpoint = `${status.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const timeoutMs = options?.timeoutMs ?? 25000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: status.model,
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content: 'You are a senior PCB & hardware design reviewer for EasyEDA Pro (.eprj3) projects.',
          },
          {
            role: 'user',
            content: prompt,
          },
        ],
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      // Some gateways echo request headers or prompt text in error responses.
      throw new Error(`HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error('Empty response content from LLM endpoint');
    }

    return {
      mode: 'llm',
      provider: status.provider,
      model: status.model,
      returnedModel: typeof data.model === 'string' ? data.model : undefined,
      baseUrl: status.baseUrl,
      fallbackUsed: false,
      summary: `${content}\n\n[解释来源: ${status.provider} / ${status.model}]`,
      promptChars: prompt.length,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const fallback = buildDeterministicExplanation(diff, guard);
    return {
      mode: 'deterministic',
      provider: status.provider,
      model: status.model,
      baseUrl: status.baseUrl,
      fallbackUsed: true,
      fallbackReason: reason,
      summary: `${fallback}\n[自动降级提示: 调用 ${status.provider} (${status.model}) 失败 (${reason})，已安全降级为确定性规则审查]`,
      promptChars: prompt.length,
    };
  } finally {
    clearTimeout(timer);
  }
}
