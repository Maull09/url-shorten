# Pendek

**A bilingual URL shortener with public redirects and a private link dashboard.**

Create short links without an account, or sign in to save, manage, and count visits to your own links. The same short URL opens from either the English or Indonesian interface.

[Product](#product-overview) · [Demo](#product-demo) · [Architecture](#system-architecture) · [Evaluation](#performance--evaluation) · [Setup](#getting-started)

![English public shortener with an optional alias and recently created session links](docs/images/shortener-public.png)

## Product Overview

### Problem and product hypothesis

Long URLs are cumbersome to share, and randomly generated codes can be hard to recognize later. Occasional users need quick sharing. Returning users need a reliable place to find, identify, and remove links they own.

Pendek pairs anonymous creation with a private dashboard and optional readable aliases. The project tests that product shape as a full-stack learning exercise.

## Product Experience

### 1. Create and copy a short link

Enter a destination URL and leave the alias blank for an eight-character code. Provide an alias if the link benefits from a memorable name. Links created on the public form appear in the current page session.

### 2. Manage saved links

Confirm an email address, sign in, and create a link from the dashboard to attach it to your account. The dashboard lists saved links, their visit counts, and copy and delete actions. Its total includes links across all pages.

![English dashboard showing a saved link, visit totals, and copy and delete actions](docs/images/shortener-dashboard.png)

### 3. Switch languages

The dashboard and forms are available in English and Indonesian. A generated link keeps the same `/s/<code>` path in either locale.

<img src="docs/images/shortener-mobile.png" width="305" alt="Indonesian mobile dashboard showing the short-link form and saved link visit count">

*The screenshots use local example data.*

## Product Decisions & Success Criteria

| Decision | Product rationale | Engineering implication |
| --- | --- | --- |
| Allow anonymous creation | Make a one-off share possible without account setup | Public create has its own server boundary |
| Require sign-in for saved link management | Give returning users control over their link list | Verified sessions and owner-scoped database policies |
| Offer optional readable aliases | Let users choose a recognizable link when it matters | Globally unique, case-sensitive codes and explicit conflict feedback |
| Count redirect requests in aggregate | Offer lightweight feedback about link activity | Atomic counters without individual visitor logs |
| Keep shared paths language-neutral | Let anyone follow a link from either locale | Public redirects sit outside the language route segments |

Proposed measures include time to create and copy a link, completion after an alias conflict, redirect success rate, and the ability to find and delete a saved link. The repository records behavioral tests, rather than measured user outcomes.

## Product Demo

1. Open `/en`, enter `https://example.com/learning`, and choose an alias such as `learn-next`. Leave the alias empty for an automatic code.
2. Copy the short URL and open it to follow the redirect.
3. For ownership and visit counts, register at `/en/register`, confirm your email, and create a link from `/en/dashboard`.
4. Visit the saved link and reload the dashboard to see its updated count. Delete a link from the dashboard to remove it and its visits from your totals.

You can also create an anonymous link from a terminal. Use an unused alias.

```sh
curl -i http://localhost:3007/api/links \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/learning","alias":"learn-next"}'
```

The route returns HTTP 201 and the code on success. Opening `/s/learn-next` issues an uncached HTTP 302. Invalid aliases return HTTP 400, and a taken alias returns HTTP 409.

## Key Engineering Highlights

- **Database-backed uniqueness.** One primary key covers generated codes, aliases, anonymous links, and saved links.
- **Separate database access paths.** Dashboard requests use a verified user's JWT and RLS. Public operations use a server-side credential.
- **Explicit HTTP behavior.** Alias conflicts resolve to 409. Valid GET requests count visits and redirect with 302, while HEAD leaves totals unchanged.
- **Localized server and client behavior.** The interface, metadata, validation feedback, and API messages support English and Indonesian.

## System Architecture

```mermaid
flowchart LR
    Visitor --> Public[Public shortener]
    Member --> Dashboard[Private dashboard]
    Dashboard --> Auth[Supabase Auth and PKCE]
    Public --> Anonymous[Anonymous create route]
    Dashboard --> Owner[Owner-scoped routes]
    Anonymous -->|Server credential| Links[(Supabase links table)]
    Owner -->|Verified user JWT and RLS| Links
    Reader --> Resolve["GET /s/{code}"]
    Resolve -->|Resolve and increment| Links
    Resolve -->|302| Destination[Original URL]
```

The app validates the request and destination before insertion. PostgreSQL enforces code uniqueness. On an eligible GET, the route verifies the stored destination and records the visit before redirecting. See [the architecture notes](https://github.com/Maull09/url-shorten/blob/main/docs/ARCHITECTURE.md).

## Link Creation & Redirect Workflow

```mermaid
sequenceDiagram
    actor User
    participant API as Short-link route
    participant DB as Supabase PostgreSQL
    User->>API: Submit URL and optional alias
    API->>DB: Insert unique code and destination
    DB-->>API: Stored code or uniqueness conflict
    API-->>User: Short code or HTTP 409
    User->>API: Open the stored short URL
    API->>DB: Resolve and record visit
    DB-->>API: Visit recorded
    API-->>User: HTTP 302 to destination
```

## Engineering Decisions

| Decision | Consequence |
| --- | --- |
| Enforce aliases with a database primary key | Concurrent requests cannot claim the same code. Generated-code collisions retry up to three times, while custom conflicts return HTTP 409. |
| Separate public and account database access | Anonymous creation and public lookup use a server credential. Dashboard routes use a verified user JWT and owner-scoped RLS. |
| Record or enqueue before returning the 302 | Standalone mode updates visit counts atomically. Compose queues clicks durably and updates counts when the worker finishes. Explicit HEAD requests leave the counter unchanged. |
| Keep redirects independent of locale | Users can switch the UI language without changing shared links. |
| Bundle Manrope and Lora locally | The build and the browser can load those fonts without contacting a font service. |

## Performance & Evaluation

The repository documents behavioral tests for collisions, redirects, authorization, and visit counts. The reviewed sources do not include measured throughput or latency benchmarks.

## Technology Stack

| Layer | Technology |
| --- | --- |
| Application | Next.js App Router, React, TypeScript |
| Interface | Tailwind CSS, local Manrope and Lora font files |
| Data and identity | Supabase PostgreSQL, Supabase Auth, Supabase SSR |
| Validation | Node.js test runner with tsx, ESLint, TypeScript |

## Getting Started

Use Node.js 22 LTS or later, npm, and a Supabase project. The commands below use PowerShell. `npm.cmd` also works on systems where PowerShell blocks `npm.ps1`.

```powershell
git clone https://github.com/Maull09/url-shorten.git
cd url-shorten
npm.cmd ci
Copy-Item .env.example .env.local
```

In Supabase SQL Editor, apply the missing migrations in order.

1. [Create links](https://github.com/Maull09/url-shorten/blob/main/supabase/migrations/202610130001_create_links.sql)
2. [Add ownership and access policies](https://github.com/Maull09/url-shorten/blob/main/supabase/migrations/202610130002_add_link_ownership.sql)
3. [Add custom aliases](https://github.com/Maull09/url-shorten/blob/main/supabase/migrations/202610130003_add_custom_aliases.sql)
4. [Add visit counts](https://github.com/Maull09/url-shorten/blob/main/supabase/migrations/202610130004_add_visit_counts.sql)
5. [Add idempotent link creation and click outbox](supabase/migrations/202612260001_distributed_links.sql)

Fill in `.env.local` with the project settings. The values below are placeholders.

```dotenv
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SUPABASE_SECRET_KEY=sb_secret_REPLACE_ME
SUPABASE_PUBLISHABLE_KEY=sb_publishable_REPLACE_ME
APP_URL=http://localhost:3007
```

Enable the Email provider and email confirmation in Supabase Auth. Set a minimum password length of at least eight characters. Set the Site URL to `http://localhost:3007` and allow `/id/auth/callback` and `/en/auth/callback` at that origin. Use the default confirmation template and open the confirmation link in the browser that began registration so its PKCE cookie is available. Keep credentials local. See the [Supabase email authentication guide](https://supabase.com/docs/guides/auth/passwords).

```powershell
npm.cmd run dev -- --port 3007
```

Open [http://localhost:3007/en](http://localhost:3007/en). Keep the browser origin, `APP_URL`, and Supabase callback allowlist aligned.

For the distributed setup, fill `CLICK_SHARD_PASSWORD` with a random alphanumeric password and run `docker compose --env-file .env.local up --build`. This runs two app instances, an NGINX load balancer and static cache, Redis, a click worker, and two PostgreSQL shards. The [distributed setup](docs/ARCHITECTURE.md#distributed-setup) shows how to inspect traffic, replay requests, and serve static assets through Cloudflare.

## Repository Structure

```text
src/app/[locale]/       Localized pages, account callbacks, dashboard
src/app/api/            Shortening, account, and dashboard route handlers
src/app/s/[code]/      Public GET and HEAD redirects
src/components/       Public and dashboard UI
src/i18n/             Locale configuration and translations
src/lib/              URL policy, persistence, session, and owner logic
src/proxy.ts          Session refresh before dashboard requests
supabase/migrations/  Schema, ownership policies, aliases, and visit functions
tests/                URL, links, rate limits, i18n, and account fixtures
```

## Testing & Validation

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

The suite uses a local HTTP fixture for Supabase REST/Auth behavior, cookie handling, origin validation, and cross-account access. Verify RLS policies, migrations, and confirmation email separately in a configured Supabase project. The reviewed tree contains no GitHub Actions workflow.

## Limitations

- Counters include repeat opens, bots, and previews. The distributed setup stores click event IDs, codes, and timestamps without visitor identifiers.
- Anyone who knows a short code can follow it. Create account-owned links from the dashboard. Older anonymous links cannot be claimed automatically.
- Standalone mode uses a process-local limiter. Compose shares rate limits through Redis and publishes only the loopback ingress port.
- Password recovery, link expiry, and production deployment remain outside the documented scope.

## Technical Documentation

- [Architecture and database boundaries](https://github.com/Maull09/url-shorten/blob/main/docs/ARCHITECTURE.md)
- [Design guidelines](https://github.com/Maull09/url-shorten/blob/main/DESIGN.md)
- [Schema migrations](https://github.com/Maull09/url-shorten/tree/main/supabase/migrations)
- [Behavior and auth tests](https://github.com/Maull09/url-shorten/tree/main/tests)

## Contributions

Maull09 [built the initial application](https://github.com/Maull09/url-shorten/commit/0042be8), [added the owner-scoped dashboard](https://github.com/Maull09/url-shorten/commit/6339545), and implemented [custom aliases](https://github.com/Maull09/url-shorten/commit/9b23250) and [visit counts](https://github.com/Maull09/url-shorten/commit/f508e2b).

## License

The project code and documentation are available under the [MIT License](LICENSE).

The bundled [Manrope](src/assets/fonts/Manrope-OFL.txt) and [Lora](src/assets/fonts/Lora-OFL.txt) fonts have their own license notices.

## Author

**Mohamad Maulana Firdaus Ramadhan**

[Portfolio](https://maulanafirdaus.tech) · [GitHub](https://github.com/Maull09) · [LinkedIn](https://id.linkedin.com/in/mohamad-maulana-firdaus-ramadhan)
