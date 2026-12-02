const PROVIDERS = ['openai', 'gemini', 'claude', 'openrouter', 'groq', 'mistral', 'deepseek'] as const;
type ProviderId = typeof PROVIDERS[number];
type JsonRecord = Record<string, unknown>;

interface KVNamespace {
  get<T = unknown>(key: string, type?: 'json'): Promise<T | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete?(key: string): Promise<void>;
  list?(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{
    keys: Array<{ name: string }>;
    list_complete: boolean;
    cursor?: string;
  }>;
}

interface ProviderEnv {
  AI_SETTINGS?: KVNamespace;
  AI_PROVIDER_VAULT_KEY?: string;
}

interface ProviderInput {
  providerId: ProviderId;
  requestId: string;
  operation: 'chat' | 'responses';
  systemPrompt: string;
  userPrompt: string;
  model: string;
  jsonMode: boolean;
  maxTokens: number;
  temperature: number;
  webSearch: boolean;
  analysisDepth: 'balanced' | 'deep';
  images: Array<{ dataUrl: string; mimeType: string }>;
}

const PROVIDER_KEY_PREFIX = 'provider-key:';
const PROVIDER_USAGE_PREFIX = 'provider-usage:';
const PROVIDER_REQUEST_PREFIX = 'provider-request:';
const PROVIDER_KEY_TTL_SECONDS = 365 * 24 * 60 * 60;
const PROVIDER_USAGE_TTL_SECONDS = 90 * 24 * 60 * 60;
const PROVIDER_REQUEST_TTL_SECONDS = 24 * 60 * 60;
const MAX_PROVIDER_BODY_BYTES = 28_000_000;
const MAX_PROMPT_CHARS = 26_000;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 60_000;

const BASES: Record<ProviderId, string> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  claude: 'https://api.anthropic.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  groq: 'https://api.groq.com/openai/v1',
  mistral: 'https://api.mistral.ai/v1',
  deepseek: 'https://api.deepseek.com',
};

function json(body: JsonRecord, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}

function isProvider(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.trim().replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function cryptoKey(env: ProviderEnv): Promise<CryptoKey | null> {
  if (!env.AI_PROVIDER_VAULT_KEY) return null;
  try {
    const raw = decodeBase64(env.AI_PROVIDER_VAULT_KEY);
    if (raw.length !== 32) return null;
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } catch {
    return null;
  }
}

async function seal(env: ProviderEnv, aad: string, value: string): Promise<string | null> {
  const key = await cryptoKey(env);
  if (!key) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(aad) }, key, new TextEncoder().encode(value));
  return JSON.stringify({ v: 1, iv: encodeBase64(iv), data: encodeBase64(new Uint8Array(cipher)) });
}

async function unseal(env: ProviderEnv, aad: string, stored: string): Promise<string | null> {
  const key = await cryptoKey(env);
  if (!key) return null;
  try {
    const envelope = JSON.parse(stored) as { v?: unknown; iv?: unknown; data?: unknown };
    if (envelope.v !== 1 || typeof envelope.iv !== 'string' || typeof envelope.data !== 'string') return null;
    const clear = await crypto.subtle.decrypt({
      name: 'AES-GCM',
      iv: decodeBase64(envelope.iv),
      additionalData: new TextEncoder().encode(aad),
    }, key, decodeBase64(envelope.data));
    return new TextDecoder().decode(clear);
  } catch {
    return null;
  }
}

function keyName(email: string, providerId: ProviderId): string {
  return `${PROVIDER_KEY_PREFIX}${email}:${providerId}`;
}

async function loadProviderKey(env: ProviderEnv, email: string, providerId: ProviderId): Promise<string | null> {
  if (!env.AI_SETTINGS) return null;
  const name = keyName(email, providerId);
  const encrypted = await env.AI_SETTINGS.get<string>(name);
  if (!encrypted) return null;
  return unseal(env, name, encrypted);
}

async function readJson(request: Request, maxBytes: number): Promise<JsonRecord | null> {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > maxBytes) return null;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) return null;
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as JsonRecord : null;
  } catch {
    return null;
  }
}

export async function getProviderStatus(env: ProviderEnv, email: string): Promise<Response> {
  if (!env.AI_SETTINGS) return json({ error: 'service_not_configured' }, 503);
  const available: Record<string, boolean> = {};
  try {
    for (const providerId of PROVIDERS) available[providerId] = !!(await env.AI_SETTINGS.get(keyName(email, providerId)));
  } catch {
    return json({ error: 'provider_vault_unavailable' }, 503);
  }
  return json({ vaultConfigured: !!(await cryptoKey(env)), providers: available });
}

