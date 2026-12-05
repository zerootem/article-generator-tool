export interface WorkersAIModelBinding {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface WorkersAIEnv {
  AI?: WorkersAIModelBinding;
  AI_SETTINGS?: {
    get<T = unknown>(key: string, type?: 'json'): Promise<T | null>;
    put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  };
  AI_RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  WORKERS_AI_ALLOWED_MODELS?: string;
}

export interface WorkersAIPayload {
  systemPrompt: string;
  userPrompt: string;
  model?: string;
  jsonMode: boolean;
  maxTokens: number;
  temperature: number;
}

export const WORKERS_AI_DEFAULT_MODELS = [
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
] as const;

const MAX_TOTAL_PROMPT_CHARS = 20_000;
const DEFAULT_MAX_TOKENS = 4_000;
const MAX_OUTPUT_TOKENS = 5_000;
const SETTINGS_KEY = 'settings';
const SAFE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...SAFE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export function workersAIModels(env: WorkersAIEnv): string[] {
  const defaults = [...WORKERS_AI_DEFAULT_MODELS];
  if (!env.WORKERS_AI_ALLOWED_MODELS) return defaults;
  try {
    const parsed: unknown = JSON.parse(env.WORKERS_AI_ALLOWED_MODELS);
    if (!Array.isArray(parsed)) return [];
    const allowed = new Set<string>(defaults);
    return [...new Set(parsed.filter((value): value is string => typeof value === 'string' && allowed.has(value)))];
  } catch {
    return [];
  }
}

export function validateWorkersAIPayload(value: unknown): WorkersAIPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.systemPrompt !== 'string' || typeof row.userPrompt !== 'string') return null;
  if (!row.systemPrompt.trim() || !row.userPrompt.trim()) return null;
  if (row.systemPrompt.length + row.userPrompt.length > MAX_TOTAL_PROMPT_CHARS) return null;
  if (row.model !== undefined && (typeof row.model !== 'string' || row.model.length > 160)) return null;
  if (row.jsonMode !== undefined && typeof row.jsonMode !== 'boolean') return null;
  const maxTokens = Number(row.maxTokens ?? DEFAULT_MAX_TOKENS);
  const temperature = Number(row.temperature ?? 0.5);
  if (!Number.isFinite(maxTokens) || !Number.isFinite(temperature)) return null;
  return {
    systemPrompt: row.systemPrompt,
    userPrompt: row.userPrompt,
    model: typeof row.model === 'string' ? row.model : undefined,
    jsonMode: row.jsonMode === true,
    maxTokens: Math.max(1, Math.min(MAX_OUTPUT_TOKENS, Math.floor(maxTokens))),
    temperature: Math.max(0, Math.min(2, temperature)),
  };
}

export async function workersAICurrentModel(env: WorkersAIEnv): Promise<string> {
  const models = workersAIModels(env);
  if (!models.length) return '';
  try {
    const stored = await env.AI_SETTINGS?.get<{ workersAiModel?: string }>(SETTINGS_KEY, 'json');
    if (stored?.workersAiModel && models.includes(stored.workersAiModel)) return stored.workersAiModel;
  } catch { /* use the configured default when settings are unavailable */ }
  return models[0];
}

function responseText(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  const row = value as Record<string, unknown>;
  if (typeof row.response === 'string') return row.response;
  if (row.response && typeof row.response === 'object') {
    try { return JSON.stringify(row.response); } catch { return ''; }
  }
  if (typeof row.generated_text === 'string') return row.generated_text;
  const choices = Array.isArray(row.choices) ? row.choices : [];
  const choice = choices[0] && typeof choices[0] === 'object' ? choices[0] as Record<string, unknown> : {};
  const message = choice.message && typeof choice.message === 'object' ? choice.message as Record<string, unknown> : {};
  return typeof message.content === 'string' ? message.content : '';
}

export async function generateWorkersAI(env: WorkersAIEnv, input: WorkersAIPayload): Promise<Response> {
  if (!env.AI) return json({ error: 'workers_ai_not_configured' }, 503);
  const models = workersAIModels(env);
  if (!models.length) return json({ error: 'workers_ai_model_configuration_invalid' }, 503);
  const model = input.model || await workersAICurrentModel(env);
  if (!models.includes(model)) return json({ error: 'workers_ai_model_not_allowed' }, 400);
  try {
    const result = await env.AI.run(model, {
      messages: [
        { role: 'system', content: input.systemPrompt },
        { role: 'user', content: input.userPrompt },
      ],
      max_tokens: input.maxTokens,
      temperature: input.temperature,
      ...(input.jsonMode ? { response_format: { type: 'json_object' } } : {}),
    });
    const text = responseText(result).trim();
    if (!text) return json({ error: 'workers_ai_empty_response' }, 502);
    return json({ text, model });
  } catch {
    return json({ error: 'workers_ai_upstream_error' }, 502);
  }
}

export async function testWorkersAI(env: WorkersAIEnv, model?: string): Promise<Response> {
  if (!env.AI) return json({ error: 'workers_ai_not_configured' }, 503);
  const models = workersAIModels(env);
  if (!models.length) return json({ error: 'workers_ai_model_configuration_invalid' }, 503);
  const selected = model || await workersAICurrentModel(env);
  if (!models.includes(selected)) return json({ error: 'workers_ai_model_not_allowed' }, 400);
  try {
    const result = await env.AI.run(selected, {
      messages: [
        { role: 'system', content: 'Reply with the single word OK.' },
        { role: 'user', content: 'Connection test. Reply only OK.' },
      ],
      max_tokens: 8,
      temperature: 0,
    });
    if (!responseText(result).trim()) return json({ error: 'workers_ai_empty_response' }, 502);
    return json({ ok: true, model: selected });
  } catch {
    return json({ error: 'workers_ai_upstream_error' }, 502);
  }
}
