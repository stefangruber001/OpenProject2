/**
 * RFC 7591 dynamic client registration, without a table: the client id IS the
 * signed list of addresses it may be sent back to. Only Claude's callback and
 * loopback are accepted (see `redirectAllowed`).
 */
import { connectorEnabled, json, notFound, redirectAllowed } from "@/lib/connector";
import { signToken } from "@/lib/connector-token";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!connectorEnabled()) return notFound();
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_client_metadata", error_description: "Body must be JSON" }, 400);
  }
  const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 5 || !uris.every(redirectAllowed))
    return json(
      {
        error: "invalid_redirect_uri",
        error_description: "Only Claude's own callback is accepted",
      },
      400,
    );
  const name = String(body.client_name || "Claude").slice(0, 80);
  const now = Math.floor(Date.now() / 1000);
  const clientId = await signToken("client", { r: uris, n: name }, 0, now);
  return json(
    {
      client_id: clientId,
      client_id_issued_at: now,
      client_name: name,
      redirect_uris: uris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
    201,
  );
}
