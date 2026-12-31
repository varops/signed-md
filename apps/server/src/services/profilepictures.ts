import { SignedError } from "@signed-md/core";
import type { Actor, Ctx } from "../context.ts";
import { sha256 } from "../crypto.ts";
import { recordAudit } from "./audit.ts";
import { sniffImage } from "./branding.ts";

/**
 * Profile pictures people upload in Settings, for when unavatar or Gravatar has none. They are
 * served to signed-in people at /avatars/<user id> and sent inside emails (as inline images), so
 * no outside service sees them. An uploaded picture comes before the avatar provider, and shows
 * even when the account's avatar lookups are off, because nothing is shared.
 */

const MAX_BYTES = 300_000;

/** Pictures by lowercased email, per app, read from the database at most every 30 seconds (and at once after a change here). */
type Cache = { at: number; byEmail: Map<string, { id: string; sha256: string; path: string }> };
const caches = new WeakMap<Ctx, Cache>();
const TTL_MS = 30_000;
const cacheOf = (ctx: Ctx): Cache => {
  let c = caches.get(ctx);
  if (!c) caches.set(ctx, (c = { at: 0, byEmail: new Map() }));
  return c;
};

export async function refreshProfilePictures(ctx: Ctx, force = false): Promise<void> {
  const cache = cacheOf(ctx);
  if (!force && Date.now() - cache.at < TTL_MS) return;
  const rows = await ctx.db.selectFrom("users").select(["id", "email", "avatar_path", "avatar_sha256"]).where("avatar_path", "is not", null).execute();
  cache.byEmail = new Map(rows.map((r) => [r.email.toLowerCase(), { id: r.id, sha256: r.avatar_sha256 ?? "", path: r.avatar_path! }]));
  cache.at = Date.now();
}

/** The picture's URL in this app, or null. Needs refreshProfilePictures first (the admin app does it per request). */
export function profilePictureUrl(ctx: Ctx, email: string | null | undefined): string | null {
  const p = email ? cacheOf(ctx).byEmail.get(email.trim().toLowerCase()) : undefined;
  return p ? `/avatars/${p.id}?v=${p.sha256.slice(0, 8)}` : null;
}

/** The picture's bytes for an email, for inline images in emails. */
export async function readProfilePictureByEmail(ctx: Ctx, email: string | null | undefined): Promise<{ data: Buffer; contentType: string; sha256: string } | null> {
  await refreshProfilePictures(ctx);
  const p = email ? cacheOf(ctx).byEmail.get(email.trim().toLowerCase()) : undefined;
  if (!p) return null;
  const data = await ctx.storage.read(p.path).catch(() => null);
  return data ? { data, contentType: p.path.endsWith(".png") ? "image/png" : "image/jpeg", sha256: p.sha256 } : null;
}

export async function readProfilePicture(ctx: Ctx, userId: string): Promise<{ data: Buffer; contentType: string } | null> {
  const u = await ctx.db.selectFrom("users").select(["avatar_path"]).where("id", "=", userId).executeTakeFirst();
  if (!u?.avatar_path) return null;
  const data = await ctx.storage.read(u.avatar_path).catch(() => null);
  return data ? { data, contentType: u.avatar_path.endsWith(".png") ? "image/png" : "image/jpeg" } : null;
}

export async function setProfilePicture(ctx: Ctx, actor: Actor & { kind: "user" }, bytes: Uint8Array): Promise<void> {
  if (bytes.length === 0) throw new SignedError("INVALID_REQUEST", "Choose a picture to upload");
  if (bytes.length > MAX_BYTES) throw new SignedError("INVALID_REQUEST", "The picture must be at most 300 KB");
  const type = sniffImage(bytes);
  if (!type) throw new SignedError("INVALID_REQUEST", "The picture must be a PNG or JPEG image");
  const hash = sha256(bytes);
  // Each picture gets its own file. Old files are kept, never deleted.
  const path = `avatars/${actor.id}-${hash.slice(0, 16)}.${type === "image/png" ? "png" : "jpg"}`;
  await ctx.storage.write(path, bytes);
  await ctx.db.updateTable("users").set({ avatar_path: path, avatar_sha256: hash }).where("id", "=", actor.id).execute();
  await recordAudit(ctx.db, actor, "profile.picture_changed", {});
  await refreshProfilePictures(ctx, true);
}

export async function removeProfilePicture(ctx: Ctx, actor: Actor & { kind: "user" }): Promise<void> {
  await ctx.db.updateTable("users").set({ avatar_path: null, avatar_sha256: null }).where("id", "=", actor.id).execute();
  await recordAudit(ctx.db, actor, "profile.picture_removed", {});
  await refreshProfilePictures(ctx, true);
}
