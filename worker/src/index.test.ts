import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { createManusTask, getManusTaskStatus, validateGeneratePayload, validateManusPayload, type WorkerEnv } from './index';
import { validateNewsSource } from './news-automation';

const allowedOrigin = 'https://zerootem.github.io';
const baseEnv: WorkerEnv = {
  ALLOWED_ORIGINS: allowedOrigin,
  TEAM_DOMAIN: 'https://team.cloudflareaccess.com',
  POLICY_AUD: 'test-audience',
  ADMIN_EMAIL: 'owner@example.com',
};

afterEach(() => vi.unstubAllGlobals());

describe('worker API guardrails', () => {
  it('accepts only bounded non-empty prompts', () => {
    expect(validateGeneratePayload({ systemPrompt: 'system', userPrompt: 'article' })).toMatchObject({
      systemPrompt: 'system', userPrompt: 'article', jsonMode: false,
    });
    expect(validateGeneratePayload({ systemPrompt: '', userPrompt: 'article' })).toBeNull();
    expect(validateGeneratePayload({ systemPrompt: 's'.repeat(16_001), userPrompt: 'article' })).toBeNull();
    expect(validateGeneratePayload(['system', 'user'])).toBeNull();
  });

  it('returns a basic health response without disclosing configuration', async () => {
    const response = await worker.fetch(new Request('https://worker.example/api/health'), baseEnv);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('rejects an unlisted origin before performing any API action', async () => {
    const response = await worker.fetch(new Request('https://worker.example/api/admin/status', {
      headers: { Origin: 'https://attacker.example' },
    }), baseEnv);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'origin_not_allowed' });
  });

  it('reports a missing generic API provider key separately from other service configuration', async () => {
    const response = await worker.fetch(new Request('https://worker.example/api/generate', {
      method: 'POST',
      headers: { Origin: allowedOrigin, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ systemPrompt: 'rules', userPrompt: 'topic' }),
    }), {
      ...baseEnv,
      AI_MODEL: 'gpt-4.1-mini',
      AI_SETTINGS: { get: async () => null, put: async () => {} },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    }, {
      access: { aud: 'test-audience', getIdentity: async () => ({ email: 'owner@example.com' }) },
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'provider_not_configured' });
  });

  it('requires an Access JWT for admin status even when origin is allowed', async () => {
    const response = await worker.fetch(new Request('https://worker.example/api/admin/status', {
      headers: { Origin: allowedOrigin },
    }), baseEnv);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'unauthorized' });
  });

  it('accepts Cloudflare Worker Access context only for the configured audience and owner', async () => {
    const request = new Request('https://worker.example/api/admin/status', {
      headers: { Origin: allowedOrigin },
    });
    const context = {
      access: {
        aud: 'test-audience',
        getIdentity: async () => ({ email: 'OWNER@example.com' }),
      },
    };
    const response = await worker.fetch(request, { ...baseEnv, TEAM_DOMAIN: undefined }, context);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ authenticated: true, email: 'owner@example.com' });
  });

  it('rejects Worker Access context with a different audience or a different email', async () => {
    const request = new Request('https://worker.example/api/admin/status', {
      headers: { Origin: allowedOrigin },
    });
    const otherAudience = await worker.fetch(request, baseEnv, {
      access: { aud: 'other-audience', getIdentity: async () => ({ email: 'owner@example.com' }) },
    });
    const otherEmail = await worker.fetch(request, baseEnv, {
      access: { aud: 'test-audience', getIdentity: async () => ({ email: 'other@example.com' }) },
    });
    expect(otherAudience.status).toBe(401);
    expect(otherEmail.status).toBe(401);
  });

  it('requires an Access JWT for both Manus task routes', async () => {
    const create = await worker.fetch(new Request('https://worker.example/api/manus/create', {
      method: 'POST',
      headers: { Origin: allowedOrigin, 'Content-Type': 'text/plain' },
      body: JSON.stringify({ systemPrompt: 'rules', userPrompt: 'topic' }),
    }), baseEnv);
    const status = await worker.fetch(new Request('https://worker.example/api/manus/status?job_id=123e4567-e89b-42d3-a456-426614174000', {
      headers: { Origin: allowedOrigin },
    }), baseEnv);
    expect(create.status).toBe(401);
    expect(status.status).toBe(401);
  });
});

