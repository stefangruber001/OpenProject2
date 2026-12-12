/**
 * The connector's connections, stored.
 *
 * Session 1 signed everything and stored nothing, which proved the sign-in but
 * left two things impossible: seeing who has connected Claude, and cutting one
 * connection off without disabling the person's whole account. So each «Permitir»
 * and each personal key becomes a GRANT, kept in the company's
 * `connector-grants` document, and every token carries the id of the grant it
 * came from. The connector looks the grant up on every call: «Desconectar»
 * takes effect on the next request, not when a token happens to expire.
 *
 * TWO KINDS, ONE LIST:
 *   · `oauth` — the «Conectar / Permitir» route Claude offers by itself.
 *   · `key`   — Stefan's route: a personal key generated here and pasted into
 *     Claude's «Add extra header». Shown ONCE; only its SHA-256 is stored, so
 *     the document — which reaches backups — cannot be used to connect.
 */
import { b64url } from "./connector-token";

export type GrantKind = "oauth" | "key";

export interface Grant {
  id: string;
  kind: GrantKind;
  /** The ERP identity it acts as. */
  user: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedBy?: string;
  /** `key` only: SHA-256 of the key, base64url, and its last four characters. */
  keyHash?: string;
  keyHint?: string;
}

interface GrantsDoc {
  grants: Grant[];
}

/** The prefix a personal key starts with, so it is recognisable on sight. */
export const KEY_PREFIX = "ck_";

/** How often a call may rewrite «last used»: not on every request. */
const TOUCH_EVERY_MS = 5 * 60 * 1000;

async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return b64url(new Uint8Array(d));
}

function randomId(prefix: string, bytes = 9): string {
  return prefix + b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function load(tenant: string): Promise<GrantsDoc> {
  const { loadConnectorGrants } = await import("./erp-runtime");
  const doc = (await loadConnectorGrants(tenant)) as GrantsDoc | null;
  return { grants: Array.isArray(doc?.grants) ? doc!.grants : [] };
}

async function save(tenant: string, doc: GrantsDoc, user: string): Promise<void> {
  const { saveConnectorGrants } = await import("./erp-runtime");
  await saveConnectorGrants(tenant, doc as unknown as Record<string, unknown>, user);
}

export async function listGrants(tenant: string): Promise<Grant[]> {
  return (await load(tenant)).grants;
}

/** A new «Permitir». */
export async function createOauthGrant(
  tenant: string,
  user: string,
  label: string,
): Promise<Grant> {
  const doc = await load(tenant);
  const g: Grant = {
    id: randomId("cg_"),
    kind: "oauth",
    user,
    label: label.slice(0, 80) || "Claude",
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revokedAt: null,
  };
  doc.grants.push(g);
  await save(tenant, doc, user);
  return g;
}

/** A new personal key. The key itself is returned once and never stored. */
export async function createKeyGrant(
  tenant: string,
  user: string,
  label: string,
): Promise<{ grant: Grant; key: string }> {
  const key = KEY_PREFIX + b64url(crypto.getRandomValues(new Uint8Array(32)));
  const doc = await load(tenant);
  const g: Grant = {
    id: randomId("cg_"),
    kind: "key",
    user,
    label: label.slice(0, 80) || "Clave personal",
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revokedAt: null,
    keyHash: await sha256(key),
    keyHint: key.slice(-4),
  };
  doc.grants.push(g);
  await save(tenant, doc, user);
  return { grant: g, key };
}

/** Disconnect. Kept in the list, marked, so the history says who and when. */
export async function revokeGrant(tenant: string, id: string, by: string): Promise<Grant | null> {
  const doc = await load(tenant);
  const g = doc.grants.find((x) => x.id === id);
  if (!g) return null;
  if (!g.revokedAt) {
    g.revokedAt = new Date().toISOString();
    g.revokedBy = by;
    await save(tenant, doc, by);
  }
  return g;
}

/** The live grant with this id, or null. */
export async function activeGrant(tenant: string, id: string): Promise<Grant | null> {
  const g = (await load(tenant)).grants.find((x) => x.id === id);
  return g && !g.revokedAt ? g : null;
}

/** The live key grant this key belongs to, or null. */
export async function grantForKey(tenant: string, key: string): Promise<Grant | null> {
  if (!key.startsWith(KEY_PREFIX)) return null;
  const h = await sha256(key);
  const g = (await load(tenant)).grants.find((x) => x.kind === "key" && x.keyHash === h);
  return g && !g.revokedAt ? g : null;
}

/** Record a use, at most every few minutes. Never fails the call it serves. */
export async function touchGrant(tenant: string, id: string): Promise<void> {
  try {
    const doc = await load(tenant);
    const g = doc.grants.find((x) => x.id === id);
    if (!g) return;
    const last = g.lastUsedAt ? Date.parse(g.lastUsedAt) : 0;
    if (Date.now() - last < TOUCH_EVERY_MS) return;
    g.lastUsedAt = new Date().toISOString();
    await save(tenant, doc, g.user);
  } catch {
    /* a missed «last used» is not worth refusing the request for */
  }
}

/** What a screen may see of a grant: never the hash. */
export function publicGrant(g: Grant) {
  return {
    id: g.id,
    kind: g.kind,
    user: g.user,
    label: g.label,
    createdAt: g.createdAt,
    lastUsedAt: g.lastUsedAt,
    revokedAt: g.revokedAt,
    keyHint: g.keyHint || null,
  };
}
