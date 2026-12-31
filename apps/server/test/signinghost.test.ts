import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createDocument, previewDocument, sendDocument } from "../src/services/documents.ts";
import { drainJobs } from "../src/worker.ts";
import { testContext } from "./helpers.ts";

function mailTo(dataDir: string, email: string): { to: string; from: string; text: string } {
  const dir = join(dataDir, "outbox");
  const mails = readdirSync(dir).sort().map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as { to: string; from: string; text: string });
  return mails.filter((m) => m.to === email).at(-1)!;
}

describe("separate signing host", async () => {
  const { ctx, user, dataDir } = await testContext({
    PUBLIC_URL: "https://sign-admin.example.com",
    SIGNING_URL: "https://sign.example.com",
    SIGNING_REDIRECT_URL: "https://example.com",
  });
  afterAll(() => ctx.close());
  const app = createApp(ctx);
  const on = (host: string, path: string, init: RequestInit = {}) => app.request(`https://${host}${path}`, { ...init, headers: { host, ...init.headers } });

  it("sends signing links on the signing host and never names the admin host", async () => {
    const doc = await createDocument(ctx, user, {
      title: "NDA",
      content: "# NDA\n\nSignature: {{a.signature:signature}}",
      signers: [{ key: "a", name: "Ada Client", email: "ada@client.example", order: 1 }],
    });
    const { revision } = await previewDocument(ctx, user, doc.id);
    await sendDocument(ctx, user, doc.id, { approved_revision: revision });
    await drainJobs(ctx);
    const mail = mailTo(dataDir, "ada@client.example");
    expect(mail.text).toMatch(/https:\/\/sign\.example\.com\/s\/[A-Za-z0-9_-]+/);
    expect(mail.text).not.toContain("sign-admin");
    const token = /\/s\/([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;

    const page = await on("sign.example.com", `/s/${token}`);
    expect(page.status).toBe(200);
    expect(await page.text()).not.toContain("sign-admin");
    expect((await on("sign.example.com", `/s/${token}/review.pdf`)).status).toBe(200);
  });

  it("redirects everything else on the signing host, including unknown signing links", async () => {
    for (const path of ["/", "/login", "/documents", "/setup", "/agentic", "/v1/documents", "/mcp", "/openapi.json", "/skill.md", "/s/not-a-real-token", "/s/x/other"]) {
      const res = await on("sign.example.com", path);
      expect(res.status, path).toBe(302);
      expect(res.headers.get("location"), path).toBe("https://example.com");
    }
    expect((await on("sign.example.com", "/s/x/start", { method: "POST" })).status).toBe(302);
  });

  it("still serves what signing pages load on the signing host", async () => {
    for (const path of ["/health", "/.well-known/signed-md-keys.json", "/assets/icon.svg", "/apple-touch-icon.png"]) {
      expect((await on("sign.example.com", path)).status, path).toBe(200);
    }
  });

  it("serves the admin app on PUBLIC_URL's host", async () => {
    const res = await on("sign-admin.example.com", "/login");
    expect(res.status).toBe(200);
    expect((await on("sign-admin.example.com", "/v1/documents")).status).toBe(401);
  });
});

describe("signing host settings", () => {
  it("answers 404 on the signing host without SIGNING_REDIRECT_URL", async () => {
    const { ctx } = await testContext({ PUBLIC_URL: "https://admin.example.com", SIGNING_URL: "https://sign.example.com" });
    try {
      const res = await createApp(ctx).request("https://sign.example.com/login", { headers: { host: "sign.example.com" } });
      expect(res.status).toBe(404);
    } finally {
      await ctx.close();
    }
  });

  it("checks the values", () => {
    const base = { PUBLIC_URL: "https://admin.example.com" };
    expect(() => loadConfig({ ...base, SIGNING_URL: "https://sign.example.com/path" })).toThrow(/SIGNING_URL must be an http\(s\) origin/);
    expect(() => loadConfig({ ...base, SIGNING_URL: "https://admin.example.com/" })).not.toThrow();
    expect(() => loadConfig({ ...base, SIGNING_REDIRECT_URL: "https://example.com" })).toThrow(/needs SIGNING_URL/);
    expect(() => loadConfig({ ...base, SIGNING_URL: "https://sign.example.com", SIGNING_REDIRECT_URL: "example.com" })).toThrow(/SIGNING_REDIRECT_URL must be/);
    const c = loadConfig({ ...base, SIGNING_URL: "https://sign.example.com", SMTP_HOST: "smtp.example.com" });
    expect(c.signingUrl).toBe("https://sign.example.com");
    expect(c.smtp!.from).toBe("Signed.md <no-reply@sign.example.com>");
    // Compose passes unset variables as empty strings: those mean "use the default".
    const empty = loadConfig({ ...base, DATA_DIR: "/data", DATABASE_URL: "", SIGNING_URL: "", SIGNING_REDIRECT_URL: "", SMTP_HOST: "smtp.example.com", SMTP_FROM: "", S3_BUCKET: "", BACKUP_DB: "" });
    expect(empty.databaseUrl).toBe("sqlite:///data/signed.db");
    expect(empty.smtp!.from).toBe("Signed.md <no-reply@admin.example.com>");
    expect(empty.separateSigningHost).toBe(false);
    // Without SIGNING_URL, signing links use PUBLIC_URL.
    expect(loadConfig(base).signingUrl).toBe("https://admin.example.com");
    expect(loadConfig(base).separateSigningHost).toBe(false);
  });
});
