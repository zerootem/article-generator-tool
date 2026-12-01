import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { createManusTask, getManusTaskStatus, validateGeneratePayload, validateManusPayload, type WorkerEnv } from './index';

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
  const taskRequest = () => new Request('https://worker.example/api/manus/create', {
    method: 'POST',
    headers: { Origin: allowedOrigin, 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ systemPrompt: 'Write a valid article JSON.', userPrompt: 'Topic: privacy' }),
  });

  it('validates bounded non-empty prompts', () => {
    expect(validateManusPayload({ systemPrompt: 'rules', userPrompt: 'topic' })).toEqual({
      systemPrompt: 'rules', userPrompt: 'topic',
    });
    expect(validateManusPayload({ systemPrompt: ' ', userPrompt: 'topic' })).toBeNull();
    expect(validateManusPayload({ systemPrompt: 'x'.repeat(21_310), userPrompt: 'topic' })).not.toBeNull();
    expect(validateManusPayload({ systemPrompt: 'x'.repeat(26_001), userPrompt: 'topic' })).toBeNull();
    expect(validateManusPayload({ systemPrompt: 'rules', userPrompt: 'y'.repeat(16_001) })).toBeNull();
    expect(validateManusPayload({ systemPrompt: 'x'.repeat(20_000), userPrompt: 'y'.repeat(6_001) })).toBeNull();
  });

  it('creates a private Lite task and stores its upstream ID only in owner-bound KV', async () => {
    const values = new Map<string, string>();
    const put = vi.fn(async (key: string, value: string, options?: { expirationTtl?: number }) => {
      values.set(key, value);
      expect(options?.expirationTtl).toBe(86_400);
    });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ task_id: 'upstream-task-123' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const env: WorkerEnv = {
      ...baseEnv,
      MANUS_API_KEY: 'test-manus-secret',
      AI_SETTINGS: { get: async () => null, put },
      AI_RATE_LIMITER: { limit: async () => ({ success: true }) },
    };

    const response = await createManusTask(taskRequest(), env, owner);
    const body = await response.json() as { jobId?: string };
    expect(response.status).toBe(200);
    expect(body.jobId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(values.size).toBe(1);
    expect(JSON.parse([...values.values()][0])).toEqual({ taskId: 'upstream-task-123', email: owner });
    expect(JSON.stringify(body)).not.toContain('upstream-task-123');
    expect(put).toHaveBeenCalledWith(expect.stringMatching(/^manus-task:/), expect.any(String), { expirationTtl: 86_400 });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('https://api.manus.ai/v2/task.create');
    expect(new Headers(init?.headers).get('x-manus-api-key')).toBe('test-manus-secret');
    const upstreamBody = JSON.parse(String(init?.body));
    expect(upstreamBody).toMatchObject({ agent_profile: 'lite', share_visibility: 'private', interactive_mode: false });
    expect(upstreamBody.message.content).toContain('Write a valid article JSON.');
    expect(upstreamBody.message.content).toContain('Topic: privacy');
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
    expect(await response.json()).toEqual({ status: 'completed', text: '{"title":"A useful article"}' });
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
});
