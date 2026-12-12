/**
 * RFC 6749 token endpoint, public client + PKCE. Trades an approval code for an
 * access token (one hour) and a refresh token (thirty days), and a refresh
 * token for a new pair. Every trade re-checks that the person is still active
 * and still has office permissions.
 */
import { allowed, connectorEnabled, json, notFound } from "@/lib/connector";
import { pkceChallenge, readToken, signToken, spendCode } from "@/lib/connector-token";
import { activeGrant } from "@/lib/connector-grants";

export const dynamic = "force-dynamic";

const ACCESS_TTL = 3600;
const REFRESH_TTL = 30 * 24 * 3600;

function oauthError(error: string, description: string, status = 400): Response {
  return json({ error, error_description: description }, status);
}

async function pair(sub: string, tenant: string, cid: string, g: string): Promise<Response> {
  const access = await signToken("access", { sub, t: tenant, g }, ACCESS_TTL);
  const refresh = await signToken("refresh", { sub, t: tenant, cid, g }, REFRESH_TTL);
  return json({
    access_token: access,
    token_type: "Bearer",
    expires_in: ACCESS_TTL,
    refresh_token: refresh,
    scope: "erp",
  });
}

export async function POST(req: Request) {
  if (!connectorEnabled()) return notFound();
  const raw = await req.text();
  const ct = req.headers.get("content-type") || "";
  const f: Record<string, string> = ct.includes("application/json")
    ? (() => {
        try {
          return JSON.parse(raw);
        } catch {
          return {};
        }
      })()
    : Object.fromEntries(new URLSearchParams(raw));
  const grant = f.grant_type;

  if (grant === "authorization_code") {
    const code = await readToken<{
      sub: string;
      t: string;
      cid: string;
      ru: string;
      cc: string;
      g: string;
    }>("code", f.code);
    if (!code) return oauthError("invalid_grant", "Code invalid or expired");
    if (f.client_id && f.client_id !== code.cid)
      return oauthError("invalid_grant", "Client mismatch");
    if (f.redirect_uri && f.redirect_uri !== code.ru)
      return oauthError("invalid_grant", "redirect_uri mismatch");
    if (!f.code_verifier || (await pkceChallenge(f.code_verifier)) !== code.cc)
      return oauthError("invalid_grant", "PKCE verification failed");
    if (!spendCode(f.code!, code.exp)) return oauthError("invalid_grant", "Code already used");
    if (!(await allowed(code.t, code.sub, code.iat)))
      return oauthError("invalid_grant", "Account not allowed");
    if (typeof code.g !== "string" || !(await activeGrant(code.t, code.g)))
      return oauthError("invalid_grant", "Connection no longer active");
    return pair(code.sub, code.t, code.cid, code.g);
  }

  if (grant === "refresh_token") {
    const r = await readToken<{ sub: string; t: string; cid: string; g: string }>(
      "refresh",
      f.refresh_token,
    );
    if (!r) return oauthError("invalid_grant", "Refresh token invalid or expired");
    if (f.client_id && f.client_id !== r.cid) return oauthError("invalid_grant", "Client mismatch");
    if (!(await allowed(r.t, r.sub, r.iat)))
      return oauthError("invalid_grant", "Account not allowed");
    // A disconnected connection cannot be refreshed back to life.
    if (typeof r.g !== "string" || !(await activeGrant(r.t, r.g)))
      return oauthError("invalid_grant", "Connection no longer active");
    return pair(r.sub, r.t, r.cid, r.g);
  }

  return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token");
}
