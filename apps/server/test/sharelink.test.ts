import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { createDocument, previewDocument, sendDocument } from "../src/services/documents.ts";
import { listEvents } from "../src/services/events.ts";
import { shareId } from "../src/services/signing.ts";
import { drainJobs } from "../src/worker.ts";
import { testContext } from "./helpers.ts";

function mailsTo(dataDir: string, email: string): { to: string; subject: string; text: string }[] {
  const dir = join(dataDir, "outbox");
  return readdirSync(dir).sort().map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as { to: string; subject: string; text: string }).filter((m) => m.to === email);
}

describe("share link (/sign/<id>)", async () => {
  const { ctx, user, dataDir } = await testContext({ SIGNING_URL: "https://sign.example.com" });
  afterAll(() => ctx.close());
  const app = createApp(ctx);
  const on = (path: string, init: RequestInit = {}) => app.request(`https://sign.example.com${path}`, { ...init, headers: { host: "sign.example.com", ...init.headers } });
  const ask = (id: string, email: string, ip = "203.0.113.1") =>
    on(`/sign/${id}`, { method: "POST", body: new URLSearchParams({ email }), headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip } });

  const doc = await createDocument(ctx, user, {
    title: "Secret merger NDA",
    content: "# NDA\n\n{{a.signature:signature}}\n\n{{b.signature:signature}}",
    signers: [
      { key: "a", name: "Ada Client", email: "ada@client.example", order: 1 },
      { key: "b", name: "Bo Later", email: "bo@client.example", order: 2 },
    ],
  });
  const id = shareId(doc.id);

  it("shows who sent it, never the title, and only for sent documents", async () => {
    expect((await on(`/sign/${id}`)).status).toBe(404); // still a draft
    await sendDocument(ctx, user, doc.id, { approved_revision: (await previewDocument(ctx, user, doc.id)).revision });
    await drainJobs(ctx);
    const page = await on(`/sign/${id}`);
    expect(page.status).toBe(200);
    const body = await page.text();
    expect(body).toContain("sent you a document to review and sign");
    expect(body).not.toContain("Secret merger");
    expect((await on("/sign/nope")).status).toBe(404);
  });

  it("sends the signer's existing link again and names the subject to look for", async () => {
    const before = mailsTo(dataDir, "ada@client.example");
    const res = await ask(id, "ADA@client.example");
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Check your email");
    expect(body).toContain("Secret merger NDA – ready for your signature");
    expect(body).toContain("Not spam");
    await drainJobs(ctx);
    const after = mailsTo(dataDir, "ada@client.example");
    expect(after).toHaveLength(before.length + 1);
    expect(after.at(-1)!.subject).toBe("Secret merger NDA – ready for your signature");
    // The same link as before: a stranger can't replace a working link.
    const link = (m: { text: string }) => /\/s\/([A-Za-z0-9_-]+)/.exec(m.text)![1];
    expect(link(after.at(-1)!)).toBe(link(before.at(-1)!));
    expect((await listEvents(ctx.db, doc.id)).some((e) => e.type === "signer.link_requested")).toBe(true);

    // A second request right away is answered the same but sends nothing more.
    expect((await (await ask(id, "ada@client.example")).text())).toContain("Check your email");
    await drainJobs(ctx);
    expect(mailsTo(dataDir, "ada@client.example")).toHaveLength(after.length);
  });

  it("says so for unknown emails and for signers whose turn hasn't come", async () => {
    const unknown = await ask(id, "eve@elsewhere.example", "203.0.113.2");
    expect(unknown.status).toBe(422);
    const text = await unknown.text();
    expect(text).toContain("find a document for you");
    expect(text).not.toContain("Secret merger");
    expect(await (await ask(id, "bo@client.example", "203.0.113.2")).text()).toContain("Not your turn yet");
    expect(mailsTo(dataDir, "eve@elsewhere.example")).toHaveLength(0);
  });

  it("limits how often one visitor can try", async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await ask(id, `guess${i}@elsewhere.example`, "203.0.113.9")).status;
    expect(last).toBe(429);
  });
});
