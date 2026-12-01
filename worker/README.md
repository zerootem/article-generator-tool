# Article Generator Worker

This Worker is a **local implementation scaffold only**. It has not been connected to a Cloudflare account, deployed, or tested against a live Access application. The GitHub Pages site does not gain a working secure backend until the account-specific configuration below is completed and verified.

The Worker provides `/api/generate`, `/api/manus/create`, `/api/manus/status`, `/api/admin/status`, and `/api/admin/settings`. Every route except the basic health response requires an authenticated Cloudflare Access identity (Worker-level `ctx.access`) or a verified Access JWT; the audience and normalized email must match `POLICY_AUD` and `ADMIN_EMAIL`. The provider key is read only from the `AI_PROVIDER_API_KEY` Worker secret and the Manus key only from the `MANUS_API_KEY` Worker secret; neither is returned to the browser. The model is restricted to `AI_MODEL` or the JSON array in `AI_ALLOWED_MODELS`. Settings saved through the admin endpoint contain only the model ID, not secrets. Secrets are checked when their corresponding generation route is used, not as a blanket deployment prerequisite: `AI_PROVIDER_API_KEY` is needed only for `/api/generate`, while Manus routes require `MANUS_API_KEY`. Requests fail closed if the selected route's required secret, KV namespace, or rate-limit binding is unavailable.

Manus Lite article tasks are created with `agent_profile: "lite"` and `share_visibility: "private"`. The Worker stores only the Manus task ID and the authenticated owner's email in `AI_SETTINGS` KV for 24 hours, under an unguessable job ID; status access is restricted to that same owner. The task result is fetched from Manus after the task stops and is returned to the page for article generation. The browser never receives the Manus API key or upstream task ID. Manus is routed only for article generation and its automatic malformed-JSON retry, not for general chat, assistant, or editing features.

The Manus API documentation confirms the `lite` task profile, but does not establish that API-created Lite tasks consume the same daily allowance as the Manus app. Do not assume daily-credit eligibility until verified by the account's usage/billing view.

## Account details still required

Protect the Worker in **Workers & Pages > the Worker > Access** and select an owner-restrictive policy. Record the Access application's AUD tag and set it as `POLICY_AUD`; set `ADMIN_EMAIL` to the exact email allowed to use the API. Worker-level Access supplies the identity through `ctx.access`; `TEAM_DOMAIN` is needed only for the legacy request-header JWT verification fallback. `keep_vars = true` preserves dashboard-managed variables when Wrangler deploys. Set the GitHub Pages origin in `ALLOWED_ORIGINS`; the default assumes the public site is served from `https://zerootem.github.io`.

Create a KV namespace for `AI_SETTINGS`, then replace the placeholder namespace ID in `wrangler.toml`. The rate-limit `namespace_id` must be unique within the Cloudflare account; choose an unused integer. Cloudflare's Worker rate limiting is approximate and local to each Cloudflare location, so it is not a strict global spending cap. Configure separate provider-side billing limits and alerts.

Set `POLICY_AUD`, `ADMIN_EMAIL`, `ALLOWED_ORIGINS`, `AI_MODEL`, and `AI_ALLOWED_MODELS` in Wrangler configuration or the Cloudflare dashboard. Set `TEAM_DOMAIN` only if the legacy JWT-header fallback is required. The provider API key is optional for deploying the Worker and using Manus; add `AI_PROVIDER_API_KEY` as a Cloudflare **Secret** only if the legacy `/api/generate` provider route is needed. Add `MANUS_API_KEY` as a Cloudflare **Secret** to enable Manus generation. Do not enter secrets into `vars`, Git, this README, or chat. Use the Cloudflare dashboard's **Secret** type or run `npx wrangler secret put <SECRET_NAME>` in a properly authenticated local shell. The `.gitignore` excludes `.dev.vars*` and `.env*`; never commit local secret files.

The frontend's Worker URL is a public endpoint setting, not a credential. After deploying and validating the Worker, set `VITE_WORKER_URL=https://<your-worker-domain>` in a local `.env.production.local` file or the build environment, then build. The website will leave the secure Worker option disabled when the URL is absent. The frontend does not receive a provider key.

## Cross-origin Access note

The static website and Worker are separate origins. The frontend sends JSON request bodies as `text/plain` to avoid an unnecessary JSON preflight; the Worker parses the body as JSON and still checks the exact `Origin` plus the authenticated Access identity/JWT. Use only the configured website origin, and do not add wildcard CORS or bypass Access for API routes. The owner may need to authenticate by visiting the Worker origin first. Test the Access cookie and CORS behavior in Chrome on the target phone before enabling this mode, because browser third-party-cookie settings can affect a cross-origin login flow.

## Local checks and later deployment

From the repository root, run `npm test` and `npm run build`. For a local Worker session, install Wrangler as a development dependency, configure local secrets outside Git, and use `npx wrangler dev --config worker/wrangler.toml`. The live Worker is not active until the owner completes account linking, configures Access, creates the KV binding, adds the secret required by the chosen generation route, deploys, and tests authenticated and unauthenticated requests. Cloudflare Access values must be replaced with the account's actual team domain, application AUD, and owner email before protected routes can work.

## Security boundaries

Cloudflare Access and the Worker secure the shared provider secret from the public frontend only after they are correctly configured. This scaffold does not make the legacy per-user API-key mode safe from browser extensions, injected scripts, compromised devices, or malicious same-origin code. User-owned client-side keys are protected at rest with password-derived AES-GCM after the lock is opened, but any unlocked browser application can use those keys. Puter remains a separate user-pays cloud integration.

The application enforces an exact origin allowlist and verifies the JWT signature, issuer, audience and owner email. It caps request size and prompt length, uses a fixed upstream URL, limits models, sets a timeout, avoids logging prompts or keys, and returns generic errors. The Cloudflare Rate Limiting binding is approximate; it supplements, but does not replace, provider billing controls.
