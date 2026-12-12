/**
 * «Conexiones con Claude», for the panel in Configuración › Empresa.
 *
 *   GET  → { enabled, url, keyHeader, admin, grants: [...] }
 *   POST { action: "createKey", label } → { key, grant }   (key shown ONCE)
 *   POST { action: "revoke", id }       → { grant }
 *
 * Behind the normal session (this is under /api, so the middleware already
 * refused anyone signed out). Everyone sees and disconnects their own
 * connections; an administrator sees and disconnects everyone's. Creating a key
 * needs the same office rights the connector itself needs.
 */
import { guarded, json } from "@/lib/api";
import { tenantFor } from "@/lib/access";
import { requireUser } from "@/lib/session";
import { FactoryError } from "@repo/kernel";
import { MCP_PATH, allowed, connectorAdmin, connectorEnabled, origin } from "@/lib/connector";
import { createKeyGrant, listGrants, publicGrant, revokeGrant } from "@/lib/connector-grants";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant: param } = await ctx.params;
  return guarded(async () => {
    const user = await requireUser(req);
    const tenant = await tenantFor(req, param);
    if (!connectorEnabled()) return json({ enabled: false });
    const admin = await connectorAdmin(tenant, user);
    const grants = (await listGrants(tenant))
      .filter((g) => admin || g.user === user)
      .map(publicGrant)
      .reverse();
    return json({
      enabled: true,
      url: origin(req) + MCP_PATH,
      keyHeader: "X-Canei-Key",
      me: user,
      admin,
      canCreate: await allowed(tenant, user, Math.floor(Date.now() / 1000)),
      grants,
    });
  });
}

export async function POST(req: Request, ctx: { params: Promise<{ tenant: string }> }) {
  const { tenant: param } = await ctx.params;
  return guarded(async () => {
    const user = await requireUser(req);
    const tenant = await tenantFor(req, param);
    if (!connectorEnabled())
      throw new FactoryError("NOT_FOUND", "The Claude connector is not enabled here.");
    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      throw new FactoryError("BAD_REQUEST", "Body must be JSON.");
    }
    if (body.action === "createKey") {
      if (!(await allowed(tenant, user, Math.floor(Date.now() / 1000))))
        throw new FactoryError("FORBIDDEN", "Your account cannot connect Claude to the ERP.");
      const { grant, key } = await createKeyGrant(tenant, user, String(body.label || ""));
      return json({ key, grant: publicGrant(grant) }, 201);
    }
    if (body.action === "revoke") {
      const id = String(body.id || "");
      const admin = await connectorAdmin(tenant, user);
      const mine = (await listGrants(tenant)).find((g) => g.id === id);
      if (!mine) throw new FactoryError("NOT_FOUND", "No such connection.");
      if (!admin && mine.user !== user)
        throw new FactoryError("FORBIDDEN", "You can only disconnect your own connections.");
      const g = await revokeGrant(tenant, id, user);
      return json({ grant: publicGrant(g!) });
    }
    throw new FactoryError("BAD_REQUEST", "Unknown action.");
  });
}
