import { describe, expect, it, vi } from 'vitest';
import { generateWorkersAI, testWorkersAI, validateWorkersAIPayload, workersAIModels, type WorkersAIEnv } from './workers-ai';

const model = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

describe('Workers AI guardrails and inference', () => {
  it('uses only the server-curated model allowlist', () => {
    expect(workersAIModels({})).toContain(model);
    expect(workersAIModels({ WORKERS_AI_ALLOWED_MODELS: JSON.stringify([model, '@cf/unknown/model']) })).toEqual([model]);
    expect(workersAIModels({ WORKERS_AI_ALLOWED_MODELS: 'not-json' })).toEqual([]);
  });

  it('validates bounded prompts and clamps generation parameters', () => {
    expect(validateWorkersAIPayload({ systemPrompt: 'rules', userPrompt: 'topic' })).toMatchObject({
      systemPrompt: 'rules', userPrompt: 'topic', jsonMode: false, maxTokens: 4_000, temperature: 0.5,
    });
    expect(validateWorkersAIPayload({ systemPrompt: '', userPrompt: 'topic' })).toBeNull();
    expect(validateWorkersAIPayload({ systemPrompt: 's'.repeat(20_000), userPrompt: 'topic' })).toBeNull();
    expect(validateWorkersAIPayload({ systemPrompt: 's'.repeat(18_000), userPrompt: 'u'.repeat(500), maxTokens: 10_000 })).toMatchObject({ maxTokens: 5_000 });
    expect(validateWorkersAIPayload({ systemPrompt: 's'.repeat(10_000), userPrompt: 'u'.repeat(10_001) })).toBeNull();
    expect(validateWorkersAIPayload({ systemPrompt: 's', userPrompt: 'u', model: '@cf/arbitrary/model' })).not.toBeNull();
    expect(validateWorkersAIPayload({ systemPrompt: 's', userPrompt: 'u', maxTokens: 50_000, temperature: 3 })).toMatchObject({ maxTokens: 5_000, temperature: 2 });
  });

  it('calls the AI binding only with the approved model and extracts native response text', async () => {
    const run = vi.fn(async () => ({ response: 'محتوى مولد' }));
    const response = await generateWorkersAI({ AI: { run } }, {
      systemPrompt: 'اكتب بالعربية', userPrompt: 'موضوع', model, jsonMode: true, maxTokens: 800, temperature: 0.2,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: 'محتوى مولد', model });
    expect(run).toHaveBeenCalledWith(model, expect.objectContaining({
      messages: [
        { role: 'system', content: 'اكتب بالعربية' },
        { role: 'user', content: 'موضوع' },
      ],
      max_tokens: 800,
      temperature: 0.2,
      response_format: { type: 'json_object' },
    }));
  });

  it('serializes structured JSON object responses for the existing article parser', async () => {
    const response = await generateWorkersAI({ AI: { run: async () => ({ response: { title: 'عنوان', content: '<p>محتوى</p>' } }) } }, {
      systemPrompt: 'أعد JSON', userPrompt: 'أنشئ المقال', model, jsonMode: true, maxTokens: 800, temperature: 0.2,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: '{"title":"عنوان","content":"<p>محتوى</p>"}', model });
  });

  it('rejects a model outside the server allowlist without invoking AI', async () => {
    const run = vi.fn();
    const response = await generateWorkersAI({ AI: { run } }, {
      systemPrompt: 'rules', userPrompt: 'topic', model: '@cf/unsafe/model', jsonMode: false, maxTokens: 200, temperature: 0.5,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'workers_ai_model_not_allowed' });
    expect(run).not.toHaveBeenCalled();
  });

  it('returns generic safe errors and has a real test-inference operation', async () => {
    const failed: WorkersAIEnv = { AI: { run: async () => { throw new Error('private upstream details'); } } };
    const failure = await generateWorkersAI(failed, {
      systemPrompt: 'rules', userPrompt: 'topic', jsonMode: false, maxTokens: 100, temperature: 0.5,
    });
    expect(failure.status).toBe(502);
    expect(await failure.json()).toEqual({ error: 'workers_ai_upstream_error' });

    const testResult = await testWorkersAI({ AI: { run: async () => ({ response: 'OK' }) } }, model);
    expect(testResult.status).toBe(200);
    expect(await testResult.json()).toEqual({ ok: true, model });
  });
});
