/**
 * RFC 9728 — what an MCP client reads first: "this resource is protected, and
 * here is who signs you in for it". Served at the bare path and at the
 * path-suffixed form some clients ask for (`…/oauth-protected-resource/api/mcp`).
 */
import { MCP_PATH, connectorEnabled, json, notFound, origin } from "@/lib/connector";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  if (!connectorEnabled()) return notFound();
  const o = origin(req);
  return json({
    resource: o + MCP_PATH,
    authorization_servers: [o],
    bearer_methods_supported: ["header"],
    scopes_supported: ["erp"],
    resource_name: "Canei ERP",
  });
}
