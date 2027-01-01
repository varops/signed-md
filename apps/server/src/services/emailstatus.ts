import type { Ctx } from "../context.ts";

/** An email for a document that the mail server refused, still retrying or given up on. */
export interface EmailFailure {
  kind: string;
  /** The signer it was for, by key; null for emails to the owner. */
  signer_key: string | null;
  /** The first line of the last error, e.g. "Invalid login: 535 Authentication failed". */
  error: string;
  /** True once every attempt failed; false while retries are still due. */
  gave_up: boolean;
  queued_at: string;
}

/**
 * Emails for this document whose latest attempt failed. Only the newest email per signer (or per kind, for
 * emails to the owner) counts, so a resend that went through clears an older failure. Read from the job queue:
 * delivery problems are operational, so they never enter the evidence log.
 */
export async function emailFailures(ctx: Ctx, documentId: string): Promise<EmailFailure[]> {
  const rows = await ctx.db
    .selectFrom("jobs")
    .select(["payload", "status", "last_error", "created_at"])
    .where("type", "=", "email")
    .where("payload", "like", `%"document_id":"${documentId.replace(/[^A-Za-z0-9_-]/g, "")}"%`)
    .orderBy("created_at", "desc")
    .execute();
  const keys = new Map((await ctx.db.selectFrom("signers").select(["id", "key"]).where("document_id", "=", documentId).execute()).map((x) => [x.id, x.key]));
  const seen = new Set<string>();
  const failures: EmailFailure[] = [];
  for (const r of rows) {
    const p = JSON.parse(r.payload) as { kind?: string; document_id?: string; signer_id?: string };
    if (p.document_id !== documentId) continue;
    const key = p.signer_id ? `s:${p.signer_id}` : `k:${p.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!r.last_error || r.status === "done") continue;
    failures.push({
      kind: p.kind ?? "email",
      signer_key: p.signer_id ? (keys.get(p.signer_id) ?? null) : null,
      error: firstLine(r.last_error),
      gave_up: r.status === "failed",
      queued_at: r.created_at,
    });
  }
  return failures;
}

function firstLine(error: string): string {
  return (error.split("\n")[0] ?? error).replace(/^Error:\s*/, "").slice(0, 300);
}
