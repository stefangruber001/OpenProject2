/** RFC 8414 — where to register, approve and trade codes for tokens. */
import { connectorEnabled, json, notFound, origin } from "@/lib/connector";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!connectorEnabled()) return notFound();
  const o = origin(req);
  return json({
    issuer: o,
    authorization_endpoint: o + "/connector/authorize",
    token_endpoint: o + "/api/connector/token",
    registration_endpoint: o + "/api/connector/register",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["erp"],
  });
}