describe('Manus Lite task flow', () => {
  const owner = 'owner@example.com';
  const requestId = '123e4567-e89b-42d3-a456-426614174000';
  const taskRequest = () => new Request('https://worker.example/api/manus/create', {
    method: 'POST',
    headers: { Origin: allowedOrigin, 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ systemPrompt: 'Write a valid article JSON.', userPrompt: 'Topic: privacy', requestId }),
  });

  it('validates bounded non-empty prompts', () => {
    expect(validateManusPayload({ systemPrompt: 'rules', userPrompt: 'topic', requestId })).toMatchObject({
      systemPrompt: 'rules', userPrompt: 'topic', requestId, jsonMode: false, webSearch: false, analysisDepth: 'balanced', taskType: 'ai',
    });
    expect(validateManusPayload({ systemPrompt: ' ', userPrompt: 'topic' })).toBeNull();
    expect(validateManusPayload({ systemPrompt: 'x'.repeat(21_310), userPrompt: 'topic', requestId })).not.toBeNull();
    expect(validateManusPayload({ systemPrompt: 'x'.repeat(26_001), userPrompt: 'topic', requestId })).toBeNull();
    expect(validateManusPayload({ systemPrompt: 'rules', userPrompt: 'y'.repeat(16_001), requestId })).toBeNull();
    expect(validateManusPayload({ systemPrompt: 'x'.repeat(20_000), userPrompt: 'y'.repeat(6_001), requestId })).toBeNull();
  });

  it('rejects an estimated overlong Manus prompt before rate limiting, KV writes, or upstream calls', async () => {
    const fetchMock = vi.fn();
    const put = vi.fn(async () => {});
    const rateLimit = vi.fn(async () => ({ success: true }));
    vi.stubGlobal('fetch', fetchMock);
    const request = new Request('https://worker.example/api/manus/create', {
      method: 'POST',
      headers: { Origin: allowedOrigin, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ systemPrompt: 'rules', userPrompt: 'م'.repeat(5_000), requestId }),
    });
    const response = await createManusTask(request, {
      ...baseEnv,
      MANUS_API_KEY: 'test-manus-secret',
      AI_SETTINGS: { get: async () => null, put },
      AI_RATE_LIMITER: { limit: rateLimit },
    }, owner);

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: 'manus_prompt_too_long' });
    expect(rateLimit).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts the compact article prompt with Worker instructions and creates the Lite task', async () => {
    vi.stubGlobal('window', {});
    // @ts-expect-error This legacy browser-global prompt module has no TypeScript declaration.
    await import('../../src/prompts/index.js');
    const prompt = (globalThis as typeof globalThis & { window: { modweebPrompts?: { articleManus?: (params: Record<string, unknown>) => { systemPrompt: string; userPrompt: string } } } })
      .window.modweebPrompts!.articleManus!({ topic: 'بلوجر', mainKeyword: 'بلوجر' });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/usage.availableCredits')
      ? new Response(JSON.stringify({ total_credits: 25 }), { status: 200 })
      : new Response(JSON.stringify({ task_id: 'compact-article-task' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const request = new Request('https://worker.example/api/manus/create', {
      method: 'POST',
      headers: { Origin: allowedOrigin, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ ...prompt, requestId, taskType: 'article', jsonMode: true }),
    });
    const response = await createManusTask(request, {
      ...baseEnv,
      MANUS_API_KEY: 'test-manus-secret',
      AI_SETTINGS: { get: async () => null, put: async () => {} },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    }, owner);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith('https://api.manus.ai/v2/task.create', expect.anything());
  });

  it('creates a private Lite task and stores its upstream ID only in owner-bound KV', async () => {
    const values = new Map<string, string>();
    const put = vi.fn(async (key: string, value: string, options?: { expirationTtl?: number }) => {
      values.set(key, value);
      if (key.startsWith('manus-task:') || key.startsWith('manus-request:')) expect(options?.expirationTtl).toBe(86_400);
    });
    const get = async <T = unknown>(key: string, _type?: 'json'): Promise<T | null> => {
      const value = values.get(key);
      return value ? JSON.parse(value) as T : null;
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input).endsWith('/usage.availableCredits')
        ? new Response(JSON.stringify({ total_credits: 25 }), { status: 200 })
        : new Response(JSON.stringify({ task_id: 'upstream-task-123' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const env: WorkerEnv = {
      ...baseEnv,
      MANUS_API_KEY: 'test-manus-secret',
      AI_SETTINGS: { get, put },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    };

    const response = await createManusTask(taskRequest(), env, owner);
    const body = await response.json() as { jobId?: string };
    expect(response.status).toBe(200);
    expect(body.jobId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(values.size).toBe(3);
    expect([...values.entries()].find(([key]) => key.startsWith('manus-task:'))?.[1]).toEqual(JSON.stringify({ taskId: 'upstream-task-123', email: owner }));
    expect(JSON.stringify(body)).not.toContain('upstream-task-123');
    expect(put).toHaveBeenCalledWith(expect.stringMatching(/^manus-task:/), expect.any(String), { expirationTtl: 86_400 });

    const [url, init] = fetchMock.mock.calls.find(([value]) => String(value).endsWith('/v2/task.create'))!;
    expect(String(url)).toBe('https://api.manus.ai/v2/task.create');
    expect(new Headers(init?.headers).get('x-manus-api-key')).toBe('test-manus-secret');
    const upstreamBody = JSON.parse(String(init?.body));
    expect(upstreamBody).toMatchObject({ agent_profile: 'lite', share_visibility: 'private', interactive_mode: false, hide_in_task_list: true });
    expect(upstreamBody.message.content).toHaveLength(1);
    expect(upstreamBody.message.content[0].text).toContain('Write a valid article JSON.');
    expect(upstreamBody.message.content[0].text).toContain('Topic: privacy');
  });

  it('returns the prior job for the same requestId and refuses a changed payload under that ID', async () => {
    const values = new Map<string, string>();
    const get = async <T = unknown>(key: string): Promise<T | null> => values.has(key) ? JSON.parse(values.get(key)!) as T : null;
    const put = async (key: string, value: string) => { values.set(key, value); };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/usage.availableCredits')
      ? new Response(JSON.stringify({ total_credits: 25 }), { status: 200 })
      : new Response(JSON.stringify({ task_id: 'only-one-upstream-task' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const env: WorkerEnv = {
      ...baseEnv, MANUS_API_KEY: 'test-manus-secret', AI_SETTINGS: { get, put },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    };
    const first = await createManusTask(taskRequest(), env, owner);
    const firstBody = await first.json() as { jobId: string };
    const second = await createManusTask(taskRequest(), env, owner);
    const secondBody = await second.json() as { jobId: string; duplicate?: boolean };
    expect(secondBody).toMatchObject({ jobId: firstBody.jobId, duplicate: true });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/v2/task.create'))).toHaveLength(1);

    const changed = new Request('https://worker.example/api/manus/create', {
      method: 'POST', headers: { Origin: allowedOrigin },
      body: JSON.stringify({ systemPrompt: 'Write a valid article JSON.', userPrompt: 'Different prompt', requestId }),
    });
    const conflict = await createManusTask(changed, env, owner);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: 'manus_request_conflict' });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/v2/task.create'))).toHaveLength(1);
  });

  it('does not submit to Manus when the official balance is zero and caches the preflight failure', async () => {
    const values = new Map<string, string>();
    const get = async <T = unknown>(key: string): Promise<T | null> => values.has(key) ? JSON.parse(values.get(key)!) as T : null;
    const put = async (key: string, value: string) => { values.set(key, value); };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ total_credits: 0 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const env: WorkerEnv = {
      ...baseEnv, MANUS_API_KEY: 'test-manus-secret', AI_SETTINGS: { get, put },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    };
    const first = await createManusTask(taskRequest(), env, owner);
    const second = await createManusTask(taskRequest(), env, owner);
    expect(first.status).toBe(402);
    expect(await first.json()).toEqual({ error: 'manus_no_available_credits' });
    expect(await second.json()).toEqual({ error: 'manus_no_available_credits' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('locks an ambiguous Manus creation result and refuses a second upstream submission', async () => {
    const values = new Map<string, string>();
    const get = async <T = unknown>(key: string): Promise<T | null> => values.has(key) ? JSON.parse(values.get(key)!) as T : null;
    const put = async (key: string, value: string) => { values.set(key, value); };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/usage.availableCredits')) return new Response(JSON.stringify({ total_credits: 25 }), { status: 200 });
      throw new Error('connection dropped after submission');
    });
    vi.stubGlobal('fetch', fetchMock);
    const env: WorkerEnv = {
      ...baseEnv, MANUS_API_KEY: 'test-manus-secret', AI_SETTINGS: { get, put },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    };
    const first = await createManusTask(taskRequest(), env, owner);
    const second = await createManusTask(taskRequest(), env, owner);
    expect(await first.json()).toEqual({ error: 'manus_service_unavailable' });
    expect(await second.json()).toEqual({ error: 'manus_result_unknown' });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/v2/task.create'))).toHaveLength(1);
  });

  it('validates chat options and image data without accepting mismatched or oversized images', () => {
    const valid = validateManusPayload({
      systemPrompt: 'chat rules', userPrompt: 'describe this image', requestId, jsonMode: false,
      webSearch: true, analysisDepth: 'deep', taskType: 'chat',
      images: [{ name: 'photo.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,aGVsbG8=' }],
    });
    expect(valid).toMatchObject({ webSearch: true, analysisDepth: 'deep', taskType: 'chat' });
    expect(valid?.images?.[0]).toMatchObject({ name: 'photo.png', mimeType: 'image/png' });
    expect(validateManusPayload({ systemPrompt: 'rules', userPrompt: 'look', requestId, images: [{
      name: 'bad.png', mimeType: 'image/jpeg', dataUrl: 'data:image/png;base64,aGVsbG8=',
    }] })).toBeNull();
    expect(validateManusPayload({ systemPrompt: 'rules', userPrompt: 'look', requestId, taskType: 'image' })).toMatchObject({ taskType: 'image' });
    expect(validateManusPayload({ systemPrompt: 'rules', userPrompt: 'look', requestId, taskType: 'unknown' })).toBeNull();
  });

  it('creates a generic private chat task with web-search instructions and an image file part', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => String(input).endsWith('/usage.availableCredits')
      ? new Response(JSON.stringify({ total_credits: 25 }), { status: 200 })
      : new Response(JSON.stringify({ task_id: 'chat-task-321' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const env: WorkerEnv = {
      ...baseEnv,
      MANUS_API_KEY: 'test-manus-secret',
      AI_SETTINGS: { get: async () => null, put: async () => {} },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    };
    const request = new Request('https://worker.example/api/manus/create', {
      method: 'POST',
      headers: { Origin: allowedOrigin, 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({
        systemPrompt: 'Answer the user in Arabic.', userPrompt: 'What is in this picture?', requestId,
        taskType: 'chat', webSearch: true, analysisDepth: 'deep',
        images: [{ name: 'photo.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,aGVsbG8=' }],
      }),
    });
    const response = await createManusTask(request, env, owner);
    expect(response.status).toBe(200);
    const taskCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/v2/task.create'));
    const upstream = JSON.parse(String(taskCall?.[1]?.body));
    expect(upstream.title).toBe('محادثة من أداة ModWeeb');
    expect(upstream.message.content).toHaveLength(2);
    expect(upstream.message.content[0].text).toContain('ابحث عن معلومات حديثة');
    expect(upstream.message.content[0].text).toContain('دون كشف سلسلة التفكير الداخلية');
    expect(upstream.message.content[1]).toMatchObject({
      type: 'file', file_data: 'data:image/png;base64,aGVsbG8=', filename: 'photo.png', mime_type: 'image/png',
    });
  });

  it('does not create an upstream task when the account rate limit rejects the request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const response = await createManusTask(taskRequest(), {
      ...baseEnv,
      MANUS_API_KEY: 'secret',
      AI_SETTINGS: { get: async () => null, put: async () => {} },
      AI_RATE_LIMITER: { limit: async () => ({ success: false }) },
    }, owner);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: 'rate_limited' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a running state and refuses status access by a different owner', async () => {
    const record = { taskId: 'upstream-task-123', email: owner };
    const get = async <T = unknown>(_key: string, _type?: 'json'): Promise<T | null> => record as T;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ task: { status: 'running' } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const env: WorkerEnv = {
      ...baseEnv,
      MANUS_API_KEY: 'secret',
      AI_SETTINGS: { get, put: async () => {} },
    };
    const url = 'https://worker.example/api/manus/status?job_id=123e4567-e89b-42d3-a456-426614174000';
    const otherOwner = await getManusTaskStatus(new Request(url), env, 'other@example.com');
    expect(otherOwner.status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();

    const response = await getManusTaskStatus(new Request(url), env, owner);
    expect(await response.json()).toEqual({ status: 'running' });
    expect(String(fetchMock.mock.calls[0][0])).toContain('/v2/task.detail?task_id=upstream-task-123');
  });

  it('fetches the final result only after the task is stopped with no background jobs', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ task: { status: 'stopped', has_running_background_jobs: false } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ messages: [
        { type: 'assistant_message', assistant_message: { delivery_kind: 'message', content: 'progress note' } },
        { type: 'assistant_message', assistant_message: { delivery_kind: 'result', content: '{"title":"A useful article"}' } },
      ] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await getManusTaskStatus(new Request('https://worker.example/api/manus/status?job_id=123e4567-e89b-42d3-a456-426614174000'), {
      ...baseEnv,
      MANUS_API_KEY: 'secret',
      AI_SETTINGS: { get: async <T = unknown>() => ({ taskId: 'upstream-task-123', email: owner }) as T, put: async () => {} },
    }, owner);
    expect(await response.json()).toEqual({ status: 'completed', text: '{"title":"A useful article"}', images: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain('/v2/task.listMessages?');
  });

  it('reports waiting and failed tasks without attempting to read a result', async () => {
    const statusFetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ task: { status: 'waiting' } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ task: { status: 'error' } }), { status: 200 }));
    vi.stubGlobal('fetch', statusFetch);
    const env: WorkerEnv = {
      ...baseEnv,
      MANUS_API_KEY: 'secret',
      AI_SETTINGS: { get: async <T = unknown>() => ({ taskId: 'upstream-task-123', email: owner }) as T, put: async () => {} },
    };
    const url = 'https://worker.example/api/manus/status?job_id=123e4567-e89b-42d3-a456-426614174000';
    expect(await (await getManusTaskStatus(new Request(url), env, owner)).json()).toEqual({ status: 'waiting' });
    expect(statusFetch).toHaveBeenCalledTimes(1);
    const failed = await getManusTaskStatus(new Request(url), env, owner);
    expect(await failed.json()).toEqual({ status: 'failed' });
    expect(statusFetch).toHaveBeenCalledTimes(2);
  });

  it('returns only supported HTTPS image attachments from a completed Manus task', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ task: { status: 'stopped', has_running_background_jobs: false } }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ messages: [{
        type: 'assistant_message',
        assistant_message: {
          delivery_kind: 'result',
          content: '',
          attachments: [
            { type: 'image', filename: 'cover.png', content_type: 'image/png', url: 'https://cdn.manus.example/cover.png?signature=x' },
            { type: 'image', filename: 'unsafe.svg', content_type: 'image/svg+xml', url: 'https://cdn.manus.example/unsafe.svg' },
            { type: 'image', filename: 'local.png', content_type: 'image/png', url: 'http://cdn.manus.example/local.png' },
          ],
        },
      }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const response = await getManusTaskStatus(new Request('https://worker.example/api/manus/status?job_id=123e4567-e89b-42d3-a456-426614174000'), {
      ...baseEnv,
      MANUS_API_KEY: 'secret',
      AI_SETTINGS: { get: async <T = unknown>() => ({ taskId: 'image-task-123', email: owner }) as T, put: async () => {} },
    }, owner);
    expect(await response.json()).toEqual({
      status: 'completed', text: '',
      images: [{ filename: 'cover.png', contentType: 'image/png', url: 'https://cdn.manus.example/cover.png?signature=x' }],
    });
  });

  it('verifies the secret with user.me and never returns the secret to the browser', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://api.manus.ai/v2/user.me');
      return new Response(JSON.stringify({ ok: true, user_id: 'manus-user-123' }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const secret = 'never-return-this-secret';
    const response = await worker.fetch(new Request('https://worker.example/api/admin/status', {
      headers: { Origin: allowedOrigin },
    }), {
      ...baseEnv,
      MANUS_API_KEY: secret,
      AI_SETTINGS: { get: async () => null, put: async () => {} },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    }, { access: { aud: 'test-audience', getIdentity: async () => ({ email: owner }) } });
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain('"manusConfigured":true');
    expect(body).toContain('"manusVerification":"valid"');
    expect(body).not.toContain(secret);
  });

  it('reports an invalid Manus secret distinctly from a transient verification failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const response = await worker.fetch(new Request('https://worker.example/api/admin/status', {
      headers: { Origin: allowedOrigin },
    }), {
      ...baseEnv, MANUS_API_KEY: 'invalid-secret',
      AI_SETTINGS: { get: async () => null, put: async () => {} },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    }, { access: { aud: 'test-audience', getIdentity: async () => ({ email: owner }) } });
    expect(await response.json()).toMatchObject({ manusConfigured: false, manusVerification: 'invalid' });
  });
});


