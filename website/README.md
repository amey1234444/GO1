# GO1 website — GitHub → Vercel

This is the website source, including the public landing page, authenticated release/build history, administrator provider settings, account approval, and optional desktop management. The existing Sites deployment is separate and is not changed by committing these files.

## Deploy from GitHub

1. In Vercel, **Add New → Project → Import `amey1234444/GO1`**.
2. Set **Root Directory** to `website`, **Framework Preset** to Other, Node to **22.x**, install command `npm ci`, build command `npm run build`. Leave Output Directory unset. `vercel.json` routes requests to the Node function.
3. For review, select the feature branch `codex/go1-v026-bundled-speech-portal`. Use `main` for production only once the reviewed PR is merged. Connecting GitHub enables automatic deployments on subsequent pushes; branch pushes create previews unless selected as the production branch.
4. Copy environment variable names from `.env.example` into Vercel project settings. Enter values there, not in GitHub. Set `PORTAL_ORIGIN` to the exact HTTPS deployment origin without a trailing slash. Redeploy after changing secrets.
5. Use an isolated Redis database and separate secrets for previews. A stable preview domain with its own `PORTAL_ORIGIN` is easiest. Do not share production account/provider secrets with untrusted previews.
6. Visit `/health`, then `/admin`, `/account`, `/members`, and `/downloads`. Test actual email delivery, approval/rejection and download links before promoting a deployment.

The GitHub import and environment configuration require your Vercel account. Repository configuration does not create or connect a Vercel project by itself. Automatic deployments are not enabled until that import is completed.

## No-spend configuration

- **Email OTP:** an existing Gmail sender, using a Google App Password (requires 2-Step Verification and an eligible account). No purchased domain or Twilio subscription. Set `GMAIL_USER` and `GMAIL_APP_PASSWORD` as server secrets. Use a dedicated sender account. Never use your normal Google password. Delivery is subject to Google's limits and spam controls, and is not guaranteed.
- The app enforces **3 sends per contact / 15 minutes, 50 sends per UTC day, and 1,000 per UTC month**. Failed sends also consume budget. It stops at the cap; it does not enable a paid plan or automatically purchase more capacity.
- **SMS is disabled**, including for administrator-added phone contacts. Phone numbers are unverified contact information. There is no claim of free production SMS delivery. Gmail addresses are ordinary email addresses, not Google OAuth sign-in.
- **Storage/rate limits:** configure a persistent Upstash Redis REST database on its free plan; do not enable pay-as-you-go. Redis stores account records, sessions, quotas, provider configuration and cached build metadata. Never use an expiring temporary database for production.
- Without S3 settings, release history and DMG links come from GitHub Releases. Public GitHub assets remain public even though the portal requires approval; portal authentication is not DRM or installation licensing. GitHub Actions artifacts are not permanent releases.
- Optional S3/R2 settings support **existing private release objects** and 60-second signed downloads. They are not required for the metadata/GitHub mode. Configure budgets separately if enabling an object-storage account.
- Cloud AI remains off until an administrator configures a provider. A provider's free allowance is separate from website hosting; do not assume all LLM calls are free.
- **Vercel Hobby is for personal, non-commercial use.** This configuration can be tested there for free within quotas. Selling GO1 is a commercial use case and cannot be promised as a free Vercel deployment.

