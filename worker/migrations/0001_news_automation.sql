-- News automation schema. All automation/publication switches default to off.

CREATE TABLE IF NOT EXISTS automation_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  daily_time TEXT NOT NULL DEFAULT '06:00',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  topics_json TEXT NOT NULL DEFAULT '["ai","technology"]',
  daily_article_limit INTEGER NOT NULL DEFAULT 1 CHECK (daily_article_limit BETWEEN 1 AND 3),
  model TEXT NOT NULL DEFAULT '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  publish_mode TEXT NOT NULL DEFAULT 'manual' CHECK (publish_mode = 'manual'),
  minimum_quality INTEGER NOT NULL DEFAULT 85 CHECK (minimum_quality BETWEEN 60 AND 100),
  daily_generation_limit INTEGER NOT NULL DEFAULT 1 CHECK (daily_generation_limit BETWEEN 0 AND 3),
  updated_at TEXT NOT NULL
);

INSERT OR IGNORE INTO automation_settings (
  id, enabled, daily_time, timezone, topics_json, daily_article_limit, model,
  publish_mode, minimum_quality, daily_generation_limit, updated_at
) VALUES (
  1, 0, '06:00', 'UTC', '["ai","technology"]', 1,
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast', 'manual', 85, 1,
  strftime('%Y-%m-%dT%H:%M:%fZ','now')
);

CREATE TABLE IF NOT EXISTS automation_sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  url TEXT NOT NULL UNIQUE CHECK (length(url) <= 2048),
  category TEXT NOT NULL CHECK (category IN ('ai','technology','mobile','software','security','cloud','web')),
  format TEXT NOT NULL CHECK (format IN ('rss','atom')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  last_checked_at TEXT,
  last_error_code TEXT
);

CREATE TABLE IF NOT EXISTS news_items (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES automation_sources(id) ON DELETE RESTRICT,
  source_name TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  summary TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 4000),
  canonical_url TEXT NOT NULL UNIQUE CHECK (length(canonical_url) <= 2048),
  fingerprint TEXT NOT NULL UNIQUE CHECK (length(fingerprint) = 64),
  published_at TEXT,
  discovered_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','reviewed','rejected','selected','stale')),
  relevance_score INTEGER CHECK (relevance_score BETWEEN 0 AND 100),
  trust_score INTEGER CHECK (trust_score BETWEEN 0 AND 100),
  duplicate_of TEXT REFERENCES news_items(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_news_items_recent ON news_items(discovered_at DESC);
CREATE INDEX IF NOT EXISTS idx_news_items_status ON news_items(status, discovered_at DESC);

CREATE TABLE IF NOT EXISTS automation_topics (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  summary TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 4000),
  category TEXT NOT NULL CHECK (category IN ('ai','technology','mobile','software','security','cloud','web')),
  source_news_ids_json TEXT NOT NULL DEFAULT '[]',
  dedupe_key TEXT NOT NULL UNIQUE CHECK (length(dedupe_key) = 64),
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','rejected','in_progress','completed')),
  score INTEGER CHECK (score BETWEEN 0 AND 100),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_topics_status ON automation_topics(status, created_at DESC);

CREATE TABLE IF NOT EXISTS automation_runs (
  id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('manual','cron','retry')),
  schedule_key TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('queued','running','awaiting_approval','completed','failed','stopped','unknown')),
  current_stage TEXT NOT NULL DEFAULT 'queued',
  started_at TEXT NOT NULL,
  completed_at TEXT,
  error_code TEXT,
  summary_json TEXT NOT NULL DEFAULT '{}',
  workflow_id TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_automation_runs_recent ON automation_runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_runs_status ON automation_runs(status, started_at DESC);

CREATE TABLE IF NOT EXISTS automation_articles (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL REFERENCES automation_topics(id) ON DELETE RESTRICT,
  run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
  title TEXT NOT NULL DEFAULT '',
  meta_description TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  sections_json TEXT NOT NULL DEFAULT '[]',
  quality_score INTEGER CHECK (quality_score BETWEEN 0 AND 100),
  quality_report_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL CHECK (status IN ('drafting','reviewing','blocked','awaiting_approval','ready','blogger_draft','published','unknown','rejected')),
  html_sha256 TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  blogger_post_id TEXT UNIQUE,
  blogger_url TEXT,
  publish_state TEXT NOT NULL DEFAULT 'not_requested' CHECK (publish_state IN ('not_requested','pending','unknown','confirmed','failed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automation_articles_status ON automation_articles(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS automation_logs (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES automation_runs(id) ON DELETE SET NULL,
  stage TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('info','warning','error')),
  code TEXT NOT NULL,
  message TEXT NOT NULL CHECK (length(message) <= 1000),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_automation_logs_recent ON automation_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_logs_run ON automation_logs(run_id, created_at);

CREATE TABLE IF NOT EXISTS automation_daily_usage (
  usage_date TEXT PRIMARY KEY,
  discovery_runs INTEGER NOT NULL DEFAULT 0 CHECK (discovery_runs >= 0),
  model_calls INTEGER NOT NULL DEFAULT 0 CHECK (model_calls >= 0),
  articles_generated INTEGER NOT NULL DEFAULT 0 CHECK (articles_generated >= 0),
  publish_attempts INTEGER NOT NULL DEFAULT 0 CHECK (publish_attempts >= 0),
  updated_at TEXT NOT NULL
);
