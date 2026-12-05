import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkerAIClient } from './worker-client';

afterEach(() => vi.unstubAllGlobals());

describe('Manus Worker client', () => {
  it('calls authenticated news-automation routes and bounds list pagination', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const client = createWorkerAIClient('https://worker.example');
    await client.newsAutomationStatus();
    await client.newsAutomationList('articles', 1_000);
    await client.saveNewsAutomationSettings({ enabled: false, publishMode: 'manual' });
    await client.stopNewsAutomation();
    await client.runNewsAutomation();

    expect(String(fetchMock.mock.calls[0][0])).toBe('https://worker.example/api/admin/news-automation/status');
    expect(String(fetchMock.mock.calls[1][0])).toBe('https://worker.example/api/admin/news-automation/articles?limit=100');
    expect(String(fetchMock.mock.calls[2][0])).toBe('https://worker.example/api/admin/news-automation/settings');
    expect(String(fetchMock.mock.calls[3][0])).toBe('https://worker.example/api/admin/news-automation/stop');
    expect(String(fetchMock.mock.calls[4][0])).toBe('https://worker.example/api/admin/news-automation/run');
    for (const [, init] of fetchMock.mock.calls) expect(init?.credentials).toBe('include');
  });

  it('sends general-chat options and image parts, then returns the asynchronous result', async () => {
    const responses = [
      new Response(JSON.stringify({ jobId: '123e4567-e89b-42d3-a456-426614174000' }), { status: 200 }),
      new Response(JSON.stringify({ status: 'completed', text: 'وصف الصورة' }), { status: 200 }),
    ];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => responses.shift()!);
    vi.stubGlobal('fetch', fetchMock);
    const client = createWorkerAIClient('https://worker.example/', { pollIntervalMs: 0, taskTimeoutMs: 2_000 });

    const result = await client.generateManus({
      systemPrompt: 'إجب بالعربية.',
      userPrompt: 'صف الصورة المرفقة',
      jsonMode: false,
      webSearch: true,
      analysisDepth: 'deep',
      taskType: 'chat',
      images: [{ name: 'photo.webp', mimeType: 'image/webp', dataUrl: 'data:image/webp;base64,aGVsbG8=' }],
    });

    expect(result).toBe('وصف الصورة');
    const [url, init] = fetchMock.mock.calls[0];
    if (!init) throw new Error('Expected request options for the Manus create call');
    expect(String(url)).toBe('https://worker.example/api/manus/create');
    expect(new Headers(init.headers).get('Content-Type')).toContain('text/plain');
    expect(JSON.parse(String(init.body))).toMatchObject({
      systemPrompt: 'إجب بالعربية.',
      userPrompt: 'صف الصورة المرفقة',
      webSearch: true,
      analysisDepth: 'deep',
      taskType: 'chat',
      images: [{ name: 'photo.webp', mimeType: 'image/webp', dataUrl: 'data:image/webp;base64,aGVsbG8=' }],
    });
    expect(String(fetchMock.mock.calls[1][0])).toContain('/api/manus/status?job_id=');
  });

  it('reuses a pending requestId for the same payload after an ambiguous timeout', async () => {
    const entries = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => entries.get(key) || null,
      setItem: (key: string, value: string) => { entries.set(key, value); },
      removeItem: (key: string) => { entries.delete(key); },
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ jobId: '123e4567-e89b-42d3-a456-426614174000' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ jobId: '123e4567-e89b-42d3-a456-426614174000', duplicate: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'completed', text: 'تم' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const input = { systemPrompt: 'rules', userPrompt: 'same payload', taskType: 'chat' as const };
    const first = createWorkerAIClient('https://worker.example', { pollIntervalMs: 0, taskTimeoutMs: 0 });
    await expect(first.generateManus(input)).rejects.toThrow(/استغرقت مهمة Manus أكثر من 15 دقيقة/);
    const second = createWorkerAIClient('https://worker.example', { pollIntervalMs: 0, taskTimeoutMs: 2_000 });
    await expect(second.generateManus(input)).resolves.toBe('تم');
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(firstBody.requestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(secondBody.requestId).toBe(firstBody.requestId);
  });

  it('turns quota/billing rejection into a clear message without exposing credentials', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'manus_quota_or_billing' }), { status: 402 }));
    vi.stubGlobal('fetch', fetchMock);
    const client = createWorkerAIClient('https://worker.example');

    await expect(client.generateManus({ systemPrompt: 'rules', userPrompt: 'topic' }))
      .rejects.toThrow(/لا يمكن تأكيد احتساب هذه الطلبات ضمن أي حصة مجانية/);
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('MANUS_API_KEY');
  });

  it('shows a specific local-size-limit message when the Worker rejects an overlong Manus prompt', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'manus_prompt_too_long' }), { status: 413 }));
    vi.stubGlobal('fetch', fetchMock);
    const client = createWorkerAIClient('https://worker.example');

    await expect(client.generateManus({ systemPrompt: 'rules', userPrompt: 'topic' }))
      .rejects.toThrow(/لم تُرسل المهمة إلى Manus/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('marks Manus enabled only after the authenticated status reports verified credentials', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      authenticated: true,
      email: 'owner@example.com',
      manusConfigured: true,
      manusVerification: 'valid',
      providerConfigured: false,
      modelConfigured: true,
      settingsReady: true,
      allowedModels: ['gpt-4.1-mini'],
      currentModel: 'gpt-4.1-mini',
    }), { status: 200 })));
    const client = createWorkerAIClient('https://worker.example');
    const status = await client.adminStatus();

    expect(status.manusConfigured).toBe(true);
    expect(status.manusVerification).toBe('valid');
    expect(client.manusConfigured).toBe(true);
  });

  it('returns an attached HTTPS image from a Manus image task', async () => {
    const responses = [
      new Response(JSON.stringify({ jobId: '123e4567-e89b-42d3-a456-426614174000' }), { status: 200 }),
      new Response(JSON.stringify({ status: 'completed', text: '', images: [{
        filename: 'cover.webp', contentType: 'image/webp', url: 'https://cdn.manus.example/cover.webp?signature=x',
      }] }), { status: 200 }),
    ];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => responses.shift()!);
    vi.stubGlobal('fetch', fetchMock);
    const client = createWorkerAIClient('https://worker.example', { pollIntervalMs: 0, taskTimeoutMs: 2_000 });
    const result = await client.generateManusResult({
      systemPrompt: 'Create an image file.', userPrompt: 'An editorial cover image', taskType: 'image',
    });
    expect(result.text).toBe('');
    expect(result.images).toEqual([{
      filename: 'cover.webp', contentType: 'image/webp', url: 'https://cdn.manus.example/cover.webp?signature=x',
    }]);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({ taskType: 'image' });
  });
});
