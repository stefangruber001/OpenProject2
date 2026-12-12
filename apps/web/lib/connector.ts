/**
 * The ERP as a Claude connector (MCP over HTTP) — SESSION 1, FEASIBILITY ONLY.
 *
 * What this has to prove, and nothing more: that a Claude Pro account can add
 * this server as a custom connector, sign in with a real ERP user, and receive
 * the image of a captured document from a tool. So the tools are READ-ONLY —
 * list the documents waiting to be registered, and show one — and the whole
 * thing answers only in the DEV environment, where the data is invented.
 * Production answers 404 to every connector path until a later session decides
 * otherwise, on the operator's word.
 *
 * Who may use it: a signed-in person whose ERP role carries `erp.write` (the
 * office), the same bar the write commands set. Every call re-checks that the
 * account is still active, so disabling someone ends their connector too.
 */
import { FactoryError } from "@repo/kernel";
import { isDevEnvironment } from "./environment";
import { publicOrigin } from "./public-origin";
import { defaultTenant, sharedAccessEnabled } from "./access";
import { isSharedLabel } from "./session-token";
import { readToken } from "./connector-token";

export const CONNECTOR_PERMISSION = "erp.write";
export const MCP_PATH = "/api/mcp";
export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** Dev only, for now. */
export function connectorEnabled(): boolean {
  return isDevEnvironment();
}

export function notFound(): Response {
  return new Response("Not found", { status: 404 });
}

export function origin(req: Request): string {
  return publicOrigin(req);
}

/**
 * Where a client may be sent back after approving. Claude's own callback, and
 * loopback for testing with an inspector on one's own machine. Anything else
 * is refused at registration, so an approval can never be delivered to a
 * stranger's address.
 */
export function redirectAllowed(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.protocol === "https:" && ["claude.ai", "claude.com"].includes(u.hostname)) return true;
    if (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname)) return true;
    return false;
  } catch {
    return false;
  }
}

export function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, private",
      ...extra,
    },
  });
}

/** The 401 that tells an MCP client where to go and sign in. */
export function challenge(req: Request): Response {
  return json({ error: "invalid_token", error_description: "Sign in through the connector" }, 401, {
    "www-authenticate": `Bearer resource_metadata="${origin(req)}/.well-known/oauth-protected-resource"`,
  });
}

export interface ConnectorUser {
  email: string;
  tenant: string;
}

/** Is this person still someone the connector may act for? */
export async function allowed(tenant: string, email: string, iat: number): Promise<boolean> {
  /* THE SHARED TEST PASSWORD, IN DEV ONLY. Dev is set up with the shared
     link-and-password route and no named accounts, so «your user» does not
     exist there and the feasibility test could not sign in at all. Its data is
     invented and the connector is read-only, so on dev a shared session may
     approve, under the label it already carries (`invitado-xxxx`). Anywhere
     else a shared session is refused: it has no account behind it, and the
     connector acts as a person. */
  if (isSharedLabel(email)) return isDevEnvironment() && sharedAccessEnabled();
  const { sessionStillValid, may } = await import("./user-admin");
  const live = await sessionStillValid(tenant, email, iat).catch(() => false);
  if (!live) return false;
  return may(tenant, email, CONNECTOR_PERMISSION).catch(() => false);
}

/** The person behind a Bearer token, or null. */
export async function bearerUser(req: Request): Promise<ConnectorUser | null> {
  const h = req.headers.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  if (!m) return null;
  const p = await readToken<{ sub: string; t: string }>("access", m[1]);
  if (!p || typeof p.sub !== "string" || typeof p.t !== "string") return null;
  if (!(await allowed(p.t, p.sub, p.iat))) return null;
  return { email: p.sub, tenant: p.t };
}

/** The tenant a connector sign-in is for: the deployment's own company. */
export function connectorTenant(): string {
  return defaultTenant();
}

/* ------------------------------------------------------------------ *
 * The tools
 * ------------------------------------------------------------------ */

