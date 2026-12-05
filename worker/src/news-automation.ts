export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[]; success?: boolean }>;
  run(): Promise<{ success?: boolean; meta?: Record<string, unknown> }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export interface NewsWorkflowBinding {
  create(options: { id: string; params: Record<string, unknown> }): Promise<{ id: string } & Record<string, unknown>>;
}

export interface NewsAutomationEnv {
  AUTOMATION_DB?: D1Database;
  NEWS_AUTOMATION_WORKFLOW?: NewsWorkflowBinding;
  AUTOMATION_PIPELINE_ENABLED?: string;
  BLOGGER_PUBLISHING_ENABLED?: string;
  AUTOMATION_SOURCE_HOSTS?: string;
  WORKERS_AI_ALLOWED_MODELS?: string;
}

export interface AutomationSettings {
  enabled: boolean;
  dailyTime: string;
  timezone: string;
  topics: string[];
  dailyArticleLimit: number;
  model: string;
  publishMode: 'manual';
  minimumQuality: number;
  dailyGenerationLimit: number;
}

const DEFAULT_SETTINGS: AutomationSettings = {
  enabled: false,
  dailyTime: '06:00',
  timezone: 'UTC',
  topics: ['ai', 'technology'],
  dailyArticleLimit: 1,
  model: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  publishMode: 'manual',
  minimumQuality: 85,
  dailyGenerationLimit: 1,
};
const CATEGORIES = new Set(['ai', 'technology', 'mobile', 'software', 'security', 'cloud', 'web']);
const SAFE_ERROR_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
// Keep the gate closed until ingestion, deduplication, review, and publication checks are implemented.
const AUTOMATION_PIPELINE_IMPLEMENTED = false;

function response(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...SAFE_ERROR_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function readBoundedJson(request: Request, maxBytes = 16_000): Promise<unknown | null> {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > maxBytes) return null;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) return null;
    return JSON.parse(text);
  } catch { return null; }
}

function dbOrError(env: NewsAutomationEnv): D1Database | Response {
  return env.AUTOMATION_DB || response({ error: 'automation_database_not_configured' }, 503);
}

function parseSettings(row: Record<string, unknown> | null): AutomationSettings {
  if (!row) return { ...DEFAULT_SETTINGS, topics: [...DEFAULT_SETTINGS.topics] };
  let topics: unknown = DEFAULT_SETTINGS.topics;
  try { topics = JSON.parse(String(row.topics_json || '[]')); } catch { /* use safe defaults */ }
  return {
    enabled: row.enabled === 1,
    dailyTime: typeof row.daily_time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(row.daily_time) ? row.daily_time : DEFAULT_SETTINGS.dailyTime,
    timezone: typeof row.timezone === 'string' ? row.timezone : DEFAULT_SETTINGS.timezone,
    topics: Array.isArray(topics) ? topics.filter((item): item is string => typeof item === 'string' && CATEGORIES.has(item)).slice(0, 7) : [...DEFAULT_SETTINGS.topics],
    dailyArticleLimit: boundedInteger(row.daily_article_limit, 1, 3, DEFAULT_SETTINGS.dailyArticleLimit),
    model: typeof row.model === 'string' && row.model ? row.model : DEFAULT_SETTINGS.model,
    publishMode: 'manual',
    minimumQuality: boundedInteger(row.minimum_quality, 60, 100, DEFAULT_SETTINGS.minimumQuality),
    dailyGenerationLimit: boundedInteger(row.daily_generation_limit, 0, 3, DEFAULT_SETTINGS.dailyGenerationLimit),
  };
}

function boundedInteger(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}

function validTimezone(value: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: value }).format(0); return true; } catch { return false; }
}

function configuredModels(env: NewsAutomationEnv): string[] {
  try {
    const models = JSON.parse(env.WORKERS_AI_ALLOWED_MODELS || '[]');
    return Array.isArray(models) ? models.filter((item): item is string => typeof item === 'string' && /^[a-zA-Z0-9._:/-]{1,100}$/.test(item)) : [];
  } catch { return []; }
}

async function readSettings(db: D1Database): Promise<AutomationSettings> {
  const row = await db.prepare('SELECT enabled, daily_time, timezone, topics_json, daily_article_limit, model, minimum_quality, daily_generation_limit FROM automation_settings WHERE id = 1').first();
  return parseSettings(row);
}

