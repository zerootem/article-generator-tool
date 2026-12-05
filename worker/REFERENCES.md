# Official platform references used for this scaffold

- Cloudflare documents Worker Secrets as encrypted text bindings accessed by Worker code through `env`; secrets should not be stored as plaintext `vars` or committed to Git. Secrets: https://developers.cloudflare.com/workers/configuration/secrets/
- Cloudflare Access documents the `Cf-Access-Jwt-Assertion` header, signing-key endpoint, issuer and audience checks, and a Workers example using `jose` with a remote JWKS. Validate JWTs: https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
- Cloudflare documents that Worker Rate Limiting bindings are approximate and local to each Cloudflare location, and may allow requests above the configured limit while counters update. Rate Limiting: https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
- Cloudflare KV supports `get(key, type?)`, where `type` may be `json`; KV reads may return stale values after writes in another location. Read key-value pairs: https://developers.cloudflare.com/kv/api/read-key-value-pairs/
- GitHub REST API allows a Pages administrator to choose `build_type: workflow` when publishing through a custom GitHub Actions workflow. Pages API: https://docs.github.com/en/rest/pages/pages

The account-specific setup and cross-origin Access behavior still need to be tested in the owner's Cloudflare account and mobile browser. The references do not imply that this Worker has been deployed or that its security configuration is active.

- Cloudflare Workers AI Wrangler bindings guide documents the native `[ai] binding = "AI"` configuration and `env.AI.run(model, { messages })` call: https://developers.cloudflare.com/workers-ai/get-started/workers-wrangler/
- Cloudflare's current Gemma 4 26B A4B IT model page documents model ID `@cf/google/gemma-4-26b-a4b-it` and its synchronous messages input: https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/
- Cloudflare's current Llama 3.3 70B Fast model page documents model ID `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, a 24,000-token context window, and its synchronous messages input: https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/
- Cloudflare states that Workers AI supports OpenAI-compatible chat completions for most text generation models, while Responses API support is restricted to GPT-OSS models: https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/
- Cloudflare's JSON Mode feature documentation lists the supported models, documents `response_format`, and warns that schema compliance is not guaranteed for every request: https://developers.cloudflare.com/workers-ai/features/json-mode/
- Cloudflare documents that a `scheduled()` handler is invoked by Cron Triggers, and a single scheduled task can run up to 15 minutes: https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/
- Cloudflare Cron Triggers execute on UTC time and can be tested locally through Wrangler: https://developers.cloudflare.com/workers/configuration/cron-triggers/
- Cloudflare Workflows documents durable multi-step state, retry handling, and human approval/event waits: https://developers.cloudflare.com/workflows/
- Cloudflare D1 batches execute in order within one SQLite transaction and roll back on failure: https://developers.cloudflare.com/d1/worker-api/d1-database/
- Cloudflare recommends unique indexes to enforce database-level uniqueness: https://developers.cloudflare.com/d1/best-practices/use-indexes/
- Cloudflare's current D1 limits cover database storage, query, row, and batch constraints relevant to archival and ingestion design: https://developers.cloudflare.com/d1/platform/limits/
- Cloudflare D1 migrations documentation describes numbered SQL migration files and applying them with Wrangler: https://developers.cloudflare.com/d1/reference/migrations/
- Cloudflare's Workflow trigger documentation describes `WorkflowEntrypoint`, durable steps, creating instances from a Workflow binding, and scheduled Workflow instances: https://developers.cloudflare.com/workflows/build/trigger-workflows/
- Cloudflare documents that a Worker `scheduled()` handler handles Cron Triggers and that schedules execute on UTC time; local invocations can be tested with Wrangler/Local Explorer: https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/ and https://developers.cloudflare.com/workers/configuration/cron-triggers/
- Cloudflare's 2026-06-02 announcement documents schedules directly on Workflow bindings and their durable retry behavior: https://developers.cloudflare.com/changelog/post/2026-06-02-cron-workflows/
- Cloudflare D1 enforces foreign-key constraints by default, equivalent to `PRAGMA foreign_keys = on` for every transaction; user queries and migrations cannot change that setting: https://developers.cloudflare.com/d1/sql-api/foreign-keys/
