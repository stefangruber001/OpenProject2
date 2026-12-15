/**
 * The approval page: «¿Permitir que Claude acceda al ERP como tú?»
 *
 * NOT under /api on purpose. The middleware sends an unsigned visitor of a page
 * to /login?next=… and brings them back here; under /api it would answer a bare
 * 401 and the person would be stuck on a JSON error in the middle of Claude's
 * sign-in. So by the time this runs the person is signed in, and the only
 * questions left are whether their role may use the connector and whether they
 * say yes.
 *
 * The POST is the yes. It needs the session cookie, which SameSite=Lax keeps
 * off a cross-site form, so another page cannot approve on someone's behalf.
 */
import { SESSION_COOKIE, readSession } from "@/lib/session-token";
import {
  allowed,
  connectorEnabled,
  connectorTenant,
  notFound,
  redirectAllowed,
} from "@/lib/connector";
import { readToken, signToken } from "@/lib/connector-token";
import { isDevEnvironment } from "@/lib/environment";

export const dynamic = "force-dynamic";

const CODE_TTL = 300;

function esc(s: string): string {
  return s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

function page(title: string, body: string, status = 200): Response {
  return new Response(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:520px;margin:48px auto;padding:0 16px;color:#1d2a20}h1{font-size:20px}
.box{border:1px solid #d6dccf;padding:18px;background:#fff}button{font:inherit;padding:8px 16px;margin-right:8px;cursor:pointer}
.yes{background:#3d6b45;color:#fff;border:0}.no{background:#fff;border:1px solid #999}small{color:#666}</style></head>
<body><h1>${esc(title)}</h1><div class="box">${body}</div></body></html>`,
    {
      status,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store, private" },
    },
  );
}

function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name)
      return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

interface Ask {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
  clientName: string;
}

/** Validate the request's parameters; a string is the reason it was refused. */
async function readAsk(p: URLSearchParams): Promise<Ask | string> {
  if (p.get("response_type") !== "code") return "response_type debe ser «code».";
  const clientId = p.get("client_id") || "";
  const client = await readToken<{ r: string[]; n: string }>("client", clientId);
  if (!client || !Array.isArray(client.r)) return "Cliente desconocido.";
  const redirectUri = p.get("redirect_uri") || "";
  if (!client.r.includes(redirectUri) || !redirectAllowed(redirectUri))
    return "Dirección de vuelta no registrada.";
  const challenge = p.get("code_challenge") || "";
  if (!challenge || (p.get("code_challenge_method") || "") !== "S256") return "Falta PKCE (S256).";
  return {
    clientId,
    redirectUri,
    challenge,
    state: p.get("state") || "",
    clientName: client.n || "Claude",
  };
}

async function who(req: Request): Promise<{ email: string; tenant: string; iat: number } | null> {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret) return null;
  const claims = await readSession(
    readCookie(req.headers.get("cookie"), SESSION_COOKIE),
    secret,
    Math.floor(Date.now() / 1000),
  );
  if (!claims) return null;
  // A shared-password session is only accepted where `allowed` accepts it:
  // dev. Everywhere else the connector needs a named account.
  if (claims.role !== "staff" && !(claims.role === "shared" && isDevEnvironment())) return null;
  return { email: claims.sub, tenant: connectorTenant(), iat: claims.iat };
}

function back(ask: Ask, params: Record<string, string>): Response {
  const u = new URL(ask.redirectUri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  if (ask.state) u.searchParams.set("state", ask.state);
  return new Response(null, {
    status: 302,
    headers: { location: u.toString(), "cache-control": "no-store" },
  });
}

export async function GET(req: Request) {
  if (!connectorEnabled()) return notFound();
  const params = new URL(req.url).searchParams;
  const ask = await readAsk(params);
  if (typeof ask === "string") return page("No se puede conectar", `<p>${esc(ask)}</p>`, 400);
  const me = await who(req);
  if (!me)
    return page(
      "Hace falta tu usuario del ERP",
      "<p>Para conectar Claude hay que haber entrado en el ERP con tu usuario (email y contraseña), no con la contraseña compartida. Entra así en este mismo navegador y vuelve a pulsar «Conectar» en Claude.</p>",
      401,
    );
  if (!(await allowed(me.tenant, me.email, me.iat)))
    return page(
      "Sin permiso",
      `<p>La cuenta ${esc(me.email)} no tiene permiso de oficina en el ERP.</p>`,
      403,
    );
  const hidden = [...params.entries()]
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("");
  return page(
    "Conectar Claude con el ERP",
    `<p><b>${esc(ask.clientName)}</b> quiere acceder al ERP como <b>${esc(me.email)}</b>.</p>
     <p>Podrá ver los documentos pendientes, consultar obras, partidas y gastos generales, buscar y dar de alta proveedores y registrar y asignar facturas de proveedor, siempre después de que tú confirmes los datos en el chat. No puede borrar ni modificar lo ya registrado. <small>Puedes desconectarlo cuando quieras en Configuración › Empresa › Conexiones con Claude.</small></p>
     <form method="post">${hidden}<button class="yes" name="decision" value="allow">Permitir</button><button class="no" name="decision" value="deny">Cancelar</button></form>`,
  );
}

export async function POST(req: Request) {
  if (!connectorEnabled()) return notFound();
  const form = new URLSearchParams(await req.text());
  const ask = await readAsk(form);
  if (typeof ask === "string") return page("No se puede conectar", `<p>${esc(ask)}</p>`, 400);
  if (form.get("decision") !== "allow") return back(ask, { error: "access_denied" });
  const me = await who(req);
  if (!me || !(await allowed(me.tenant, me.email, me.iat)))
    return back(ask, { error: "access_denied" });
  // The connection exists from the moment the person says yes; the panel in
  // Configuración lists it and «Desconectar» ends it.
  const { createOauthGrant } = await import("@/lib/connector-grants");
  const grant = await createOauthGrant(me.tenant, me.email, ask.clientName);
  const code = await signToken(
    "code",
    {
      sub: me.email,
      t: me.tenant,
      cid: ask.clientId,
      ru: ask.redirectUri,
      cc: ask.challenge,
      g: grant.id,
    },
    CODE_TTL,
  );
  return back(ask, { code });
}
