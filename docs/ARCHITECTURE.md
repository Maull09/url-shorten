# URL shortener architecture

## Scope

Next.js App Router + TypeScript, Tailwind CSS, Supabase Postgres and Supabase Auth. Scope: anonymous shortening with automatic codes or custom aliases, email/password registration and login, email confirmation, logout, a private dashboard to create, list, copy, and delete owned links, and aggregate visit counters. Detailed visitor analytics and a global link listing remain outside scope.

## Request flow

1. `src/components/shortener-form.tsx` sends a JSON request to `POST /api/links`.
2. The route checks origin, content type, payload size, URL validity, and the per-IP rate limit. In Compose, NGINX overwrites the forwarded client IP and Redis shares the 10-request, 60-second window across both app instances. Standalone mode uses the in-process limiter when Redis is unconfigured.
3. `src/lib/url.ts` validates the optional alias: trim surrounding whitespace, accept 3–32 ASCII letters/digits/hyphens/underscores, preserve case, and treat an absent/blank string as automatic mode. `src/lib/links.ts` inserts the chosen alias or an eight-character random code through the server-only Supabase client. The case-sensitive primary key atomically prevents duplicates across all owners, anonymous links, and generated codes. Only automatic collisions retry (up to three attempts); custom conflicts return HTTP 409 with a localized alias-field error, without overwriting, revealing the destination, or substituting a random code.
4. The browser builds the short URL from its current origin and the returned code. The API does not trust a caller-provided domain to construct links.
5. `GET /s/[code]` looks up and revalidates the destination, records or queues a visit, then returns an uncached `302` redirect. Missing codes return `404` and database failures return `503`. The explicit HEAD handler looks up the destination without writing a click or returning a body.

## Distributed setup

Compose mounts the shard password from `CLICK_SHARD_PASSWORD` as a secret file for both PostgreSQL shards and the click worker. The worker's shard URLs omit credentials.

1. Apply all five migrations in `supabase/migrations/` to a Supabase project. Copy `.env.example` to `.env.local`, fill the Supabase settings, and choose a random alphanumeric `CLICK_SHARD_PASSWORD`. Keep `APP_URL=http://localhost:3007` for the default Compose port. For a Supabase service on the host, use a URL reachable from the containers. Docker Desktop exposes the host as `host.docker.internal`; the existing auth configuration requires HTTPS for non-loopback Supabase URLs.
2. Run `docker compose --env-file .env.local up --build` and open `http://localhost:3007/id`. NGINX distributes requests across `app-a` and `app-b`. Only NGINX has a host port. Issue several requests and inspect `X-App-Upstream` to see the two backends. Those addresses are exposed for the local demo.
3. Fetch the same `/_next/static/…` asset twice and inspect `X-Asset-Cache` for MISS and HIT. Redirect and dashboard responses bypass this cache.
4. Open a short link with GET. The worker polls the primary DB and stores each event in `shard-a` or `shard-b`. Inspect them with `docker compose --env-file .env.local exec shard-a psql -U clicks -d clicks -c "select * from click_events"` and repeat for `shard-b`. The dashboard counter updates after the worker acknowledges the event.

The public form sends a UUID v4 as `Idempotency-Key` and reuses it when retrying the same form submission. API clients can supply the header directly. The primary DB serializes a key with a transaction lock and commits the original result with the new link. Same key and normalized payload return the original result. Changed payload returns `409`. The key, request digest, code, and creation time are retained as a replay record, including after deletion. A replay after deletion reports the original creation without recreating the link.

```powershell
$key = [guid]::NewGuid().ToString()
$create = @{
  Uri = 'http://localhost:3007/api/links'
  Method = 'Post'
  ContentType = 'application/json'
  Headers = @{ 'Idempotency-Key' = $key }
  Body = '{"url":"https://example.com/"}'
}
(Invoke-RestMethod @create).code
(Invoke-RestMethod @create).code
```

With `CLICK_QUEUE_ENABLED=true`, GET looks up the destination in Redis for up to 60 seconds and queries Supabase on a miss. The enqueue function verifies the link generation on the primary DB. Deletion invalidates the cache and a new link gets a new generation even if it reuses an alias. A worker claims each event with `FOR UPDATE SKIP LOCKED` and a retry lease. It picks a shard from the hash of the short code and inserts with `ON CONFLICT (event_id) DO NOTHING`. On acknowledgement, the primary DB removes the outbox row and increments the aggregate in one transaction. A late acknowledgement cannot complete a newer claim. If the original link was deleted, the event stays in its shard and the new link's counter stays unchanged.

Standalone mode continues to use the synchronous atomic counter with `CLICK_QUEUE_ENABLED=false`. In Compose, both shards have persistent volumes. The shard count and ordering are fixed because changing either requires moving existing click history. Per-event shard rows contain the event ID, short code, and timestamp.

### CDN for public assets

The local NGINX cache is available through Compose. To serve those assets through Cloudflare, copy `deploy/wrangler.example.toml` to a deployment config, set its custom asset domain and HTTPS `ASSET_ORIGIN`, and deploy that Worker with Wrangler. Use the asset domain as `ASSET_PREFIX` when building Next. The Worker serves only `/_next/static/` and caches immutable upstream responses. The app origin still serves redirects and private pages. See the [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) and [Wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/).

## Database boundary

`supabase/migrations/202610130001_create_links.sql` creates `public.links`. RLS is enabled without browser-access policies. Browser roles have no table privileges. The server's secret key maps to `service_role`, with explicit SELECT/INSERT privileges. Secrets never use a `NEXT_PUBLIC_` prefix.

