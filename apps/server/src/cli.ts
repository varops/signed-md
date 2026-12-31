/**
 * Admin commands for operators.
 *
 *   node apps/server/src/cli.ts setup --account "Acme" --email you@acme.com --password '...'
 *   node apps/server/src/cli.ts api-key --label "Sales agent"
 *   node apps/server/src/cli.ts backup ./backups/2026-11-01
 *   node apps/server/src/cli.ts test-email you@acme.com
 *   node apps/server/src/cli.ts reset-password someone@acme.com
 *   node apps/server/src/cli.ts next-work
 *
 * Uses the same environment variables as the server (DATA_DIR, DATABASE_URL, ...).
 */
import { brandAttachment } from "./services/emails.ts";
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { backupSqlite } from "@signed-md/db";
import { createContext } from "./bootstrap.ts";
import { getAccount, isSetUp, setup } from "./services/accounts.ts";
import { createApiKey } from "./services/auth.ts";
import { renderEmail } from "./services/emailtemplate.ts";
import { passwordResetLink } from "./services/passwordreset.ts";
import { listHeld, rejectHeld, releaseHeld } from "./services/review.ts";
import { nextWorkAt } from "./services/schedule.ts";

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;
  if (!cmd || cmd === "help" || cmd === "--help") {
    console.log(`Commands:
  setup --account <name> --email <email> --password <password> [--name <name>]   Create the owner (fresh install only)
  api-key [--label <label>] [--user <email>]                                       Create an API key for a user (default: the first owner)
  backup <directory>                                              Copy the database, signing keys, and files
  test-email <address>                                            Send a test email with the SMTP_* settings
  reset-password <email>                                          Print a one-time link (1 hour) to choose a new password
  next-work                                                       Print when the worker next has work (ISO time), or "none"`);
    return 0;
  }
  const ctx = await createContext();
  try {
    switch (cmd) {
      case "setup": {
        const account = arg(args, "account");
        const email = arg(args, "email");
        const name = arg(args, "name");
        const password = arg(args, "password") ?? process.env.ADMIN_PASSWORD;
        if (!account || !email || (!password && ctx.config.allowEmailLogin)) throw new Error("setup needs --account, --email and --password (or ADMIN_PASSWORD)");
        if (await isSetUp(ctx)) throw new Error("Already set up");
        await setup(ctx, { accountName: account, email, ...(password ? { password } : {}), ...(name ? { name } : {}) });
        console.log(`Created account "${account}" with administrator ${email}.`);
        return 0;
      }
      case "next-work": {
        const next = ctx.config.active ? await nextWorkAt(ctx) : null;
        console.log(next ? next.toISOString() : "none");
        return 0;
      }
      case "api-key": {
        const email = arg(args, "user");
        let q = ctx.db.selectFrom("users").select(["id", "account_id", "email", "name", "role"]).where("status", "=", "active");
        q = email ? q.where("email", "=", email.toLowerCase()) : q.where("role", "=", "owner").orderBy("created_at");
        const user = await q.executeTakeFirst();
        if (!user) throw new Error(email ? `No active user ${email}` : "Run setup first");
        const { key } = await createApiKey(ctx, { kind: "user", id: user.id, accountId: user.account_id, label: user.email, name: user.name, role: user.role }, arg(args, "label") ?? "CLI");
        console.log(key);
        return 0;
      }
      case "backup": {
        const dest = args[0];
        if (!dest) throw new Error("backup needs a destination directory");
        const out = resolve(dest);
        if (existsSync(join(out, "keys"))) throw new Error(`${out} already contains a backup`);
        mkdirSync(out, { recursive: true });
        if (ctx.dialect === "sqlite") {
          await backupSqlite(ctx.config.databaseUrl, join(out, "signed.db"));
        } else {
          console.log("PostgreSQL: back up the database with pg_dump. Copying keys and files only.");
        }
        cpSync(join(ctx.config.dataDir, "keys"), join(out, "keys"), { recursive: true });
        if (ctx.config.s3) console.log(`Files are stored in S3 (${ctx.storage.location}). Back them up from the bucket.`);
        else if (existsSync(ctx.config.storagePath)) cpSync(ctx.config.storagePath, join(out, "files"), { recursive: true });
        const account = await getAccount(ctx).catch(() => null);
        writeFileSync(join(out, "backup.json"), JSON.stringify({ created_at: new Date().toISOString(), account: account?.name ?? null, database: ctx.dialect, key_id: ctx.keys.info.kid }, null, 2));
        console.log(`Backup written to ${out}`);
        return 0;
      }
      case "test-email": {
        const to = args[0];
        if (!to) throw new Error("test-email needs an address");
        if (!ctx.mailer.smtp) throw new Error("No SMTP server is set. Set SMTP_HOST and the other SMTP_* environment variables.");
        console.log(`Connecting to ${ctx.mailer.smtp.host}:${ctx.mailer.smtp.port}${ctx.mailer.smtp.secure ? " (TLS)" : ""}…`);
        try {
          await ctx.mailer.verify();
        } catch (e) {
          const msg = (e as Error).message;
          const blocked = /timeout|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH/i.test(msg);
          throw new Error(blocked
            ? `Could not reach ${ctx.mailer.smtp.host}:${ctx.mailer.smtp.port} (${msg}). Your server's host may block this port: try your provider's other port (such as 2525 or 2587), or ask the host to unblock SMTP.`
            : `SMTP error from ${ctx.mailer.smtp.host}: ${msg}`);
        }
        const t = renderEmail({ account: (await getAccount(ctx).catch(() => null))?.name ?? "Signed.md", branding: ctx.config.branding, hasLogo: false, icon: "check", headline: "SMTP works. Signed.md can send email.", paragraphs: ["This is a test email from the Signed.md command line."] });
        await ctx.mailer.send({ to, subject: "Signed.md test email", text: t.text, html: t.html, attachments: brandAttachment(ctx) });
        console.log(`Test email sent to ${to} through ${ctx.mailer.smtp.host}.`);
        return 0;
      }
      case "reset-password": {
        const email = args[0];
        if (!email) throw new Error("reset-password needs the person's email");
        console.log(await passwordResetLink(ctx, email));
        console.error("Give this link to the person directly. It works once and expires in 1 hour.");
        return 0;
      }
      // The hosted service's review of first sends (REVIEW_SENDS). Not in the help on purpose.
      case "review": {
        const [sub, id, ...rest] = args;
        if (sub === "list") {
          console.log(JSON.stringify(await listHeld(ctx)));
          return 0;
        }
        if ((sub === "release" || sub === "reject") && id) {
          if (sub === "release") await releaseHeld(ctx, id);
          else await rejectHeld(ctx, id, rest.join(" "));
          console.log(sub === "release" ? `Released ${id}.` : `Rejected ${id}.`);
          return 0;
        }
        throw new Error("review needs: list, release <document id>, or reject <document id> [reason]");
      }
      default:
        throw new Error(`Unknown command '${cmd}'. Run with --help.`);
    }
  } finally {
    await ctx.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error((e as Error).message);
    process.exit(1);
  },
);