export async function migrateProviderKeys(request: Request, env: ProviderEnv, email: string): Promise<Response> {
  if (!env.AI_SETTINGS) return json({ error: 'service_not_configured' }, 503);
  if (!(await cryptoKey(env))) return json({ error: 'provider_vault_not_configured' }, 503);
  const body = await readJson(request, 16_000);
  if (!body || !body.keys || typeof body.keys !== 'object' || Array.isArray(body.keys)) return json({ error: 'invalid_request' }, 400);
  const keys = body.keys as Record<string, unknown>;
  const entries = Object.entries(keys);
  if (entries.length < 1 || entries.length > PROVIDERS.length) return json({ error: 'invalid_request' }, 400);
  for (const [providerId, value] of entries) {
    if (!isProvider(providerId) || typeof value !== 'string' || value.trim().length < 8 || value.length > 500) return json({ error: 'invalid_request' }, 400);
  }
  const saved: string[] = [];
  try {
    for (const [providerId, value] of entries) {
      const name = keyName(email, providerId as ProviderId);
      const encrypted = await seal(env, name, (value as string).trim());
      if (!encrypted) return json({ error: 'provider_vault_not_configured' }, 503);
      await env.AI_SETTINGS.put(name, encrypted, { expirationTtl: PROVIDER_KEY_TTL_SECONDS });
      saved.push(providerId);
    }
  } catch {
    return json({ error: 'provider_vault_unavailable', saved }, 503);
  }
  return json({ saved, count: saved.length });
}

export async function removeProviderKey(request: Request, env: ProviderEnv, email: string): Promise<Response> {
  if (!env.AI_SETTINGS || typeof env.AI_SETTINGS.delete !== 'function') return json({ error: 'service_not_configured' }, 503);
  const body = await readJson(request, 2_000);
  const providerId = body?.providerId;
  if (!isProvider(providerId)) return json({ error: 'invalid_request' }, 400);
  try {
    await env.AI_SETTINGS.delete(keyName(email, providerId));
    return json({ removed: true, providerId });
  } catch {
    return json({ error: 'provider_vault_unavailable' }, 503);
  }
}

function validateProviderInput(value: JsonRecord): ProviderInput | null {
  const providerId = value.providerId;
  const requestId = value.requestId;
  const operation = value.operation === 'responses' ? 'responses' : value.operation === 'chat' ? 'chat' : null;
  if (!isProvider(providerId) || typeof requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId) || !operation) return null;
  if (typeof value.systemPrompt !== 'string' || typeof value.userPrompt !== 'string' || !value.userPrompt.trim()) return null;
  if (value.systemPrompt.length > MAX_PROMPT_CHARS || value.userPrompt.length > MAX_PROMPT_CHARS) return null;
  if (typeof value.model !== 'string' || !/^[a-zA-Z0-9._:/-]{1,160}$/.test(value.model)) return null;
  if (value.jsonMode !== undefined && typeof value.jsonMode !== 'boolean') return null;
  if (value.webSearch !== undefined && typeof value.webSearch !== 'boolean') return null;
  if (value.analysisDepth !== undefined && value.analysisDepth !== 'balanced' && value.analysisDepth !== 'deep') return null;
  const maxTokens = Number(value.maxTokens ?? 4_000);
  const temperature = Number(value.temperature ?? 0.7);
  if (!Number.isFinite(maxTokens) || !Number.isFinite(temperature)) return null;
  if (value.images !== undefined && !Array.isArray(value.images)) return null;
  const rawImages = Array.isArray(value.images) ? value.images : [];
  if (rawImages.length > 4) return null;
  let totalBytes = 0;
  const images: ProviderInput['images'] = [];
  for (const rawImage of rawImages) {
    if (!rawImage || typeof rawImage !== 'object' || Array.isArray(rawImage)) return null;
    const image = rawImage as Record<string, unknown>;
    if (typeof image.dataUrl !== 'string' || !['image/png', 'image/jpeg', 'image/webp'].includes(String(image.mimeType))) return null;
    const match = image.dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/i);
    if (!match || match[1].toLowerCase() !== String(image.mimeType).toLowerCase()) return null;
    const bytes = Math.floor(match[2].length * 3 / 4) - (match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0);
    if (bytes <= 0 || bytes > MAX_IMAGE_BYTES) return null;
    totalBytes += bytes;
    if (totalBytes > MAX_IMAGE_BYTES) return null;
    images.push({ dataUrl: image.dataUrl, mimeType: match[1].toLowerCase() });
  }
  if (operation === 'responses' && providerId !== 'openai') return null;
  return {
    providerId,
    requestId,
    operation,
    systemPrompt: value.systemPrompt,
    userPrompt: value.userPrompt,
    model: value.model,
    jsonMode: value.jsonMode === true,
    maxTokens: Math.max(1, Math.min(16_000, Math.floor(maxTokens))),
    temperature: Math.max(0, Math.min(2, temperature)),
    webSearch: value.webSearch === true,
    analysisDepth: value.analysisDepth === 'deep' ? 'deep' : 'balanced',
    images,
  };
}

