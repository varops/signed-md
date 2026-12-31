# Running Signed.md on Coolify

[Coolify](https://coolify.io) is a self-hosted platform that runs containers on your own server and handles domains and HTTPS for you. This guide runs Signed.md on Coolify 4, either with the published image or built from this repository on every release. It takes about ten minutes.

You need a server with Coolify installed, and a domain whose DNS points at that server. Read [Self-hosting](self-hosting.md) for what each setting means.

## 1. Create the service

In your project, choose **+ New**, then **Docker Compose Empty**, and paste this:

```yaml
services:
  signed:
    image: ghcr.io/varops/signed-md:1.4.0
    restart: unless-stopped
    volumes:
      - signed_data:/data
    environment:
      PUBLIC_URL: ${PUBLIC_URL:?}
      TRUST_PROXY: "1"
      SMTP_HOST: ${SMTP_HOST:-}
      SMTP_PORT: ${SMTP_PORT:-587}
      SMTP_USER: ${SMTP_USER:-}
      SMTP_PASS: ${SMTP_PASS:-}
      SMTP_FROM: ${SMTP_FROM:-}

volumes:
  signed_data:
```

Some notes on this file:

- Pin an exact version, such as `1.4.0`. You choose when to upgrade.
- There is no `ports:` section. Coolify's proxy sends traffic to the container, so port 3000 doesn't need to be open on the server.
- `TRUST_PROXY=1` makes Signed.md read the client's IP address from the proxy. The evidence log records it.
- The image has its own health check on `/health`, so Coolify knows when the container is ready.

### Or: deploy every release automatically

To get each new version as soon as it is released, let Coolify build from this repository's `main` branch. Releases land on `main`, so every push there is a release.

1. Coolify needs GitHub to tell it about each push, so fork `varops/signed-md` and keep your fork's `main` in sync (GitHub's **Sync fork**, or a scheduled action). In your project, choose **+ New**, then your fork through Coolify's GitHub App.
2. Set **Branch** to `main` and **Build pack** to **Docker Compose**.
3. In **Docker Compose File**, pick `docker-compose.coolify.yml`, not `docker-compose.yml`. The plain file is for your own machine: it opens port 3000 on the server and doesn't set `TRUST_PROXY`.
4. Leave automatic deployment on, so Coolify builds again on each push to `main`.

Each build takes a few minutes, because Coolify builds the image on your server. `docker-compose.coolify.yml` already has the settings used below (signing domain, PostgreSQL, SMTP, S3), so you only set their values in **Environment Variables**.

Read the [changelog](../CHANGELOG.md) now and then: a release can need a new setting. Your data volume stays across builds, and migrations run at start.

## 2. Set the domain

Open **Domains** for the `signed` service and enter your address with the container port at the end:

```text
https://sign.example.com:3000
```

The `:3000` tells Coolify's proxy which port to use inside the container. People still use the normal HTTPS address, `https://sign.example.com`. Coolify gets the TLS certificate.

## 3. Set the environment variables

Open **Environment Variables**. Coolify has created one for each `${...}` in the file.

- `PUBLIC_URL`: the same address without the port, such as `https://sign.example.com`. Coolify won't deploy until it has a value.
- `SMTP_*`: your mail provider's settings. You can leave them empty to start. Emails then go to the **Outbox** page in Signed.md, so you can try the full flow first.

To add any other setting from [Self-hosting](self-hosting.md#configuration), add a line for it under `environment:` in the Compose file, such as `S3_BUCKET: ${S3_BUCKET:-}`, then give it a value here.

## 4. Deploy

Choose **Deploy** and watch **Deployment Logs**. When the container is healthy, open your address, create the administrator, and you're ready.

If the page shows "No Available Server", check that the domain ends in `:3000` and that **Runtime Logs** show the server started. A setting with a wrong value stops the server at start, and the log says which one.

## A separate signing domain

To give signers their own domain (see [A separate signing domain](self-hosting.md#a-separate-signing-domain)), point both domains at the server in DNS and enter both in **Domains**, separated by a comma:

```text
https://sign-admin.example.com:3000,https://sign.example.com:3000
```

Then add these lines under `environment:` (`docker-compose.coolify.yml` already has them):

```yaml
      SIGNING_URL: ${SIGNING_URL:-}
      SIGNING_REDIRECT_URL: ${SIGNING_REDIRECT_URL:-}
```

Set the values in **Environment Variables**:

```text
PUBLIC_URL=https://sign-admin.example.com
SIGNING_URL=https://sign.example.com
SIGNING_REDIRECT_URL=https://example.com
```

Coolify's proxy passes the `Host` header through, which Signed.md needs to tell the two domains apart. You don't need to change anything for this.

## PostgreSQL

SQLite on the data volume is the default and is enough for most installations. To use PostgreSQL, create a PostgreSQL database in Coolify in the same project and copy its internal URL. Then:

1. Add `DATABASE_URL: ${DATABASE_URL:-}` under `environment:` (`docker-compose.coolify.yml` already has it) and set it to that URL.
2. Under **Advanced**, turn on **Connect to predefined network**, so the service can reach the database.
3. Deploy again. Migrations run at start.

## Backups

The data volume holds the database, the signing keys and the files. Back them up together. Coolify's scheduled backups cover its database resources, not service volumes, so use one of these:

- **S3 (recommended).** Set `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (and `S3_ENDPOINT` for services other than AWS) and `BACKUP_DB=true`. Files then live in the bucket, and the SQLite database and keys are copied there every minute when something changes. See [Backups to S3](self-hosting.md#backups-to-s3).
- **By hand.** Open the service's **Terminal** in Coolify and run:

  ```bash
  node apps/server/src/cli.ts backup /data/backups/$(date +%F)
  ```

  Then copy `/data/backups` off the server.

With PostgreSQL, also back up the database. Coolify's backups for database resources do this.

## Upgrades

Read the [changelog](../CHANGELOG.md), back up, then change the image tag in the Compose file, such as `1.4.0` to `1.5.0`, and deploy. Migrations run at start. If Coolify builds from `main`, each release deploys by itself.

## Command-line tasks

The service's **Terminal** in Coolify runs commands inside the container. For example, to send a test email:

```bash
node apps/server/src/cli.ts test-email you@example.com
```

Or, without SMTP, to make a password reset link to give to the person directly:

```bash
node apps/server/src/cli.ts reset-password someone@example.com
```
