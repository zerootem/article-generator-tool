# Article Generator Worker

The Worker is intended to run at `https://article-generator-api.modweeb3.workers.dev`. The repository's `origin/main` is connected to Cloudflare Workers Builds. Wrangler configuration contains non-secret settings; API credentials and encryption material must remain Cloudflare Worker Secrets.

## Routes and access control

`/api/health` is the only unauthenticated route. All other routes require an authenticated Cloudflare Access identity (`ctx.access`) or a verified Access JWT. The normalized identity must match the configured owner and the JWT audience must match the configured Access application. CORS uses an exact origin allowlist. The Worker exposes:

- Manus: `/api/manus/create`, `/api/manus/status`, and `/api/manus/usage`.
- Provider proxy: `/api/provider/generate`, `/api/provider/models`, and `/api/provider/usage`.
- Cloudflare Workers AI: `/api/workers-ai/generate` and `/api/workers-ai/test`.
- Provider-key vault: `/api/admin/provider-keys`, `/api/admin/provider-keys/migrate`, and `/api/admin/provider-keys/remove`.
- Admin status and model selection: `/api/admin/status` and `/api/admin/settings`.
- Workers AI model selection: `/api/admin/workers-ai/settings`.
- News automation scaffold: `/api/admin/news-automation/status`, `/settings`, `/sources`, `/news`, `/topics`, `/articles`, `/runs`, `/logs`, `/stop`, and `/run`.
- Legacy shared-key generation: `/api/generate`.

Never bypass Access, relax the exact origin allowlist, or return provider keys, the Manus API key, or the vault encryption key to the frontend.

The news-automation routes require the same owner Access identity and exact CORS allowlist. The production Worker is now bound to the D1 database `modweeb-news-automation` (`f880af63-02c5-446d-a448-9ef23930087f`), and migration `0001_news_automation.sql` was applied and confirmed. The database defaults to disabled automation and manual-only publication. A Workflow binding, approved source-host allowlist, and implemented ingestion/review pipeline are still absent. The API can persist disabled settings, register feeds only after the server allowlist is configured, and serve read-only lists; it refuses to enable or start automation. Blogger automation remains unavailable. D1 migration and Worker deployment were verified in the Cloudflare account; the application routes still require a Cloudflare Access login for end-to-end checks.

## Manus Lite, quotas, and duplicate protection

Manus text-generation requests use the asynchronous task API with `agent_profile: "lite"` and hide newly created tasks from the standard task list where supported. The Worker checks official account usage before creating a task and reports the returned availability/usage data; this does not prove API-created Lite tasks qualify for the app's daily free allowance. Do not promise free quota or infer eligibility from a successful status response. HTTP 402/429 responses are surfaced as possible billing/quota or rate-limit conditions, not as proof of their precise cause.

Creation requests require a client-generated UUID `requestId`. The Worker records the request fingerprint and task identifier in `AI_SETTINGS` KV, scoped to the authenticated owner. Reusing an ID with different request content is rejected; repeating a request with the same ID does not create another task. Ambiguous upstream outcomes are retained as unknown and reported as such rather than silently resubmitted. The client should preserve and reuse the same ID for the same pending request and must not create a fresh ID just to bypass an unknown outcome. Idempotency records expire after 24 hours; this limits, but cannot eliminate, duplicate/billing risk after expiration or failures outside the Worker. Usage/credit data is sourced from Manus's account API and may lag upstream activity.

The Worker stores the upstream task identifier and owner association in KV for status retrieval; the browser receives only the opaque application job identifier. Images/search/deep-analysis behavior depends on upstream support and output, and is not guaranteed. Image results are returned only when a supported image attachment with an HTTPS URL is present; those URLs may be temporary.

## Provider key vault and usage

