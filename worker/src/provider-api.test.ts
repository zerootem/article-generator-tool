import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateProvider, getProviderStatus, migrateProviderKeys, providerModels, providerUsage } from './provider-api';

const owner = 'owner@example.com';
const requestId = '123e4567-e89b-42d3-a456-426614174000';
const vaultSecret = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));

afterEach(() => vi.unstubAllGlobals());

function createEnv() {
  const values = new Map<string, string>();
  return {
    values,
    env: {
      AI_PROVIDER_VAULT_KEY: vaultSecret,
      AI_SETTINGS: {
        async get<T = unknown>(key: string, type?: 'json'): Promise<T | null> {
          const value = values.get(key);
          if (value === undefined) return null;
          return (type === 'json' ? JSON.parse(value) : value) as T;
        },
        async put(key: string, value: string) { values.set(key, value); },
        async delete(key: string) { values.delete(key); },
        async list({ prefix = '' }: { prefix?: string }) {
          return { keys: [...values.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
        },
      },
    },
  };
}

function post(url: string, body: unknown): Request {
  return new Request(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) });
}

async function migrate(env: ReturnType<typeof createEnv>['env'], key = 'provider-secret-test') {
  const response = await migrateProviderKeys(post('https://worker.example/api/admin/provider-keys/migrate', { keys: { deepseek: key, openai: key } }), env, owner);
  expect(response.status).toBe(200);
  return response;
}

describe('Cloudflare provider key vault and API routing', () => {
  it('encrypts migrated provider keys at rest and exposes only configured flags', async () => {
    const { env, values } = createEnv();
    const key = 'private-provider-secret-987654';
    await migrate(env, key);
    expect([...values.values()].some((value) => value.includes(key))).toBe(false);
    const status = await getProviderStatus(env, owner);
    expect(await status.json()).toMatchObject({ vaultConfigured: true, providers: { openai: true, deepseek: true, gemini: false } });
  });

  it('routes DeepSeek generation through its expected endpoint and replays a completed result without another upstream call', async () => {
    const { env } = createEnv();
    await migrate(env, 'deepseek-secret-987654');
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      choices: [{ message: { content: 'نتيجة' } }],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const input = { providerId: 'deepseek', requestId, operation: 'chat', systemPrompt: 'system', userPrompt: 'hello', model: 'deepseek-chat' };
    const first = await generateProvider(post('https://worker.example/api/provider/generate', input), env, owner);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ text: 'نتيجة', usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 }, usageTracked: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://api.deepseek.com/chat/completions');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer deepseek-secret-987654');

    const repeated = await generateProvider(post('https://worker.example/api/provider/generate', input), env, owner);
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ text: 'نتيجة' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const usage = await providerUsage(env, owner);
    expect(await usage.json()).toMatchObject({ providers: { deepseek: { requests: 1, inputTokens: 11, outputTokens: 7, totalTokens: 18 } } });
  });

  it('rejects malformed custom model identifiers before calling the provider', async () => {
    const { env } = createEnv();
    await migrate(env, 'deepseek-secret-987654');
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await generateProvider(post('https://worker.example/api/provider/generate', {
      providerId: 'deepseek', requestId, operation: 'chat', systemPrompt: 'rules', userPrompt: 'hello', model: 'deepseek model with spaces',
    }), env, owner);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('routes OpenAI Responses with web search and returns only sanitized HTTPS sources', async () => {
    const { env } = createEnv();
    await migrate(env, 'openai-secret-987654');
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({
      output_text: 'إجابة مع مصادر',
      output: [{ type: 'web_search_call', action: { sources: [
        { title: 'Source', url: 'https://example.com/page' }, { title: 'Unsafe', url: 'javascript:alert(1)' },
      ] } }],
      usage: { input_tokens: 4, output_tokens: 6, total_tokens: 10 },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await generateProvider(post('https://worker.example/api/provider/generate', {
      providerId: 'openai', requestId, operation: 'responses', systemPrompt: 'rules', userPrompt: 'find facts',
      model: 'gpt-4o-mini', webSearch: true, analysisDepth: 'deep',
    }), env, owner);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ text: 'إجابة مع مصادر', sources: [{ title: 'Source', url: 'https://example.com/page' }] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://api.openai.com/v1/responses');
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: 'gpt-4o-mini', reasoning: { effort: 'high' }, tools: [{ type: 'web_search', search_context_size: 'medium' }] });
  });

  it('locks an uncertain provider result and does not send the same request again', async () => {
    const { env } = createEnv();
    await migrate(env, 'deepseek-secret-987654');
    const fetchMock = vi.fn(async () => { throw new Error('connection dropped'); });
    vi.stubGlobal('fetch', fetchMock);
    const input = { providerId: 'deepseek', requestId, operation: 'chat', systemPrompt: 'rules', userPrompt: 'hello', model: 'deepseek-chat' };
    const first = await generateProvider(post('https://worker.example/api/provider/generate', input), env, owner);
    expect(first.status).toBe(502);
    expect(await first.json()).toEqual({ error: 'provider_result_unknown' });
    const second = await generateProvider(post('https://worker.example/api/provider/generate', input), env, owner);
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'provider_result_unknown' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('lists DeepSeek models through the server-side vault without returning the API key', async () => {
    const { env } = createEnv();
    await migrate(env, 'deepseek-secret-987654');
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify({ data: [{ id: 'deepseek-chat' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await providerModels(post('https://worker.example/api/provider/models', { providerId: 'deepseek' }), env, owner);
    const body = await response.json();
    expect(body).toEqual({ models: [{ id: 'deepseek-chat', name: 'deepseek-chat' }] });
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.deepseek.com/models');
    expect(JSON.stringify(body)).not.toContain('deepseek-secret-987654');
  });
});