export async function automationStatus(env: NewsAutomationEnv): Promise<Response> {
  const db = dbOrError(env);
  if (db instanceof Response) return db;
  try {
    const [settings, sourceCount, recentRuns, recentLogs, articleCount] = await Promise.all([
      readSettings(db),
      db.prepare('SELECT COUNT(*) AS count FROM automation_sources').first<{ count: number }>(),
      db.prepare('SELECT id, trigger_type, status, current_stage, started_at, completed_at, error_code FROM automation_runs ORDER BY started_at DESC LIMIT 12').all(),
      db.prepare('SELECT l.id, l.run_id, l.stage, l.level, l.code, l.message, l.created_at FROM automation_logs l ORDER BY l.created_at DESC LIMIT 20').all(),
      db.prepare('SELECT COUNT(*) AS count FROM automation_articles').first<{ count: number }>(),
    ]);
    const models = configuredModels(env);
    const pipelineReady = AUTOMATION_PIPELINE_IMPLEMENTED && env.AUTOMATION_PIPELINE_ENABLED === 'true' && !!env.NEWS_AUTOMATION_WORKFLOW && models.length > 0;
    return response({
      settings,
      sourceCount: Number(sourceCount?.count || 0),
      recentRuns: recentRuns.results || [],
      recentLogs: recentLogs.results || [],
      articleCount: Number(articleCount?.count || 0),
      readiness: {
        database: true,
        workerAiModel: models.includes(settings.model),
        workflowBound: !!env.NEWS_AUTOMATION_WORKFLOW,
        pipelineEnabled: env.AUTOMATION_PIPELINE_ENABLED === 'true',
        bloggerPublishingEnabled: env.BLOGGER_PUBLISHING_ENABLED === 'true',
        pipelineReady,
        automaticPublishingReady: false,
        executionEnabled: settings.enabled && pipelineReady,
      },
      notice: 'منظومة الأخبار لا تنفذ أي بحث أو توليد أو نشر ما لم يُفعّل مسار الأتمتة صراحةً بعد اكتمال التحقق. وضع النشر التلقائي غير متاح؛ الوضع الحالي يدوي فقط.',
    });
  } catch {
    return response({ error: 'automation_database_unavailable' }, 503);
  }
}