describe('Workers AI routes', () => {
  const access = { access: { aud: 'test-audience', getIdentity: async () => ({ email: 'owner@example.com' }) } };
  const settings = new Map<string, string>();
  const env = (run: (model: string, input: Record<string, unknown>) => Promise<unknown> = async () => ({ response: 'نتيجة عربية' })): WorkerEnv => ({
    ...baseEnv,
    AI: { run },
    AI_SETTINGS: {
      get: async <T = unknown>(key: string, type?: 'json') => {
        const value = settings.get(key);
        if (value === undefined) return null;
        return (type === 'json' ? JSON.parse(value) : value) as T;
      },
      put: async (key: string, value: string) => { settings.set(key, value); },
    },
    AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    WORKERS_AI_ALLOWED_MODELS: '["@cf/meta/llama-3.3-70b-instruct-fp8-fast"]',
  });
  const request = (path: string, body?: unknown) => new Request(`https://worker.example${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: allowedOrigin, ...(body === undefined ? {} : { 'Content-Type': 'text/plain;charset=UTF-8' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  it('routes authenticated inference through the binding and restricts the result to the allowed origin', async () => {
    const run = vi.fn(async () => ({ response: 'النص' }));
    const response = await worker.fetch(request('/api/workers-ai/generate', {
      systemPrompt: 'قواعد', userPrompt: 'موضوع', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    }), env(run), access);
    expect(response.status).toBe(200);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(allowedOrigin);
    expect(await response.json()).toMatchObject({ text: 'النص', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('generates with the server default without KV and accepts max-sized Arabic prompts', async () => {
    const run = vi.fn(async () => ({ response: 'تم التوليد' }));
    const envWithoutKv = env(run);
    envWithoutKv.AI_SETTINGS = undefined;
    const response = await worker.fetch(request('/api/workers-ai/generate', {
      systemPrompt: 'ق'.repeat(18_000), userPrompt: 'م'.repeat(2_000),
    }), envWithoutKv, access);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ text: 'تم التوليد', model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('requires Access and rate limits test inference', async () => {
    const unauthorized = await worker.fetch(request('/api/workers-ai/test', {}), env(), undefined);
    expect(unauthorized.status).toBe(401);
    const limitedEnv = env();
    limitedEnv.AI_RATE_LIMITER = { limit: async () => ({ success: false }) };
    const limited = await worker.fetch(request('/api/workers-ai/test', {}), limitedEnv, access);
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: 'rate_limited' });
  });

  it('reports default-model inference as available without KV but disables saved-model settings', async () => {
    const envWithoutKv = env();
    envWithoutKv.AI_SETTINGS = undefined;
    const status = await worker.fetch(request('/api/admin/status'), envWithoutKv, access);
    expect(await status.json()).toMatchObject({ workersAiConfigured: true, workersAiSettingsAvailable: false });
    const test = await worker.fetch(request('/api/workers-ai/test', {}), envWithoutKv, access);
    expect(test.status).toBe(200);
    expect(await test.json()).toMatchObject({ ok: true, model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' });
  });

  it('reports Workers AI availability and preserves its model when saving the legacy model', async () => {
    settings.set('settings', JSON.stringify({ workersAiModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' }));
    const status = await worker.fetch(request('/api/admin/status'), env(), access);
    expect(await status.json()).toMatchObject({
      workersAiConfigured: true,
      workersAiSettingsAvailable: true,
      workersAiModels: ['@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
      workersAiCurrentModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    });
    const adminEnv = env();
    adminEnv.AI_MODEL = 'gpt-4.1-mini';
    adminEnv.AI_ALLOWED_MODELS = '["gpt-4.1-mini"]';
    const saveLegacy = await worker.fetch(request('/api/admin/settings', { model: 'gpt-4.1-mini' }), adminEnv, access);
    expect(saveLegacy.status).toBe(200);
    expect(JSON.parse(settings.get('settings') || '{}').workersAiModel).toBe('@cf/meta/llama-3.3-70b-instruct-fp8-fast');
    const saveWorkers = await worker.fetch(request('/api/admin/workers-ai/settings', { model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast' }), adminEnv, access);
    expect(saveWorkers.status).toBe(200);
  });
});

describe('news automation security gates', () => {
  const access = { access: { aud: 'test-audience', getIdentity: async () => ({ email: 'owner@example.com' }) } };
  const request = (path: string, method: 'GET' | 'POST' = 'GET') => new Request(`https://worker.example${path}`, {
    method, headers: { Origin: allowedOrigin, ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
    ...(method === 'POST' ? { body: '{}' } : {}),
  });

  it('requires the existing owner Access identity for every automation route', async () => {
    const response = await worker.fetch(request('/api/admin/news-automation/status'), baseEnv);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'unauthorized' });
  });

  it('fails closed with CORS when the D1 binding has not been configured', async () => {
    const response = await worker.fetch(request('/api/admin/news-automation/status'), baseEnv, access);
    expect(response.status).toBe(503);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(allowedOrigin);
    expect(await response.json()).toEqual({ error: 'automation_database_not_configured' });
  });

  it('serves bounded automation lists only through the authenticated route', async () => {
    const bind = vi.fn(function (this: { bound?: unknown }, value: unknown) { this.bound = value; return this; });
    const all = vi.fn(async function (this: { bound?: unknown }) {
      return { results: [{ id: 'news-1', title: 'Trusted release', requestedLimit: this.bound }] };
    });
    const statement = { bound: undefined as unknown, bind, all, first: async () => null, run: async () => ({ success: true }) };
    const db = { prepare: vi.fn(() => statement) } as unknown as WorkerEnv['AUTOMATION_DB'];
    const env: WorkerEnv = { ...baseEnv, AUTOMATION_DB: db };
    const unauthorized = await worker.fetch(request('/api/admin/news-automation/news'), env);
    expect(unauthorized.status).toBe(401);

    const response = await worker.fetch(request('/api/admin/news-automation/news?limit=500'), env, access);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ news: [{ id: 'news-1', requestedLimit: 100 }], limit: 100 });
    expect(bind).toHaveBeenCalledWith(100);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(allowedOrigin);
  });

  it('accepts only HTTPS feeds on the exact configured host allowlist', () => {
    const env: WorkerEnv = { ...baseEnv, AUTOMATION_SOURCE_HOSTS: 'feeds.example.com,news.example.org' };
    const valid = { name: 'Trusted tech feed', url: 'https://feeds.example.com/rss.xml', category: 'technology', format: 'rss' };
    expect(validateNewsSource(valid, env)).toMatchObject({ name: valid.name, url: valid.url, category: valid.category, format: 'rss' });
    expect(validateNewsSource({ ...valid, url: 'http://feeds.example.com/rss.xml' }, env)).toBeNull();
    expect(validateNewsSource({ ...valid, url: 'https://sub.feeds.example.com/rss.xml' }, env)).toBeNull();
    expect(validateNewsSource({ ...valid, url: 'https://127.0.0.1/rss.xml' }, env)).toBeNull();
    expect(validateNewsSource({ ...valid, url: 'https://feeds.example.com/rss.xml', category: 'unknown' }, env)).toBeNull();
  });
});