The next migration adds nullable `owner_id` referencing `auth.users`. Existing/anonymous links keep a null owner and are never claimed automatically. Authenticated SELECT/INSERT/DELETE policies require `owner_id = auth.uid()`. Dashboard queries use a publishable-key client with the verified user's JWT, never the elevated secret client, and also filter by the verified owner ID. Public redirects still use the secret client to resolve codes without exposing a directory.

`supabase/migrations/202610130003_add_custom_aliases.sql` replaces only the code check constraint with the shared 3–32 character alphabet. It preserves the primary key, ownership policies, and existing eight-character codes. Redirect and deletion routes validate this expanded format. The original schema migrations remain unchanged and must be applied before this migration.

`supabase/migrations/202610130004_add_visit_counts.sql` adds a nonnegative bigint `visit_count` defaulting to zero for new and existing rows. `record_link_visit(code, expected_target_url)` uses one UPDATE (`visit_count + 1`) guarded by both code and the previously validated destination; concurrent calls do not lose increments. Only `service_role` may execute this SECURITY INVOKER function and update the counter. Authenticated INSERT grants cover the original columns but exclude `visit_count`; users cannot forge a counter when inserting through PostgREST.

`get_owned_visit_total()` runs as the authenticated caller, with both RLS and `owner_id = auth.uid()`, and accepts no owner argument. The list API reads the paginated rows and this aggregate in parallel with the user's publishable-key/JWT client. Totals cover all currently saved owned links, exclude other accounts and anonymous links, and decrease after deletion. JavaScript rejects missing, negative, fractional, or unsafe numeric counters instead of substituting zero. List and aggregate reads may observe slightly different snapshots when visits happen concurrently; reloading updates them.

Destinations are public to anyone with their short code. Do not shorten confidential URLs or URLs containing credentials/tokens. The application stores destinations but never fetches their contents.

## Structure

Public and authenticated workspaces share a simple one-column layout: compact header, page heading, creation form, and link list. The public page lists only up to six links made while it is open; the private dashboard lists server-stored owned links with pagination. There is no promotional hero or how-it-works section. On desktop, creation fields sit in a row and link actions align with each entry; mobile stacks both.

- `src/app/`: pages, metadata, global styles, API and redirect routes.
- `src/app/[locale]/`: localized root layout, homepage, and 404 content for `/id` and `/en`.
- `src/i18n/messages/`: matching Indonesian/English dictionaries; `src/i18n/config.ts` defines supported languages and request-language selection.
- `src/assets/fonts/`: locally served Manrope and Lora variable font files and their OFL licenses.
- `src/components/`: interactive form and small shared presentation components.
- `src/lib/`: URL rules, code generation, data access, rate limiting, and server configuration.
- `tests/`: validation, collision, API and redirect behavior using an isolated local HTTP fixture for the Supabase REST boundary.
- `supabase/migrations/`: database schema.

## Operational limits

The Compose setup is a local deployment. For public ingress, ensure the app instances are reachable only through trusted ingress and configure that ingress to derive client IPs from trusted upstreams. When configured Redis is unavailable, rate-limited mutations return `503`. Visits count recorded GET redirect attempts, including repeat opens and bots/previews. A database commit followed by a network timeout can leave a recorded visit without a delivered redirect. Neither mode stores visitor IPs or user agents in click records. Historical visits before the counter migration are unavailable.

Supabase setup is documented in `README.md`. Production builds do not require Supabase credentials; actual create/redirect requests do.

## Internationalization

`/` redirects to `/id` through Next.js redirect configuration. Localized pages validate their locale and generate translated metadata. The locale layout sets `<html lang>` and loads the shared local fonts. A global 404 is required because the root layout is under a dynamic locale segment; it uses Next's documented `globalNotFound` option and offers both language homepages. Unknown localized subpaths render a 404 in that locale.

Translations are typed against the Indonesian dictionary, without a new i18n dependency. The form passes its locale in `Accept-Language`; API messages and redirect errors select a supported language from that header. Validation throws stable error codes, translated at the UI/API boundary. Codes and stored destinations are shared across languages. Localization does not change short URLs or destination values.

## Authentication

`@supabase/ssr` manages a PKCE session stored in HttpOnly, SameSite=Lax cookies; cookies are Secure for HTTPS. Auth runs only on the server. `APP_URL` defines the trusted application origin and must use HTTPS except for loopback development. `SUPABASE_PUBLISHABLE_KEY` is used for Auth and owner-scoped database access; the secret key is reserved for anonymous creation and public resolution.

`POST /api/auth/login`, `/register`, and `/logout` validate origin and rate limits; login/registration also bound request size and validate credentials. Registration uses a fixed localized `/{locale}/auth/callback` URL. The callback exchanges a PKCE code, then redirects only to the localized dashboard. It never accepts an arbitrary return URL. Confirmation uses the default Supabase email template and requires the same browser that registered.

`src/proxy.ts` refreshes sessions for dashboard pages and APIs, forwarding refreshed cookies and marking responses private/no-store. Protected pages/API routes independently call `auth.getUser()` to verify the current user with the Auth server; they do not trust an unverified cookie or `getSession()` user object. Server-component clients read cookies, while Route Handlers and Proxy write updates.

`GET/POST /api/dashboard/links` and `DELETE /api/dashboard/links/[code]` require authentication. Creation ignores any caller-supplied owner; deletion applies both code and owner filters and returns 404 for absent/unowned rows. Lists paginate at 20 rows and use real RLS-scoped counts. Cookie-authenticated mutations require a same-origin request matching `APP_URL`. Service errors never include credentials or internal database details.

Public homepage creation stays anonymous, including when an account is signed in. Users create links in the dashboard to save them to their account. Account pages render dynamically, and personalized responses are not shared or cached.
