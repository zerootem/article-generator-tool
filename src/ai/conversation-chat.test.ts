import { describe, expect, it } from 'vitest';
import { normalizeGeneralChatStore } from './conversation-chat';

describe('general chat session storage', () => {
  it('normalizes sessions, message roles, identifiers, and bounded content', () => {
    const result = normalizeGeneralChatStore({
      activeThreadId: 'session-1',
      threads: [{
        id: 'session-1',
        title: '  سؤال عام  ',
        createdAt: 10,
        updatedAt: 20,
        messages: [
          { id: 'user-1', role: 'user', text: 'سؤال', createdAt: 11 },
          { id: 'bad-role', role: 'system', text: 'تجاهل', createdAt: 12 },
          { id: 'answer-1', role: 'assistant', text: 'رد', createdAt: 13 },
        ],
      }],
      settings: { analysisDepth: 'deep', webSearch: true, articleLink: true, customInstructions: 'مختصر' },
    });
    expect(result.activeThreadId).toBe('session-1');
    expect(result.threads[0].title).toBe('  سؤال عام  ');
    expect(result.threads[0].messages.map(({ role }) => role)).toEqual(['user', 'assistant']);
    expect(result.settings).toEqual({ analysisDepth: 'deep', webSearch: true, articleLink: true, customInstructions: 'مختصر' });
  });

  it('keeps only HTTPS sources and caps custom instructions and message text', () => {
    const huge = 'x'.repeat(13_000);
    const result = normalizeGeneralChatStore({
      activeThreadId: 'safe',
      threads: [{
        id: 'safe', title: 'safe', createdAt: 1, updatedAt: 2,
        messages: [{
          id: 'answer', role: 'assistant', text: huge, createdAt: 2,
          sources: [
            { title: 'HTTPS source', url: 'https://example.com/page' },
            { title: 'Unsafe source', url: 'javascript:alert(1)' },
          ],
        }],
      }],
      settings: { analysisDepth: 'invalid', webSearch: false, articleLink: false, customInstructions: 'y'.repeat(4_000) },
    });
    expect(result.threads[0].messages[0].text).toHaveLength(12_000);
    expect(result.threads[0].messages[0].sources).toEqual([{ title: 'HTTPS source', url: 'https://example.com/page' }]);
    expect(result.settings.analysisDepth).toBe('balanced');
    expect(result.settings.customInstructions).toHaveLength(3_000);
  });

  it('retains only the most recent messages for a conversation', () => {
    const messages = Array.from({ length: 100 }, (_, index) => ({
      id: `message-${index}`, role: index % 2 ? 'assistant' : 'user', text: `Message ${index}`, createdAt: index,
    }));
    const result = normalizeGeneralChatStore({
      activeThreadId: 'bounded',
      threads: [{ id: 'bounded', title: 'Bounded', createdAt: 1, updatedAt: 2, messages }],
    });
    expect(result.threads[0].messages).toHaveLength(80);
    expect(result.threads[0].messages[0].id).toBe('message-20');
    expect(result.threads[0].messages.at(-1)?.id).toBe('message-99');
  });

  it('bounds retained conversations and falls back safely on malformed input', () => {
    const threads = Array.from({ length: 30 }, (_, index) => ({
      id: `thread-${index}`, title: `Thread ${index}`, createdAt: index, updatedAt: index, messages: [],
    }));
    const result = normalizeGeneralChatStore({ threads, activeThreadId: 'missing' });
    expect(result.threads).toHaveLength(24);
    expect(result.threads[0].id).toBe('thread-6');
    expect(result.activeThreadId).toBe('thread-6');
    expect(normalizeGeneralChatStore(null)).toEqual({
      version: 1, activeThreadId: '', threads: [],
      settings: { analysisDepth: 'balanced', webSearch: false, articleLink: true, customInstructions: '' },
    });
  });
});