function modelUrl(providerId: ProviderId): string {
  if (providerId === 'gemini') return `${BASES[providerId]}/models`;
  if (providerId === 'claude') return `${BASES[providerId]}/models?limit=100`;
  return `${BASES[providerId]}/models`;
}

function authHeaders(providerId: ProviderId, apiKey: string): HeadersInit {
  if (providerId === 'gemini') return { 'x-goog-api-key': apiKey };
  if (providerId === 'claude') return { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
  if (providerId === 'openrouter') {
    headers['HTTP-Referer'] = 'https://zerootem.github.io/article-generator-tool/';
    headers['X-Title'] = 'ModWeeb Article Generator';
  }
  return headers;
}

function extractModelIds(providerId: ProviderId, data: JsonRecord): Array<{ id: string; name: string }> {
  const items = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
  return items.flatMap((item): Array<{ id: string; name: string }> => {
    if (!item || typeof item !== 'object') return [];
    const row = item as Record<string, unknown>;
    const raw = typeof row.id === 'string' ? row.id : typeof row.name === 'string' ? row.name.replace(/^models\//, '') : '';
    if (!raw || raw.length > 160 || /embedding|moderation|audio|transcri|tts|realtime|image/i.test(raw)) return [];
    if (providerId === 'gemini' && !/generateContent/i.test(String(row.supportedGenerationMethods || 'generateContent'))) return [];
    return [{ id: raw, name: typeof row.displayName === 'string' ? row.displayName : raw }];
  }).slice(0, 250);
}

export async function providerModels(request: Request, env: ProviderEnv, email: string): Promise<Response> {
  const body = await readJson(request, 4_000);
  const providerId = body?.providerId;
  if (!isProvider(providerId)) return json({ error: 'invalid_request' }, 400);
  const apiKey = await loadProviderKey(env, email, providerId);
  if (!apiKey) return json({ error: 'provider_key_not_configured' }, 404);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(modelUrl(providerId), { headers: authHeaders(providerId, apiKey), signal: controller.signal });
    if (!response.ok) return json({ error: response.status === 401 || response.status === 403 ? 'provider_auth_failed' : 'provider_upstream_error' }, response.status === 429 ? 429 : 502);
    const data = await response.json() as JsonRecord;
    return json({ models: extractModelIds(providerId, data) });
  } catch {
    return json({ error: 'provider_service_unavailable' }, 502);
  } finally {
    clearTimeout(timeout);
  }
}

function safeSources(value: unknown): Array<{ title: string; url: string }> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): Array<{ title: string; url: string }> => {
    if (!entry || typeof entry !== 'object') return [];
    const row = entry as Record<string, unknown>;
    const rawUrl = typeof row.url === 'string' ? row.url : typeof row.uri === 'string' ? row.uri : '';
    try {
      const url = new URL(rawUrl);
      if (url.protocol !== 'https:') return [];
      const title = typeof row.title === 'string' ? row.title.replace(/[\u0000-\u001f]/g, '').slice(0, 200) : url.hostname;
      return [{ title, url: url.href }];
    } catch { return []; }
  }).slice(0, 12);
}