export async function updateAutomationSettings(request: Request, env: NewsAutomationEnv): Promise<Response> {
  const db = dbOrError(env);
  if (db instanceof Response) return db;
  const value = await readBoundedJson(request);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return response({ error: 'invalid_request' }, 400);
  const input = value as Record<string, unknown>;
  if (input.enabled === true) return response({ error: 'automation_not_ready' }, 409);
  const currentModels = configuredModels(env);
  let current: AutomationSettings;
  try { current = await readSettings(db); }
  catch { return response({ error: 'automation_database_unavailable' }, 503); }
  const dailyTime = input.dailyTime === undefined ? current.dailyTime : input.dailyTime;
  const timezone = input.timezone === undefined ? current.timezone : input.timezone;
  const topics = input.topics === undefined ? current.topics : input.topics;
  const dailyArticleLimit = input.dailyArticleLimit === undefined ? current.dailyArticleLimit : input.dailyArticleLimit;
  const model = input.model === undefined ? current.model : input.model;
  const minimumQuality = input.minimumQuality === undefined ? current.minimumQuality : input.minimumQuality;
  const dailyGenerationLimit = input.dailyGenerationLimit === undefined ? current.dailyGenerationLimit : input.dailyGenerationLimit;
  const publishMode = input.publishMode === undefined ? 'manual' : input.publishMode;

  if (typeof dailyTime !== 'string' || !/^([01]\d|2[0-3]):(?:00|15|30|45)$/.test(dailyTime)) return response({ error: 'invalid_schedule_time' }, 400);
  if (typeof timezone !== 'string' || timezone.length > 80 || !validTimezone(timezone)) return response({ error: 'invalid_timezone' }, 400);
  if (!Array.isArray(topics) || topics.length < 1 || topics.length > 7 || topics.some((item) => typeof item !== 'string' || !CATEGORIES.has(item))) return response({ error: 'invalid_topics' }, 400);
  if (!Number.isInteger(dailyArticleLimit) || Number(dailyArticleLimit) < 1 || Number(dailyArticleLimit) > 3) return response({ error: 'invalid_daily_article_limit' }, 400);
  if (typeof model !== 'string' || !currentModels.includes(model)) return response({ error: 'model_not_allowed' }, 400);
  if (!Number.isInteger(minimumQuality) || Number(minimumQuality) < 60 || Number(minimumQuality) > 100) return response({ error: 'invalid_quality_threshold' }, 400);
  if (!Number.isInteger(dailyGenerationLimit) || Number(dailyGenerationLimit) < 0 || Number(dailyGenerationLimit) > 3) return response({ error: 'invalid_daily_generation_limit' }, 400);
  if (publishMode !== 'manual') return response({ error: 'publishing_not_configured' }, 409);

  try {
    await db.prepare(`INSERT INTO automation_settings (id, enabled, daily_time, timezone, topics_json, daily_article_limit, model, publish_mode, minimum_quality, daily_generation_limit, updated_at)
      VALUES (1, 0, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET enabled = 0, daily_time = excluded.daily_time, timezone = excluded.timezone, topics_json = excluded.topics_json, daily_article_limit = excluded.daily_article_limit, model = excluded.model, publish_mode = 'manual', minimum_quality = excluded.minimum_quality, daily_generation_limit = excluded.daily_generation_limit, updated_at = excluded.updated_at`)
      .bind(dailyTime, timezone, JSON.stringify([...new Set(topics as string[])]), dailyArticleLimit, model, minimumQuality, dailyGenerationLimit, new Date().toISOString()).run();
    return response({ saved: true, settings: await readSettings(db) });
  } catch {
    return response({ error: 'automation_database_unavailable' }, 503);
  }
}

function sourceHostAllowlist(env: NewsAutomationEnv): Set<string> {
  return new Set((env.AUTOMATION_SOURCE_HOSTS || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean));
}

export function validateNewsSource(input: unknown, env: NewsAutomationEnv): { name: string; url: string; category: string; format: 'rss' | 'atom' } | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (typeof value.name !== 'string' || typeof value.url !== 'string' || typeof value.category !== 'string') return null;
  const name = value.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
  if (!name || !CATEGORIES.has(value.category)) return null;
  let url: URL;
  try { url = new URL(value.url); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.href.length > 2048) return null;
  const hostname = url.hostname.toLowerCase();
  if (!hostname.includes('.') || hostname === 'localhost' || /^\d+(?:\.\d+){3}$/.test(hostname) || hostname.includes(':')) return null;
  if (!sourceHostAllowlist(env).has(hostname)) return null;
  const format = value.format === undefined ? 'rss' : value.format;
  if (format !== 'rss' && format !== 'atom') return null;
  return { name, url: url.href, category: value.category, format };
}

export async function automationSources(request: Request, env: NewsAutomationEnv): Promise<Response> {
  const db = dbOrError(env);
  if (db instanceof Response) return db;
  if (request.method === 'GET') {
    try {
      const result = await db.prepare('SELECT id, name, url, category, format, enabled, created_at, last_checked_at, last_error_code FROM automation_sources ORDER BY created_at DESC LIMIT 100').all();
      return response({ sources: result.results || [], allowedHostsConfigured: sourceHostAllowlist(env).size > 0 });
    } catch { return response({ error: 'automation_database_unavailable' }, 503); }
  }
  const value = await readBoundedJson(request, 8_000);
  const source = validateNewsSource(value, env);
  if (!source) return response({ error: 'invalid_news_source' }, 400);
  try {
    const id = crypto.randomUUID();
    await db.prepare('INSERT OR IGNORE INTO automation_sources (id, name, url, category, format, enabled, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)')
      .bind(id, source.name, source.url, source.category, source.format, new Date().toISOString()).run();
    const saved = await db.prepare('SELECT id, name, url, category, format, enabled, created_at FROM automation_sources WHERE url = ?').bind(source.url).first();
    return response({ saved: true, source: saved, enabled: false });
  } catch { return response({ error: 'automation_database_unavailable' }, 503); }
}