interface Capture {
  id: string;
  capturedAt?: string;
  docType?: string;
  imageRef?: string | null;
  billId?: string | null;
  status?: string;
  supplierId?: string | null;
  reference?: string;
  confirmed?: { issuerName?: string; docNumber?: string; totalCents?: number } | null;
}

export const TOOLS = [
  {
    name: "listar_documentos_pendientes",
    title: "Documentos pendientes de registrar",
    description:
      "Lista los documentos subidos al ERP (Documentos) que todavía no se han registrado como factura de proveedor. Devuelve su id, fecha de captura, tipo y lo que ya se sepa del emisor. Sólo lectura.",
    inputSchema: {
      type: "object",
      properties: {
        limite: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Máximo de documentos (25 por defecto)",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "ver_documento",
    title: "Ver un documento",
    description:
      "Devuelve el archivo de un documento pendiente (imagen o PDF) para leerlo. Usa el id que da listar_documentos_pendientes. Sólo lectura.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Id del documento, p. ej. cap_…" } },
      required: ["id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

type Content =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };

function text(t: string): Content {
  return { type: "text", text: t };
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/** Run one tool for `user`. Errors come back as tool errors, in Spanish. */
export async function callTool(
  user: ConnectorUser,
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Content[]; isError?: boolean }> {
  const { loadErp, blobStore } = await import("./erp-runtime");
  const { erp } = await loadErp(user.tenant);
  const state = (
    erp as unknown as { state: { captured?: Capture[]; parties?: { id: string; name: string }[] } }
  ).state;
  const pending = (state.captured || []).filter((c) => !c.billId && c.status !== "discarded");
  const partyName = (id?: string | null) =>
    (id && (state.parties || []).find((p) => p.id === id)?.name) || "";

  if (name === "listar_documentos_pendientes") {
    const n = Math.min(50, Math.max(1, Number(args.limite) || 25));
    const rows = pending
      .slice(-n)
      .reverse()
      .map((c) => ({
        id: c.id,
        capturado: c.capturedAt || "",
        tipo: c.docType || "",
        emisor: partyName(c.supplierId) || c.confirmed?.issuerName || "",
        numero: c.confirmed?.docNumber || c.reference || "",
        tieneArchivo: Boolean(c.imageRef),
      }));
    return {
      content: [
        text(
          rows.length
            ? `${rows.length} de ${pending.length} documentos pendientes:\n` +
                JSON.stringify(rows, null, 2)
            : "No hay documentos pendientes de registrar.",
        ),
      ],
    };
  }

  if (name === "ver_documento") {
    const id = String(args.id || "");
    const c = pending.find((x) => x.id === id);
    if (!c)
      return {
        content: [text(`No hay ningún documento pendiente con id «${id}».`)],
        isError: true,
      };
    if (!c.imageRef)
      return { content: [text("Ese documento no tiene archivo adjunto.")], isError: true };
    const blob = await (await blobStore(user.tenant)).get(c.imageRef);
    if (!blob)
      return {
        content: [text("El archivo de ese documento no está en el servidor.")],
        isError: true,
      };
    const mime = blob.mime || "application/octet-stream";
    const head = text(
      `Documento ${c.id} · ${c.docType || ""} · capturado ${c.capturedAt || ""} · ${mime} · ${blob.size} bytes`,
    );
    if (mime.startsWith("image/")) {
      return { content: [head, { type: "image", data: toBase64(blob.bytes), mimeType: mime }] };
    }
    if (mime === "application/pdf") {
      return {
        content: [
          head,
          {
            type: "resource",
            resource: {
              uri: `erp://documento/${c.id}`,
              mimeType: mime,
              blob: toBase64(blob.bytes),
            },
          },
        ],
      };
    }
    return { content: [head, text("Formato no previsto para la lectura: " + mime)], isError: true };
  }

  throw new FactoryError("BAD_REQUEST", "Unknown tool: " + name);
}