function extractResponse(providerId: ProviderId, data: JsonRecord): { text: string; sources: Array<{ title: string; url: string }>; usage: JsonRecord } {
  let text = '';
  const usage = (data.usage && typeof data.usage === 'object' ? data.usage : {}) as JsonRecord;
  let sources: Array<{ title: string; url: string }> = [];
  if (providerId === 'claude') {
    const content = Array.isArray(data.content) ? data.content : [];
    text = content.flatMap((part) => part && typeof part === 'object' && typeof (part as JsonRecord).text === 'string' ? [(part as JsonRecord).text as string] : []).join('\n');
  } else if (providerId === 'gemini') {
    const candidate = Array.isArray(data.candidates) ? data.candidates[0] as JsonRecord | undefined : undefined;
    const content = candidate?.content as JsonRecord | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    text = parts.flatMap((part) => part && typeof part === 'object' && typeof (part as JsonRecord).text === 'string' ? [(part as JsonRecord).text as string] : []).join('\n');
  } else if (providerId === 'openai' && typeof data.output_text === 'string') {
    text = data.output_text;
    const output = Array.isArray(data.output) ? data.output : [];
    sources = safeSources(output.flatMap((item) => item && typeof item === 'object' ? ((item as JsonRecord).content as unknown[] || []) : [])
      .flatMap((part) => part && typeof part === 'object' ? ((part as JsonRecord).annotations as unknown[] || []) : []));
  } else {
    const choices = Array.isArray(data.choices) ? data.choices : [];
    const message = choices[0] && typeof choices[0] === 'object' ? (choices[0] as JsonRecord).message as JsonRecord | undefined : undefined;
    const content = message?.content;
    text = typeof content === 'string' ? content : Array.isArray(content)
      ? content.flatMap((part) => part && typeof part === 'object' && typeof (part as JsonRecord).text === 'string' ? [(part as JsonRecord).text as string] : []).join('\n')
      : '';
  }
  if (providerId === 'openai' && Array.isArray(data.output)) {
    const output = data.output as JsonRecord[];
    const searchSources = output.filter((item) => item.type === 'web_search_call').flatMap((item) => {
      const action = item.action as JsonRecord | undefined;
      return Array.isArray(action?.sources) ? action.sources : [];
    });
    sources = [...sources, ...safeSources(searchSources)].filter((source, index, all) => all.findIndex((item) => item.url === source.url) === index).slice(0, 12);
  }
  return { text, sources, usage };
}

function normalizedUsage(providerId: ProviderId, usage: JsonRecord): { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null } {
  const input = Number(providerId === 'gemini' ? usage.promptTokenCount : providerId === 'claude' ? usage.input_tokens : providerId === 'openai' && (usage.input_tokens !== undefined) ? usage.input_tokens : usage.prompt_tokens);
  const output = Number(providerId === 'gemini' ? usage.candidatesTokenCount : providerId === 'claude' ? usage.output_tokens : providerId === 'openai' && (usage.output_tokens !== undefined) ? usage.output_tokens : usage.completion_tokens);
  const inputTokens = Number.isFinite(input) && input >= 0 ? Math.floor(input) : null;
  const outputTokens = Number.isFinite(output) && output >= 0 ? Math.floor(output) : null;
  const totalRaw = Number(providerId === 'gemini' ? usage.totalTokenCount : usage.total_tokens);
  const totalTokens = Number.isFinite(totalRaw) && totalRaw >= 0 ? Math.floor(totalRaw)
    : inputTokens !== null && outputTokens !== null ? inputTokens + outputTokens : null;
  return { inputTokens, outputTokens, totalTokens };
}

function providerRequestUrl(input: ProviderInput): string {
  if (input.operation === 'responses') return `${BASES.openai}/responses`;
  if (input.providerId === 'gemini') return `${BASES.gemini}/models/${encodeURIComponent(input.model)}:generateContent`;
  if (input.providerId === 'claude') return `${BASES.claude}/messages`;
  return `${BASES[input.providerId]}/chat/completions`;
}