const LIST_RESOURCES = {
  news: {
    sql: 'SELECT id, source_id, source_name, title, summary, canonical_url, published_at, discovered_at, status, relevance_score, trust_score FROM news_items ORDER BY discovered_at DESC LIMIT ?',
  },
  topics: {
    sql: 'SELECT id, title, summary, category, source_news_ids_json, status, score, created_at, updated_at FROM automation_topics ORDER BY created_at DESC LIMIT ?',
  },
  articles: {
    sql: 'SELECT id, topic_id, run_id, title, meta_description, tags_json, quality_score, quality_report_json, status, blogger_post_id, blogger_url, publish_state, created_at, updated_at FROM automation_articles ORDER BY updated_at DESC LIMIT ?',
  },
  runs: {
    sql: 'SELECT id, trigger_type, status, current_stage, started_at, completed_at, error_code, summary_json FROM automation_runs ORDER BY started_at DESC LIMIT ?',
  },
  logs: {
    sql: 'SELECT id, run_id, stage, level, code, message, metadata_json, created_at FROM automation_logs ORDER BY created_at DESC LIMIT ?',
  },
} as const;

export async function automationList(request: Request, env: NewsAutomationEnv, resource: keyof typeof LIST_RESOURCES): Promise<Response> {
  const db = dbOrError(env);
  if (db instanceof Response) return db;
  const rawLimit = Number(new URL(request.url).searchParams.get('limit') || 50);
  const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(rawLimit, 100)) : 50;
  try {
    const result = await db.prepare(LIST_RESOURCES[resource].sql).bind(limit).all();
    return response({ [resource]: result.results || [], limit });
  } catch { return response({ error: 'automation_database_unavailable' }, 503); }
}

export async function stopAutomation(env: NewsAutomationEnv): Promise<Response> {
  const db = dbOrError(env);
  if (db instanceof Response) return db;
  try {
    await db.prepare(`INSERT INTO automation_settings (id, enabled, daily_time, timezone, topics_json, daily_article_limit, model, publish_mode, minimum_quality, daily_generation_limit, updated_at)
      VALUES (1, 0, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET enabled = 0, updated_at = excluded.updated_at`)
      .bind(DEFAULT_SETTINGS.dailyTime, DEFAULT_SETTINGS.timezone, JSON.stringify(DEFAULT_SETTINGS.topics), DEFAULT_SETTINGS.dailyArticleLimit, DEFAULT_SETTINGS.model, DEFAULT_SETTINGS.minimumQuality, DEFAULT_SETTINGS.dailyGenerationLimit, new Date().toISOString()).run();
    await db.prepare("INSERT INTO automation_logs (id, run_id, stage, level, code, message, created_at) VALUES (?, NULL, 'control', 'warning', 'automation_stopped', 'أوقف المالك دورة الأتمتة؛ لا يبدأ تشغيل جديد.', ?)")
      .bind(crypto.randomUUID(), new Date().toISOString()).run();
    return response({ stopped: true, enabled: false });
  } catch { return response({ error: 'automation_database_unavailable' }, 503); }
}

export async function startAutomationRun(env: NewsAutomationEnv, triggerType: 'manual' | 'cron' = 'manual'): Promise<Response> {
  const db = dbOrError(env);
  if (db instanceof Response) return db;
  let settings: AutomationSettings;
  try { settings = await readSettings(db); } catch { return response({ error: 'automation_database_unavailable' }, 503); }
  if (!AUTOMATION_PIPELINE_IMPLEMENTED || !settings.enabled || env.AUTOMATION_PIPELINE_ENABLED !== 'true' || !env.NEWS_AUTOMATION_WORKFLOW) {
    return response({ error: 'automation_disabled', enabled: false }, 409);
  }
  if (env.BLOGGER_PUBLISHING_ENABLED === 'true') return response({ error: 'blogger_automation_not_configured' }, 409);
  const id = crypto.randomUUID();
  try {
    const instance = await env.NEWS_AUTOMATION_WORKFLOW.create({ id, params: { runId: id, triggerType } });
    return response({ accepted: true, runId: id, workflowId: instance.id }, 202);
  } catch { return response({ error: 'automation_workflow_unavailable' }, 503); }
}