Provider keys can be migrated from the application's unlocked local key store without asking users to re-enter them. The authenticated migration route accepts selected keys and stores them encrypted in `AI_SETTINGS` using AES-GCM. The Worker never returns the plaintext keys. A successful migration updates the UI's migration state, but does not delete the local copy; the user can remove that copy separately. Provider keys are retained in KV for up to one year, usage records for 90 days, and idempotency/result records for up to 24 hours.

Before migration is enabled, set `AI_PROVIDER_VAULT_KEY` as a Cloudflare Worker **Secret**. It must be a high-entropy base64-encoded 256-bit key. Generate it locally (for example, with `openssl rand -base64 32`) and enter it only in Cloudflare's secret interface or a properly authenticated Wrangler session. Never put it in `vars`, source control, task messages, screenshots, or this README. Losing or rotating this key makes already-encrypted provider keys unreadable; export/re-enter provider credentials before replacing it.

Provider requests are proxied through the Worker for supported providers (OpenAI, Gemini, Anthropic, OpenRouter, Groq, Mistral, and DeepSeek). Model discovery and connection checks also use the proxy when a provider key is in the vault. OpenAI Responses is supported for OpenAI only. Provider usage shows request/token counts returned by upstream APIs; it does not expose account quotas, remaining balances, or estimated monetary cost. Missing token metadata is shown as unknown rather than fabricated. These records are not a billing ledger and may differ from providers' dashboards.

Provider generation uses a per-owner request UUID and stores a request fingerprint/state. Reusing an ID for different input is rejected. In-progress, unknown, and unavailable results are surfaced explicitly to reduce accidental duplicate charges; an unknown result must not be retried with a new ID unless the user intentionally accepts duplicate-generation risk. This guard is bounded by KV availability and the 24-hour record lifetime, so it is not a guarantee against billing duplicates in every upstream/network failure mode.

The existing `AI_PROVIDER_API_KEY` secret remains available only for the legacy shared `/api/generate` route. It is not a substitute for per-provider key migration or the vault encryption secret. `MANUS_API_KEY` is required for Manus endpoints. Secrets are checked when their route is used, rather than as blanket deployment prerequisites.

## Cloudflare Workers AI

Workers AI runs through the native `AI` binding; the browser never receives a Workers AI credential. The binding is declared as `[ai] binding = "AI"` in `wrangler.toml`. The frontend calls the authenticated Worker routes for inference, a live inference test, and saving the default model. Requests are rate-limited, prompts and output lengths are bounded, and model IDs are restricted to the server allowlist. `WORKERS_AI_ALLOWED_MODELS` may narrow the curated allowlist in Wrangler configuration; it cannot add arbitrary model IDs. The initial allowlist uses Llama 3.3 70B Fast because Cloudflare currently lists it as supporting JSON Mode, which the article and assistant workflows use. Its model page lists a 24,000-token context window. The Worker limits combined prompt text to 20,000 characters and generated output to 5,000 tokens; the character guard is a conservative size bound, not an exact tokenizer count. Gemma 4 is not enabled for this initial integration because the current JSON Mode supported-model list does not include it. Recheck Cloudflare's model capabilities before expanding the allowlist.

Inference and the live test can use the configured default without KV; saving a changed default requires `AI_SETTINGS`. The mode can be selected to reveal its model controls, but generation is blocked until a successful live inference test for the exact selected model; requests then send that tested model ID. Saving a new default invalidates the previous test state; test the newly saved selection before generating.

In the published Article Generator UI, open **AI** → the top-right settings button → **التحقق من إعداد الخادم**, then choose **Cloudflare Workers AI — اختبر النموذج قبل الاستخدام** from **طريقة التوليد**. Select the allowed model in the Cloudflare Workers AI section and run **اختبار Workers AI** before generation. The initial production allowlist contains only `@cf/meta/llama-3.3-70b-instruct-fp8-fast`; opening the Access login link first may be necessary in a browser without an authenticated Access session.

