import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../public/assets/js/legacy/20-editor-and-integrations.js', import.meta.url), 'utf8');

function createProviderTest({ provider = 'deepseek', inputKey = '', remoteKey = false, responseOk = true, models = [{ id: 'test-model', name: 'Test model' }] } = {}) {
  const start = source.indexOf('  async function testProvider(){');
  const end = source.indexOf('\n  /* ============ اختيار المزود النشط ============ */', start);
  if (start < 0 || end < 0) throw new Error('Could not locate testProvider');
  const calls = [];
  const statuses = [];
  const button = { disabled: false };
  const input = { value: inputKey };
  const context = {
    currentProvider: provider,
    state: { keys: {} },
    document: { getElementById: id => id === 'aiagentKeyInput' ? input : id === 'aiagentTestBtn' ? button : null },
    setStatus: (message, state) => statuses.push({ message, state }),
    hasWorkerProviderKey: vi.fn(async () => remoteKey),
    decryptText: vi.fn(async value => value),
    window: { modweebWorkerAI: {
      configured: true,
      providerModels: vi.fn(async () => models),
    } },
    fetch: vi.fn(async (url, options) => {
      calls.push({ url, options });
      return { ok: responseOk, status: responseOk ? 200 : 403 };
    }),
    AbortController,
    setTimeout,
    clearTimeout,
  };
  runInNewContext(source.slice(start, end) + '\nglobalThis.runProviderTest = testProvider;', context);
  return { run: context.runProviderTest, calls, statuses, button, input, context };
}

describe('AI provider connection test', () => {
  it('checks a user-entered DeepSeek key with a GET models request and never sends content', async () => {
    const test = createProviderTest({ inputKey: 'synthetic-test-key' });
    await test.run();
    expect(test.calls).toHaveLength(1);
    expect(test.calls[0].url).toBe('https://api.deepseek.com/models');
    expect(test.calls[0].options.method).toBe('GET');
    expect(test.calls[0].options.headers.Authorization).toBe('Bearer synthetic-test-key');
    expect(test.calls[0].options).not.toHaveProperty('body');
    expect(test.statuses.at(-1).message).toContain('لم يتم توليد محتوى');
    expect(test.button.disabled).toBe(false);
  });

  it('checks Anthropic through its models endpoint with the browser-access header and no generation body', async () => {
    const test = createProviderTest({ provider: 'claude', inputKey: 'synthetic-anthropic-key' });
    await test.run();
    expect(test.calls).toHaveLength(1);
    expect(test.calls[0].url).toBe('https://api.anthropic.com/v1/models?limit=1');
    expect(test.calls[0].options.method).toBe('GET');
    expect(test.calls[0].options.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(test.calls[0].options).not.toHaveProperty('body');
    expect(test.button.disabled).toBe(false);
  });

  it('tests a Cloudflare-vault key using the models endpoint without making a provider generation call', async () => {
    const test = createProviderTest({ remoteKey: true });
    await test.run();
    expect(test.calls).toHaveLength(0);
    expect(test.context.window.modweebWorkerAI.providerModels).toHaveBeenCalledWith('deepseek');
    expect(test.statuses.at(-1).message).toContain('لم يتم توليد محتوى');
    expect(test.button.disabled).toBe(false);
  });

  it('reports a rejected key and restores the button state', async () => {
    const test = createProviderTest({ inputKey: 'synthetic-invalid-key', responseOk: false });
    await test.run();
    expect(test.statuses.at(-1)).toMatchObject({ state: 'err' });
    expect(test.statuses.at(-1).message).toContain('HTTP 403');
    expect(test.button.disabled).toBe(false);
  });

  it('does not send requests if no local or remote key is available', async () => {
    const test = createProviderTest();
    await test.run();
    expect(test.calls).toHaveLength(0);
    expect(test.statuses.at(-1).message).toContain('لا يوجد مفتاح محفوظ');
    expect(test.button.disabled).toBe(false);
  });
});
