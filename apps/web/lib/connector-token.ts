/**
 * The four signed strings the Claude connector's sign-in passes around.
 *
 * A Claude.ai custom connector signs in with OAuth: it registers itself
 * (`client`), sends the person here to approve (`code`), and trades that
 * approval for a short-lived `access` token and a longer `refresh` one. None of
 * them needs a table: each is a payload signed with a key derived from
 * SESSION_SECRET and a PURPOSE, so a code can never be presented as a token or
 * a refresh token as an access one, and rotating SESSION_SECRET ends them all,
 * exactly as it ends every browser session.
 *
 * What a signature cannot give is single use. A code is replayable inside its
 * five minutes, so `spendCode` keeps the ones already traded in memory. One
 * process serves this deployment, which is what makes memory enough here; PKCE
 * is the second lock, since a stolen code is useless without its verifier.
 */

export type TokenPurpose = "client" | "code" | "access" | "refresh";

const enc = new TextEncoder();

export function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64url(s: string): Uint8Array {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function secret(): string {
  const s = process.env.SESSION_SECRET?.trim();
  if (!s) throw new Error("SESSION_SECRET is not set: the connector cannot sign anything");
  return s;
}

async function key(purpose: TokenPurpose): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    enc.encode("connector:" + purpose + ":" + secret()),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** Sign `payload` for `purpose`, valid for `ttlSeconds` (0 = no expiry). */
export async function signToken(
  purpose: TokenPurpose,
  payload: Record<string, unknown>,
  ttlSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  const body = b64url(
    enc.encode(
      JSON.stringify({
        ...payload,
        // A random id, so two approvals in the same second are two codes —
        // otherwise the second would read as «already used».
        jti: b64url(crypto.getRandomValues(new Uint8Array(12))),
        iat: nowSeconds,
        exp: ttlSeconds ? nowSeconds + ttlSeconds : 0,
      }),
    ),
  );
  const sig = await crypto.subtle.sign("HMAC", await key(purpose), enc.encode(body));
  return `${body}.${b64url(new Uint8Array(sig))}`;
}

/** The payload, or null for any failure: bad signature, wrong purpose, expired. */
export async function readToken<T extends Record<string, unknown>>(
  purpose: TokenPurpose,
  token: string | null | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<(T & { iat: number; exp: number }) | null> {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify(
      "HMAC",
      await key(purpose),
      unb64url(sig) as BufferSource,
      enc.encode(body),
    );
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64url(body)));
    if (!p || typeof p !== "object") return null;
    if (typeof p.exp !== "number" || (p.exp !== 0 && p.exp <= nowSeconds)) return null;
    return p;
  } catch {
    return null;
  }
}

/** PKCE S256: base64url(sha256(verifier)). */
export async function pkceChallenge(verifier: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(verifier));
  return b64url(new Uint8Array(d));
}

const spent = new Map<string, number>();

/**
 * True the first time a code is traded, false every time after. Entries are
 * dropped once their code would have expired anyway.
 */
export function spendCode(
  code: string,
  expSeconds: number,
  nowSeconds = Date.now() / 1000,
): boolean {
  for (const [k, exp] of spent) if (exp <= nowSeconds) spent.delete(k);
  if (spent.has(code)) return false;
  spent.set(code, expSeconds);
  return true;
}