The news dashboard is opened from the Article Generator header using **الأخبار**. It reads the owner-protected D1 status and can save disabled/manual-only settings, show sources and records, and persist the emergency stop. The start action remains unavailable while the ingestion/review pipeline, source-host allowlist, and Workflow/Cron are incomplete. Daily limits shown there are configuration targets, not active enforcement or a cost/quota meter. Blogger automation remains disabled.

The project tests exercise a mocked AI binding and verify routing, validation, model restrictions, Access, rate limiting, settings preservation, and safe errors. A Wrangler dry run does not execute an inference call. A successful local or deployed test-inference request is required before describing Workers AI as live. No model quota, remaining balance, or cost estimate is inferred by the application.

## Cloudflare configuration and setup

`AI_SETTINGS` must be bound to the KV namespace configured in `wrangler.toml`; it stores application settings, owner-scoped encrypted provider keys, Manus task metadata, idempotency records, and usage records. `AI_RATE_LIMITER` is a Cloudflare Rate Limiting binding that supplements, but does not replace, provider-side billing limits and alerts. Cloudflare's rate limiting is approximate and local to each data-center location, not a strict global spend cap.

Keep `POLICY_AUD`, `ADMIN_EMAIL`, `ALLOWED_ORIGINS`, `AI_MODEL`, and `AI_ALLOWED_MODELS` as non-secret configuration values. `TEAM_DOMAIN` is only needed for the legacy JWT-header fallback. Ensure the Access application's owner policy/audience matches the configured values and the website origin is exact. The current README intentionally does not repeat those values.

Configure these credentials as Cloudflare Worker **Secrets** as required by the features used: `MANUS_API_KEY` for Manus; `AI_PROVIDER_VAULT_KEY` for encrypted per-provider keys; and optionally `AI_PROVIDER_API_KEY` for the legacy shared provider route. Do not put secret values in Wrangler `vars`, Git, this README, or chat. `keep_vars = true` preserves dashboard-managed variables during Wrangler deployments. The `.gitignore` excludes `.dev.vars*` and `.env*`; do not commit local secret files.

The frontend's Worker URL is public configuration, not a credential. The GitHub Pages workflow defaults to `https://article-generator-api.modweeb3.workers.dev`; the optional repository Actions variable `VITE_WORKER_URL` overrides that endpoint. The frontend does not receive provider or Manus API keys.

## Verification and deployment

From the repository root run `npm test`, `npm run build`, and `npx wrangler deploy --dry-run --config worker/wrangler.toml`. A dry run verifies bundling and declared bindings only; it does not verify Cloudflare login, deployed secrets, Access policy, live Worker behavior, migration, or billing/quota eligibility. Before calling the feature live, verify authenticated and unauthenticated requests, the status routes, migration with a test key, provider request/result behavior, and Manus usage/status behavior in the actual Cloudflare environment. Do not claim live migration, secret configuration, or Cloudflare deployment without those checks.

For a local Worker session, use `npx wrangler dev --config worker/wrangler.toml` and supply local secrets outside Git. The hosted service is not fully ready until Cloudflare Access, KV, the needed Worker Secrets, deployment, and authenticated end-to-end tests are all confirmed. Test cross-origin Access on the target mobile browser because third-party-cookie restrictions can affect login.

## Security boundaries

Cloudflare Access and the Worker protect shared server-side credentials from the public frontend only when correctly configured. Client-side provider keys remain exposed to browser extensions, injected scripts, compromised devices, and malicious same-origin code while unlocked. Moving a key into the vault prevents the app from sending it directly to the provider from the browser; it does not make the user's Cloudflare account or unlocked device invulnerable.

The application enforces an exact origin allowlist, verifies JWT signature/issuer/audience/owner when using the JWT fallback, caps request and prompt sizes, uses fixed upstream URLs, limits models, applies timeouts, avoids logging prompts/keys, and returns generic upstream errors. Rate limiting is supplementary; configure billing caps and alerts with each provider.
