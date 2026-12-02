# Article Generator Worker

The Worker is intended to run at `https://article-generator-api.modweeb3.workers.dev`. The repository's `origin/main` is connected to Cloudflare Workers Builds. Wrangler configuration contains non-secret settings; API credentials and encryption material must remain Cloudflare Worker Secrets.

## Routes and access control

`/api/health` is the only unauthenticated route. All other routes require an authenticated Cloudflare Access identity (`ctx.access`) or a verified Access JWT. The normalized identity must match the configured owner and the JWT audience must match the configured Access application. CORS uses an exact origin allowlist. The Worker exposes:

- Manus: `/api/manus/create`, `/api/manus/status`, and `/api/manus/usage`.
- Provider proxy: `/api/provider/generate`, `/api/provider/models`, and `/api/provider/usage`.
- Provider-key vault: `/api/admin/provider-keys`, `/api/admin/provider-keys/migrate`, and `/api/admin/provider-keys/remove`.
- Admin status and model selection: `/api/admin/status` and `/api/admin/settings`.
- Legacy shared-key generation: `/api/generate`.

Never bypass Access, relax the exact origin allowlist, or return provider keys, the Manus API key, or the vault encryption key to the frontend.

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