References: [Vercel Git](https://vercel.com/docs/git), [Hobby plan](https://vercel.com/docs/plans/hobby), [Upstash pricing](https://upstash.com/pricing/redis), [Google App Passwords](https://support.google.com/accounts/answer/185833), [Gmail limits](https://support.google.com/mail/answer/22839).

## Required secrets

| Setting | Purpose |
| --- | --- |
| `PORTAL_ORIGIN` | Exact HTTPS website origin |
| `ADMIN_USER` | `LastMonarch` |
| `ADMIN_PASSWORD_SALT`, `ADMIN_PASSWORD_HASH` | Salted hash of the administrator's chosen password |
| `SESSION_SECRET` | Random 32-byte-or-longer admin session signing secret |
| `ACCOUNT_SECRET` | Separate random secret for contact, OTP and session digests |
| `RATE_LIMIT_SECRET` | Separate random secret for IP-key digests |
| `REDIS_REST_URL`, `REDIS_REST_TOKEN` | Persistent Redis REST endpoint and credential |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Gmail sender and dedicated App Password |
| `AI_ENCRYPTION_KEY` | Base64-encoded random 32-byte AES key; preserve the old key if migrating existing provider records |

Use this local command to generate the administrator's salt/hash without putting the password into shell history or command-line arguments. Enter the requested password when prompted:

```bash
read -r -s -p 'Admin password: ' GO1_ADMIN_INPUT
printf '\n'
printf '%s' "$GO1_ADMIN_INPUT" | node website/scripts/admin-secret.mjs
unset GO1_ADMIN_INPUT
```

Copy the output to Vercel secrets. Do not commit it. Generate independent random secrets using `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Rotating the admin password hash invalidates prior administrator cookies. Existing live-site credentials are not changed by this repository.

## Accounts and devices

1. A visitor verifies an email OTP at `/account`. Challenges expire after five minutes, permit five attempts, and can be consumed only once. OTPs are stored as keyed digests.
2. New members have **pending** status. In `/admin`, sign in, then open **Manage members** at `/members`. Add a contact (optional phone), approve, reject or suspend a request. Rejection blocks subsequent protected requests, including existing sessions.
3. Approved members can download releases and generate a two-minute, single-use desktop connection code. In the updated desktop app, Settings → Cloud AI accepts the website origin and that code. Sessions last eight hours and desktop tokens are held only in memory.
4. The member can separately opt in to administrator feature restrictions. Admins can allow/disable screenshots, cloud AI, live guidance and capture shortcuts. The app checks every 30 seconds while idle. A remote allow does not turn on a feature the user disabled locally. Signing out ends this optional management session; this is not tamper-resistant MDM.
5. An admin can request uninstall. On a connected, consenting, idle **packaged Mac app**, a native confirmation asks the user whether to move the app to Trash and quit. Declining keeps it installed. Recordings/preferences are retained. No browser can silently uninstall software from an unenrolled machine. Windows uninstall automation is not implemented.
6. Admins may allow **managed unattended installation** per account. A user explicitly runs the DMG's `install-go1.sh --quiet --managed-website https://your-site` and supplies a connection code on stdin. The installer checks authorization online and applies allowed initial feature defaults. This does not prevent manual installs or bypass macOS permissions, Gatekeeper, or elevation. Existing settings are preserved; see `scripts/macos/INSTALL.txt`.

New account/management workflows require this updated desktop build. Already-distributed DMGs retain their previous behavior. The previous live portal still uses its previous authentication until separately migrated.

## Security and operations

All mutations enforce same-origin requests; administrator cookies are Secure, HttpOnly and SameSite=Strict. Member tokens are opaque, stored as digests, and checked against the current approval status on each request. Redis increments and OTP consumption are atomic. Request bodies have explicit size caps. Private API responses are not cached. Provider keys remain encrypted server-side.

Limits: auth endpoints 10/IP/15 minutes; AI endpoints 30/IP/minute plus 30/account/minute; other APIs 120/IP/minute. Limit/account storage outages fail closed. Vercel's trusted IP header overrides client-supplied Cloudflare headers. Keep platform DDoS protection enabled; application limits do not guarantee protection against a distributed flood or exhaustion of a free plan. CQRS is an architecture pattern; CSRF is the attack class addressed here.

Build-status reports can use `/api/ci/report` with the existing main-branch GitHub OIDC authorization. The **multipart binary CI publisher is deliberately disabled on Vercel**; retain the existing release publisher or use GitHub Releases. Do not point the existing full uploader at this function. Migrated private DMGs download directly from object storage, not through Vercel. Public GitHub release asset downloads go directly to GitHub.

## Validation

`npm ci && npm test && npm run build` in this directory. `.github/workflows/website.yml` runs these checks on website changes. The root application test suite also covers desktop pairing and feature restriction merging. External Gmail delivery, Vercel deployment, real Redis concurrency, and macOS managed install/Trash behavior still require configured-service/platform acceptance tests; mocks are not evidence of those external integrations working.