function providerRequestBody(input: ProviderInput): JsonRecord {
  if (input.operation === 'responses') {
    const userContent: JsonRecord[] = [{ type: 'input_text', text: input.userPrompt }];
    for (const image of input.images) userContent.push({ type: 'input_image', image_url: image.dataUrl });
    return {
      model: input.model,
      input: [
        { role: 'system', content: [{ type: 'input_text', text: input.systemPrompt }] },
        { role: 'user', content: userContent },
      ],
      max_output_tokens: input.maxTokens,
      temperature: input.temperature,
      ...(input.jsonMode ? { text: { format: { type: 'json_object' } } } : {}),
      ...(input.analysisDepth === 'deep' ? { reasoning: { effort: 'high' } } : {}),
      ...(input.webSearch ? { tools: [{ type: 'web_search', search_context_size: 'medium' }], include: ['web_search_call.action.sources'] } : {}),
    };
  }
  if (input.providerId === 'gemini') {
    const parts: JsonRecord[] = [{ text: input.userPrompt }];
    for (const image of input.images) {
      const match = image.dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/i);
      if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
    }
    return {
      systemInstruction: { parts: [{ text: input.systemPrompt }] },
      contents: [{ role: 'user', parts }],
      generationConfig: {
        maxOutputTokens: input.maxTokens,
        temperature: input.temperature,
        ...(input.jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
    };
  }
  if (input.providerId === 'claude') {
    const content: JsonRecord[] = [{ type: 'text', text: input.userPrompt }];
    for (const image of input.images) {
      const match = image.dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/i);
      if (match) content.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } });
    }
    return {
      model: input.model,
      system: input.systemPrompt,
      messages: [{ role: 'user', content }],
      max_tokens: input.maxTokens,
      temperature: input.temperature,
    };
  }
  const content: JsonRecord[] = [{ type: 'text', text: input.userPrompt }];
  for (const image of input.images) {
    const match = image.dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,(.+)$/i);
    if (match) content.push({ type: 'image_url', image_url: { url: image.dataUrl } });
  }
  return {
    model: input.model,
    messages: [
      { role: 'system', content: input.systemPrompt },
      { role: 'user', content: input.images.length ? content : input.userPrompt },
    ],
    max_tokens: Math.min(input.providerId === 'deepseek' ? 8_192 : input.maxTokens, input.maxTokens),
    temperature: input.temperature,
    ...(input.jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function generateProvider(request: Request, env: ProviderEnv, email: string): Promise<Response> {
  if (!env.AI_SETTINGS) return json({ error: 'service_not_configured' }, 503);
  if (!(await cryptoKey(env))) return json({ error: 'provider_vault_not_configured' }, 503);
  const raw = await readJson(request, MAX_PROVIDER_BODY_BYTES);
  if (!raw) return json({ error: 'invalid_request' }, 400);
  const input = validateProviderInput(raw);
  if (!input) return json({ error: 'invalid_request' }, 400);
  const apiKey = await loadProviderKey(env, email, input.providerId);
  if (!apiKey) return json({ error: 'provider_key_not_configured' }, 404);

  const requestKey = `${PROVIDER_REQUEST_PREFIX}${email}:${input.requestId}`;
  const digest = await sha256(JSON.stringify({ ...raw, email }));
  try {
    const existing = await env.AI_SETTINGS.get<JsonRecord>(requestKey, 'json');
    if (existing) {
      if (existing.digest !== digest) return json({ error: 'provider_request_conflict' }, 409);
      if (existing.state === 'completed' && typeof existing.encryptedResult === 'string') {
        const clear = await unseal(env, requestKey, existing.encryptedResult);
        if (!clear) return json({ error: 'provider_result_unavailable' }, 409);
        return new Response(clear, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
      }
      return json({ error: existing.state === 'unknown' ? 'provider_result_unknown' : 'provider_request_in_progress' }, 409);
    }
    await env.AI_SETTINGS.put(requestKey, JSON.stringify({ state: 'processing', digest }), { expirationTtl: PROVIDER_REQUEST_TTL_SECONDS });
  } catch {
    return json({ error: 'provider_idempotency_unavailable' }, 503);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  let upstream: Response;
  try {
    const headers = new Headers(authHeaders(input.providerId, apiKey));
    headers.set('Content-Type', 'application/json');
    const body = providerRequestBody(input);
    upstream = await fetch(providerRequestUrl(input), { method: 'POST', headers, body: JSON.stringify(body), signal: controller.signal });
  } catch {
    try { await env.AI_SETTINGS.put(requestKey, JSON.stringify({ state: 'unknown', digest }), { expirationTtl: PROVIDER_REQUEST_TTL_SECONDS }); } catch { /* keep the existing reservation */ }
    return json({ error: 'provider_result_unknown' }, 502);
  } finally {
    clearTimeout(timeout);
  }

  if (!upstream.ok) {
    const uncertain = upstream.status >= 500 || upstream.status === 408 || upstream.status === 429;
    try {
      await env.AI_SETTINGS.put(requestKey, JSON.stringify({ state: uncertain ? 'unknown' : 'failed', digest }), { expirationTtl: PROVIDER_REQUEST_TTL_SECONDS });
    } catch { /* the reservation still prevents an automatic replay */ }
    const code = upstream.status === 401 || upstream.status === 403 ? 'provider_auth_failed'
      : upstream.status === 429 ? 'provider_rate_limited'
        : upstream.status === 404 ? 'provider_model_not_found' : 'provider_upstream_error';
    return json({ error: code }, upstream.status === 429 || upstream.status === 404 ? upstream.status : 502);
  }

  try {
    const data = await upstream.json() as JsonRecord;
    const parsed = extractResponse(input.providerId, data);
    if (!parsed.text.trim()) {
      try { await env.AI_SETTINGS.put(requestKey, JSON.stringify({ state: 'unknown', digest }), { expirationTtl: PROVIDER_REQUEST_TTL_SECONDS }); } catch { /* reserved */ }
      return json({ error: 'provider_result_unknown' }, 502);
    }
    const usage = normalizedUsage(input.providerId, parsed.usage);
    const at = new Date().toISOString();
    let usageTracked = false;
    try {
      await env.AI_SETTINGS.put(`${PROVIDER_USAGE_PREFIX}${email}:${input.requestId}`, JSON.stringify({
        providerId: input.providerId, model: input.model, at, ...usage,
      }), { expirationTtl: PROVIDER_USAGE_TTL_SECONDS });
      usageTracked = true;
    } catch { /* do not discard a successful generation if metrics storage is unavailable */ }
    const result = { text: parsed.text, sources: parsed.sources, usage, usageTracked };
    const clearResult = JSON.stringify(result);
    const encryptedResult = await seal(env, requestKey, clearResult);
    if (!encryptedResult) return json({ ...result, usageTracked: false }, 200);
    try {
      await env.AI_SETTINGS.put(requestKey, JSON.stringify({ state: 'completed', digest, encryptedResult }), { expirationTtl: PROVIDER_REQUEST_TTL_SECONDS });
    } catch {
      return json({ ...result, usageTracked: false }, 200);
    }
    return json(result);
  } catch {
    try { await env.AI_SETTINGS.put(requestKey, JSON.stringify({ state: 'unknown', digest }), { expirationTtl: PROVIDER_REQUEST_TTL_SECONDS }); } catch { /* reserved */ }
    return json({ error: 'provider_result_unknown' }, 502);
  }
}

export async function providerUsage(env: ProviderEnv, email: string): Promise<Response> {
  if (!env.AI_SETTINGS || !env.AI_SETTINGS.list) return json({ error: 'service_not_configured' }, 503);
  const listKv = env.AI_SETTINGS.list.bind(env.AI_SETTINGS);
  const prefix = `${PROVIDER_USAGE_PREFIX}${email}:`;
  const summary: Record<string, { requests: number; inputTokens: number; outputTokens: number; totalTokens: number; unknownTokenCounts: number }> = {};
  const recent: JsonRecord[] = [];
  let cursor: string | undefined;
  let pages = 0;
  let truncated = false;
  try {
    do {
      const page = await listKv({ prefix, limit: 1000, ...(cursor ? { cursor } : {}) });
      for (const item of page.keys) {
        const record = await env.AI_SETTINGS.get<JsonRecord>(item.name, 'json');
        if (!record || !isProvider(record.providerId)) continue;
        const row = summary[record.providerId] || (summary[record.providerId] = { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, unknownTokenCounts: 0 });
        row.requests += 1;
        const inputTokens = typeof record.inputTokens === 'number' ? record.inputTokens : null;
        const outputTokens = typeof record.outputTokens === 'number' ? record.outputTokens : null;
        const totalTokens = typeof record.totalTokens === 'number' ? record.totalTokens : null;
        if (inputTokens === null || outputTokens === null || totalTokens === null) row.unknownTokenCounts += 1;
        else {
          row.inputTokens += inputTokens;
          row.outputTokens += outputTokens;
          row.totalTokens += totalTokens;
        }
        recent.push({ providerId: record.providerId, model: record.model, at: record.at, inputTokens, outputTokens, totalTokens });
      }
      pages += 1;
      if (page.list_complete) break;
      if (pages >= 10 || !page.cursor) { truncated = true; break; }
      cursor = page.cursor;
    } while (true);
  } catch {
    return json({ error: 'provider_usage_unavailable' }, 503);
  }
  recent.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  return json({
    periodDays: 90,
    measuredAt: new Date().toISOString(),
    truncated,
    quotaAvailable: null,
    costEstimate: null,
    note: 'يعرض هذا السجل طلبات الأداة ورموز الاستخدام التي أبلغ عنها المزود فقط؛ لا تتوفر منه حصص الحساب أو تكلفته المالية، ولا تُقدّر هذه القيم.',
    providers: summary,
    recent: recent.slice(0, 50),
  });
}
