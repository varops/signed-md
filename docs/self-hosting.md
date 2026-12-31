# Self-hosting Signed.md

Signed.md runs as one container with one data volume. It needs no other services. SMTP is optional.

On Coolify? Follow [Running Signed.md on Coolify](coolify.md).

## Quick start

```bash
docker compose up -d
```

Open `http://localhost:3000`, create the administrator, and you're ready. Without SMTP, emails appear on the **Outbox** page, so you can try the full flow first.

To run without Docker you need Node.js 24.7 or later (for the post-quantum signatures), pnpm, and [Typst](https://github.com/typst/typst/releases) 0.13 on the `PATH`:

```bash
pnpm install
pnpm start
```

## Images and upgrades

From the first release, each release publishes an image for amd64 and arm64 to `ghcr.io/varops/signed-md`:

| Tag | What it is |
|---|---|
| `1.0.0` | One exact release. Pin this in production. |
| `1.0` | The latest patch release of 1.0. |
| `latest` | The latest release. |
| `rc` | The latest release candidate, for testing only. |

Read [CHANGELOG.md](../CHANGELOG.md) before you upgrade, then change the tag and run `docker compose up -d`. Migrations run at start. Back up `DATA_DIR` first.

## Configuration

All settings are environment variables. Invalid values stop the server at start with a clear message.

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | `http://localhost:3000` | The URL people use. Signing links, download links, and webhooks use it. Set it to your `https://` address. |
| `SIGNING_URL` | `PUBLIC_URL` | Send signers to another domain than the one you use, such as `https://sign.example.com`. Signing links, download links and the default email sender use it. See [A separate signing domain](#a-separate-signing-domain). |
| `SIGNING_REDIRECT_URL` | – | Where the signing domain sends every other request, such as `https://example.com`. Without it, those requests get 404. Needs `SIGNING_URL`. |
| `PORT` | `3000` | HTTP port. |
| `DATA_DIR` | `/data` in Docker, `./.data` otherwise | Database, signing keys, files, and the outbox. Back this up. |
| `DATABASE_URL` | `sqlite://$DATA_DIR/signed.db` | `sqlite:///path/file.db` or `postgres://user:pass@host:5432/db`. |
| `STORAGE_PATH` | `$DATA_DIR/files` | Where signed PDFs and packages are stored, when S3 is not set. |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | – | Store files in an S3 bucket instead of on disk. See [S3 storage](#s3-storage). |
| `S3_ENDPOINT` | AWS | For S3-compatible services (Cloudflare R2, Backblaze B2, MinIO, and others), the service's URL, such as `https://<account>.r2.cloudflarestorage.com`. |
| `S3_REGION` | `us-east-1` | The bucket's region. Some services need it to match exactly. |
| `S3_PREFIX` | – | Put everything under this folder in the bucket, such as `signed-md`. |
| `BACKUP_DB` | – | Set to `true` to also back up the SQLite database and keys to S3. See [Backups to S3](#backups-to-s3). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `SMTP_SECURE` | – | SMTP server. Without it, emails go to the Outbox page. Check it with `node apps/server/src/cli.ts test-email you@example.com`. |
| `COOKIE_DOMAIN` | the current host | Share the login cookie with subdomains, such as `.example.com`. Must be `PUBLIC_URL`'s host or a parent of it. |
| `COOKIE_HASH_KEY` | derived from `keys/server-secret` | Key that signs the login cookie (at least 32 characters). Changing it logs everyone out. |
| `ALLOW_EMAIL_LOGIN` | `true` | Set to `false` to turn off email and password login, so people sign in only with the buttons below. Needs at least one of them. With it off, there are no passwords: invited people only enter their name, and `cli.ts setup` doesn't need `--password`. |
| `OAUTH_GOOGLE_URL`, `OAUTH_MICROSOFT_URL` | – | Show "Continue with Google" or "Continue with Microsoft" on the login page, next to the email login. See [Single sign-on](#single-sign-on). |
| `TYPST_BIN` | `typst` | Path to the Typst binary. |
| `TRUST_PROXY` | – | Set to `1` behind a reverse proxy so client IPs come from `X-Forwarded-For`. |
| `WORKER` | `1` | Set to `0` to run without the background worker (not recommended with one container). |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error`. Logs are JSON, one line per event. |
| `SOURCE_URL` | `https://github.com/varops/signed-md` | The "Source" link in the app. If you run a modified version, point it at your source code (AGPL-3.0 section 13). |
| `AVATAR_PROVIDER` | `unavatar` | Where avatars come from when they are on (Settings → Branding): `unavatar` or `gravatar`. See [Avatars](#avatars). |
| `UNAVATAR_DOMAIN`, `GRAVATAR_DOMAIN` | `unavatar.io`, `gravatar.com` | The provider's domain, or a CDN pull zone in front of it, such as `avatars.example.com`. |
| `UNAVATAR_TOKEN` | – | An unavatar.io publishable key (`pk_…`) for paid use, added to avatar links as `?token=`. Secret keys (`sk_…`) are refused, because the links are public. See [Avatars](#avatars). |
| `TSA_URL` | `http://timestamp.digicert.com` | RFC 3161 timestamp authority for the PDF seal and the evidence package. Only hashes are sent. Set to `off` to disable. |
| `PDF_SIGNING_KEY_FILE`, `PDF_SIGNING_CERT_FILE` | – | Your own certificate (PEM key, PEM certificate chain) for sealing PDFs. The key must be RSA 3072 or larger, or ECDSA P-384 or P-521; weaker keys are refused at start. Without them, each installation creates a self-signed RSA 3072 certificate. |
| `ALLOW_INSECURE_WEBHOOKS` | – | Development only. Allows `http://` and private-network webhook targets. |

## Reverse proxy and HTTPS

Put Signed.md behind a proxy that terminates TLS (Caddy, nginx, Traefik). Set `PUBLIC_URL` to the `https://` address and `TRUST_PROXY=1`. With an `https://` `PUBLIC_URL`, session cookies are marked `Secure` and HSTS is sent.

Caddy example:

```text
sign.example.com {
  reverse_proxy localhost:3000
}
```

## A separate signing domain

Signers often open the bare domain from their signing link to check who sent it. To keep your admin app out of sight, give signers their own domain:

```text
PUBLIC_URL=https://sign-admin.example.com
SIGNING_URL=https://sign.example.com
SIGNING_REDIRECT_URL=https://example.com
```

Point both domains at the same Signed.md. Your proxy must pass the `Host` header through, as Caddy and nginx's `proxy_set_header Host $host` do.

- `PUBLIC_URL` serves everything: the admin app, the REST API, MCP, and signing pages.
- `SIGNING_URL` serves only signing pages, download links, and the files they load (fonts, styles, your logo), plus `/health` and the public keys. Every other request, and every signing link that isn't valid, is redirected to `SIGNING_REDIRECT_URL`.
- Emails to signers, the signed PDF and the evidence package name only the signing domain. Emails to you and your team still link to the admin app.
- If you set `SMTP_FROM`, use an address on a domain you don't mind signers seeing.

Caddy example:

```text
sign-admin.example.com, sign.example.com {
  reverse_proxy localhost:3000
}
```

Links sent before the change keep their old domain. If you move an existing `PUBLIC_URL` to `SIGNING_URL`, those links keep working.

## PostgreSQL

Set `DATABASE_URL=postgres://...`. Nothing else changes. Migrations run automatically at start on both databases.

## Backups

Back up three things together: the database, the signing keys, and the files.

```bash
docker compose exec signed node apps/server/src/cli.ts backup /data/backups/$(date +%F)
```

This makes an online SQLite backup (safe while running) and copies `keys/` and `files/`. With PostgreSQL, use `pg_dump` for the database; the command still copies keys and files. With S3 storage, files stay in the bucket and are not copied.

**The signing keys matter.** Each installation has two: Ed25519 (`signing-key.pem`) and the post-quantum ML-DSA-65 (`signing-key-mldsa.pem`, created on the first start of 1.3). Completed packages carry their public keys, so they stay verifiable without them. But the published keys at `/.well-known/signed-md-keys.json` are how others know a package came from you. If you lose `keys/`, you lose that link.

To restore, stop the container, put the backup back into the data volume (`signed.db`, `keys/`, `files/`), and start it again.

## S3 storage

Set `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` (and `S3_ENDPOINT` for services other than AWS) to store signed PDFs, evidence packages and logos in a bucket instead of `STORAGE_PATH`. Files go under `<prefix>/files/`. Keep the bucket private. People download files through Signed.md, never straight from the bucket.

The key needs to read and write objects only. Signed.md never deletes files. Switching an existing installation to S3 doesn't move old files, so copy `files/` into the bucket under `<prefix>/files/` first.

## Backups to S3

With S3 set, `BACKUP_DB=true` backs up the SQLite database and the `keys/` folder to the same bucket:

- every minute, if anything changed, a compressed snapshot goes to `<prefix>/db/<time>.db.gz`, and `<prefix>/db/latest.json` points to it;
- once at start and once at shutdown, so a stopped container is always fully backed up;
- the keys go to `<prefix>/keys/keys.json` whenever they change.

At start, if the database or keys are missing on disk, Signed.md restores them from the latest backup. To move to a new server, start it with the same S3 settings and an empty data volume.

Signed.md never deletes old snapshots. Add a lifecycle rule to the bucket to expire `<prefix>/db/` after, say, 30 days. The keys file holds your private signing key, so keep the bucket private and the credentials safe.

`BACKUP_DB` works with SQLite only. With PostgreSQL, back up with `pg_dump` or your provider's backups. The startup log says whether backups are on.

## Single sign-on

Signed.md doesn't talk to Google or Microsoft itself. Instead, it accepts a login cookie written by any service that holds `COOKIE_HASH_KEY`. Set `OAUTH_GOOGLE_URL` or `OAUTH_MICROSOFT_URL` to your own sign-in service, and the login page shows a button for it, with `?next=<where to return>` added to the link.

Your service signs the person in, then writes this cookie and redirects to `next` (check that `next` is your own domain):

```text
name:   smd_session
value:  v1.<base64url(email)>.<expires>.<HMAC-SHA256(COOKIE_HASH_KEY, "v1.<base64url(email)>.<expires>") as hex>
        expires is a Unix time in seconds, at most an hour ahead
domain: COOKIE_DOMAIN (your service must be on the same domain or a subdomain)
flags:  HttpOnly, Secure, SameSite=Lax, Path=/
```

Ready-made functions that write this cookie, in TypeScript, Python, PHP, Go and Ruby, are in [`sso/`](../sso/README.md).

Set `COOKIE_HASH_KEY` explicitly, so your service and Signed.md share it. The email must belong to an active user in Signed.md. The people still need to be invited first.

## Upgrades

Pull the new image and restart. Migrations run at start. Back up first.

## Headless setup

For automated installs:

```bash
node apps/server/src/cli.ts setup --account "Acme" --name "Ada Lovelace" --email admin@acme.com --password '...'
node apps/server/src/cli.ts api-key --label "Sales agent" --user admin@acme.com
```

## Forgotten passwords

With email login on, the login page has a "Forgot your password?" link. People enter their email and get a link that works once and expires after an hour. The page looks the same whether or not the email has an account, and each person gets at most one email a minute. After a reset, they are logged in.

Reset links are only emailed through SMTP. Without SMTP, emails go to the Outbox page, which administrators can read, so a reset link there could let one person take over another's account. Instead, the page tells people to ask whoever runs the server, who can make a link:

```bash
docker compose exec signed node apps/server/src/cli.ts reset-password someone@acme.com
```

Give the link to the person directly. It works once and expires after an hour.

## Sealed PDFs and timestamps

Every completed PDF is PDF/A-2b and digitally sealed (PAdES), with a trusted timestamp. PDF readers show it as signed and flag any later change.

By default the seal uses a self-signed certificate created on first use (`keys/pdf-signing-key.pem` and `keys/pdf-signing-cert.pem`; back them up with the other keys). Adobe Reader then shows "signature is valid" for the content but the signer as not trusted. For the green check in Adobe Reader, buy a document-signing certificate from a provider on the [Adobe Approved Trust List](https://helpx.adobe.com/acrobat/kb/approved-trust-list1.html) and set `PDF_SIGNING_KEY_FILE` and `PDF_SIGNING_CERT_FILE`.

Timestamps come from DigiCert's free service by default. Use any RFC 3161 authority with `TSA_URL`, or `off` to disable. If the authority is unreachable, documents still complete without a timestamp.

## Avatars

Avatars are off by default. When you turn them on (Settings → Branding), emails and the admin UI show people's pictures, with initials for anyone without one. Two providers are supported:

- **unavatar** (default): [unavatar.io](https://unavatar.io) looks people up across many services, so more people have a picture. It gets the email address. People without a picture get an initials image from [ui-avatars.com](https://ui-avatars.com), which unavatar fetches, so it also gets their name. Anonymous use is rate-limited and heavier use is paid. unavatar is open source, so you can also run your own.
- **gravatar**: [Gravatar](https://gravatar.com) only has people who created a Gravatar account. It gets a SHA-256 hash of the email address, not the address itself. It's free.

People's browsers and email clients load the pictures. Before sending an email, Signed.md also checks once a day per address that a picture exists, so emails never show a broken image.

People on your team can also upload their own picture in Settings (PNG or JPEG, up to 300 KB). It is stored with your other files, shown only to people who are logged in, and sent inside emails rather than linked, so no outside service sees it. An uploaded picture comes before the provider's, and shows even when avatars are off.

To cache avatars, or to keep signers' IP addresses away from the provider, put a CDN pull zone in front of it (for example Bunny, Cloudflare or CloudFront):

1. Create a pull zone with origin `https://unavatar.io` or `https://gravatar.com`.
2. Pass the query string through to the origin (Signed.md adds `?fallback=…` or `?d=404&s=128`), and keep the `Content-Type` header. Each person's link never changes, so the initials images are cached too.
3. Cache pictures for about a week, and 404s for a day, so new and changed pictures appear.
4. Set `UNAVATAR_DOMAIN` or `GRAVATAR_DOMAIN` to the zone's domain.

For paid unavatar use, set `UNAVATAR_TOKEN` to a publishable key (`pk_…`). It appears in every avatar link, so anyone can see it. If you restrict the key to your domains, avatars in emails won't load, because email clients send no `Origin` or `Referer`. Behind a CDN, you can instead leave `UNAVATAR_TOKEN` unset and have the pull zone send an `x-api-key` header to unavatar, so no key is ever public.

Signed.md builds links as `https://<UNAVATAR_DOMAIN>/<email>?fallback=<ui-avatars.com link with the name>` or `https://<GRAVATAR_DOMAIN>/avatar/<sha256(email)>?d=404&s=128`, and allows that host in its Content-Security-Policy.

## Health

`GET /health` returns `200` with `{"status":"ok"}` when the database is reachable. The Docker image has a built-in health check.

## Stopping idle instances

The background worker only runs while the server runs. If your platform stops idle containers (scale to zero), start the container again in time for its next job:

- When the server stops (`SIGTERM`), it writes the next time it has work to `DATA_DIR/next-work-at`, as an ISO timestamp, or an empty file when nothing is planned. It also updates the file every minute while it runs.
- Read the file from the stopped container's volume, for example with `docker cp`, and start the container at that time. When it starts, it catches up with what is due.
- `node apps/server/src/cli.ts next-work` prints the same time.

Without this, retries, expiry notices and reminders wait until the next request wakes the instance. Expired links are refused either way.

## Security notes

- API keys are stored hashed. Signing tokens are 256-bit, single-signer, stored hashed, and expire with the document.
- Template approval is only possible in the web UI by a logged-in person. API keys and MCP cannot approve.
- To require a person's approval for every document an agent sends, set "Sending by agents" to "Need approval in the UI" in Settings.
- Webhook targets must be public `https://` URLs. The resolved IP is checked at connect time, which blocks DNS rebinding.
- Markdown is sanitised. Raw HTML in templates is dropped. Values are escaped before rendering.
- Email access is not identity verification. The evidence and the PDF say so.
