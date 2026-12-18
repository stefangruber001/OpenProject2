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

/**
 * On in every environment since 14/12/2026 — the operator's decision after
 * the pilot on dev (LEGAL_REVIEW §17). `CONNECTOR_DISABLED=1` on a server is
 * the off switch: every connector path answers 404 again, no deploy needed.
 */
export function connectorEnabled(): boolean {
  return process.env.CONNECTOR_DISABLED !== "1";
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
  const { sessionStillValid, may, findUser } = await import("./user-admin");
  const live = await sessionStillValid(tenant, email, iat).catch(() => false);
  if (!live) return false;
  /* The ERP_USERS bootstrap accounts have no user record and are fully
     trusted everywhere else (see the session route); `may` alone would refuse
     them, and the company's own first account could never connect. */
  const record = await findUser(tenant, email).catch(() => null);
  if (!record) {
    const { accounts } = await import("./auth");
    return accounts().some((a) => a.email.toLowerCase() === email.toLowerCase());
  }
  return may(tenant, email, CONNECTOR_PERMISSION).catch(() => false);
}

/** May this person see and disconnect everyone's connections, not only theirs? */
export async function connectorAdmin(tenant: string, email: string): Promise<boolean> {
  if (isSharedLabel(email)) return isDevEnvironment();
  const { findUser, may } = await import("./user-admin");
  const record = await findUser(tenant, email).catch(() => null);
  if (!record) {
    const { accounts } = await import("./auth");
    return accounts().some((a) => a.email.toLowerCase() === email.toLowerCase());
  }
  return may(tenant, email, "user.manage").catch(() => false);
}

/** The personal key, from either header Claude lets a person set. */
function presentedKey(req: Request): string | null {
  const direct = (req.headers.get("x-canei-key") || "").trim();
  if (direct) return direct;
  const m = /^Bearer\s+(ck_\S+)$/i.exec((req.headers.get("authorization") || "").trim());
  return m ? m[1]! : null;
}

/**
 * The person behind this request, or null — by personal key or by OAuth token.
 * Either way the CONNECTION must still be live (not disconnected) and the
 * person must still be allowed; a token from before connections were stored
 * (session 1) carries no grant and is refused, so it reconnects once.
 */
export async function bearerUser(req: Request): Promise<ConnectorUser | null> {
  const { activeGrant, grantForKey, touchGrant } = await import("./connector-grants");
  const key = presentedKey(req);
  if (key) {
    const tenant = connectorTenant();
    const g = await grantForKey(tenant, key);
    if (!g) return null;
    const iat = Math.floor(Date.parse(g.createdAt) / 1000);
    if (!(await allowed(tenant, g.user, iat))) return null;
    await touchGrant(tenant, g.id);
    return { email: g.user, tenant };
  }
  const h = req.headers.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  if (!m) return null;
  const p = await readToken<{ sub: string; t: string; g?: string }>("access", m[1]);
  if (!p || typeof p.sub !== "string" || typeof p.t !== "string" || typeof p.g !== "string")
    return null;
  if (!(await activeGrant(p.t, p.g))) return null;
  if (!(await allowed(p.t, p.sub, p.iat))) return null;
  await touchGrant(p.t, p.g);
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

/* The words the owner uses for the engine's codes — the same ones the screens
   print (erp.html, OVERHEAD_LABEL / COST_KIND_LABEL). A code the engine stops
   accepting is refused at write time against its own list, not offered here. */
const OVERHEAD_LABEL: Record<string, string> = {
  rent: "Alquiler",
  vehicles: "Vehículos",
  fuel: "Combustible",
  insurance: "Seguros",
  office: "Oficina",
  accountingFirm: "Gestoría",
  marketing: "Marketing",
  financial: "Gastos financieros",
  taxes: "Impuestos",
  fixedAsset: "Inmovilizado",
  renting: "Renting",
  meals: "Comidas y dietas",
  otherOverhead: "Otros gastos generales",
};
const COST_KIND_LABEL: Record<string, string> = {
  material: "Material",
  labour: "Mano de obra",
  subcontract: "Subcontrata",
  other: "Otros",
};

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
  {
    name: "buscar_proveedor",
    title: "Buscar un proveedor",
    description:
      "Busca proveedores en el ERP por NIF (exacto, sin importar guiones ni espacios) o por nombre (contiene). Devuelve id, razón social, NIF, dirección y retención de IRPF de la ficha. Úsalo SIEMPRE antes de crear uno. Sólo lectura.",
    inputSchema: {
      type: "object",
      properties: {
        nif: { type: "string", description: "NIF/CIF del proveedor" },
        nombre: { type: "string", description: "Nombre o parte del nombre" },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "crear_proveedor",
    title: "Crear un proveedor",
    description:
      "Da de alta un proveedor con los datos de su factura. Sólo después de buscar_proveedor sin resultado Y de que el usuario haya confirmado los datos en el chat. Si el NIF ya existe en el ERP, devuelve ese registro en vez de duplicarlo.",
    inputSchema: {
      type: "object",
      properties: {
        razon_social: { type: "string" },
        nif: { type: "string" },
        direccion: { type: "string" },
        codigo_postal: { type: "string" },
        poblacion: { type: "string" },
        provincia: { type: "string" },
        retencion_pct: {
          type: "number",
          description: "Retención IRPF que aplica a sus facturas (0 si ninguna)",
        },
        tipo_retencion: {
          type: "string",
          enum: ["profesional", "alquiler"],
          description: "Sólo si retiene",
        },
        confirmado_por_el_usuario: {
          type: "boolean",
          description: "true sólo si el usuario ha confirmado estos datos",
        },
      },
      required: ["razon_social", "nif", "confirmado_por_el_usuario"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "opciones_de_asignacion",
    title: "Opciones para asignar una factura",
    description:
      "Lo que hace falta para proponer a dónde va un gasto. Sin obra_id: las reglas de la empresa (si exige destino y si exige partida y subpartida), las obras abiertas, las categorías de gastos generales, los tipos de coste y, con proveedor_id, cómo se asignaron sus últimas facturas. Con obra_id: las partidas y subpartidas de esa obra con su coste presupuestado, lo ya gastado y lo que queda. Sólo lectura.",
    inputSchema: {
      type: "object",
      properties: {
        proveedor_id: { type: "string", description: "Para ver su historial de asignaciones" },
        obra_id: { type: "string", description: "Para ver las partidas y subpartidas de una obra" },
        buscar: {
          type: "string",
          description: "Filtra las obras por código, cliente o dirección",
        },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "registrar_factura",
    title: "Registrar una factura de proveedor",
    description:
      "Registra en el ERP la factura que hay en un documento pendiente. Sólo cuando el usuario haya confirmado todos los datos en el chat, incluida la asignación. Importes en euros. «asignacion» dice a dónde va la BASE imponible: vacía = sin asignar (sólo si la empresa no exige destino); una fila con obra_id o gasto_general; o varias filas que repartan la base. Con obra puede llevar partida y subpartida_id (de opciones_de_asignacion); la empresa puede exigirlas. El ERP comprueba que base + IVA − retención = total, que el reparto sume la base, que la subpartida sea de esa obra y partida, y que la factura no esté ya registrada; si algo falla, lo rechaza y dice por qué. Si el documento contiene varias facturas, registra cada una con quedan_mas_facturas_en_el_documento = true salvo la última.",
    inputSchema: {
      type: "object",
      properties: {
        documento_id: { type: "string" },
        proveedor_id: { type: "string" },
        numero: { type: "string", description: "Número fiscal de la factura, tal cual" },
        referencia_proveedor: {
          type: "string",
          description: "Otra referencia del proveedor, si la hay",
        },
        fecha: { type: "string", description: "AAAA-MM-DD" },
        vencimiento: { type: "string", description: "AAAA-MM-DD, si la factura lo indica" },
        base: { type: "number" },
        iva_pct: { type: "number" },
        cuota_iva: { type: "number" },
        retencion_pct: { type: "number" },
        retencion: { type: "number" },
        total: { type: "number" },
        asignacion: {
          type: "array",
          description:
            "A dónde va la base. Cada fila: obra_id O gasto_general; con obra, partida y subpartida_id si se conocen; tipo de coste; importe en euros (puede omitirse si hay una sola fila: toda la base); y una nota corta que diga qué parte de la factura es (obligatoria en la práctica cuando se reparte por artículos o porcentajes).",
          items: {
            type: "object",
            properties: {
              obra_id: { type: "string" },
              gasto_general: { type: "string", enum: Object.keys(OVERHEAD_LABEL) },
              partida: { type: "string", description: "Número de partida, p. ej. «3»" },
              subpartida_id: { type: "string" },
              tipo: { type: "string", enum: Object.keys(COST_KIND_LABEL) },
              importe: { type: "number" },
              nota: {
                type: "string",
                maxLength: 200,
                description:
                  "Qué parte de la factura es y por qué va aquí, p. ej. «Sanitarios 75 %» o «Azulejos baño». Queda guardada en el ERP junto al importe.",
              },
            },
            additionalProperties: false,
          },
        },
        quedan_mas_facturas_en_el_documento: { type: "boolean" },
        confirmado_por_el_usuario: {
          type: "boolean",
          description: "true sólo si el usuario ha confirmado estos datos",
        },
      },
      required: [
        "documento_id",
        "proveedor_id",
        "numero",
        "fecha",
        "base",
        "iva_pct",
        "cuota_iva",
        "total",
        "confirmado_por_el_usuario",
      ],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "adjuntar_a_factura_registrada",
    title: "Adjuntar el documento a una factura ya registrada",
    description:
      "Cuando un documento pendiente es una factura que YA está en el ERP (p. ej. importada con la plantilla): listar_documentos_pendientes la señala en «yaRegistrada». Adjunta el documento a esa factura y lo saca de pendientes; la factura no cambia (ni importes, ni fecha, ni destino). Sólo después de enseñar al usuario la factura registrada y de que confirme que es la misma.",
    inputSchema: {
      type: "object",
      properties: {
        documento_id: { type: "string", description: "Id del documento pendiente (cap_...)" },
        factura_id: {
          type: "string",
          description: "Id de la factura registrada (bil_...), de «yaRegistrada»",
        },
        confirmado_por_el_usuario: {
          type: "boolean",
          description: "true sólo si el usuario ha confirmado que es la misma factura",
        },
      },
      required: ["documento_id", "factura_id", "confirmado_por_el_usuario"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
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

/**
 * A phone photograph, made the size Claude reads at.
 *
 * The test photo was 5 MB at 3024×4032; Claude looks at images around 1,600
 * pixels on the long side anyway, so the rest is upload time and a size limit
 * waiting to be hit. Only what is SENT is shrunk — the stored file, which is
 * the company's copy of the document, is never touched. `sharp` comes with
 * Next; if it cannot load on some machine, the original goes out as before.
 */
async function shrinkImage(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (bytes.byteLength < 1_500_000) return null;
  try {
    const sharp = (await import("sharp")).default;
    const out = await sharp(Buffer.from(bytes))
      .rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

/** Run one tool for `user`. Errors come back as tool errors, in Spanish. */
export async function callTool(
  user: ConnectorUser,
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Content[]; isError?: boolean }> {
  if (
    name === "crear_proveedor" ||
    name === "registrar_factura" ||
    name === "adjuntar_a_factura_registrada"
  )
    return writeTool(user, name, args);
  const { loadErp, blobStore } = await import("./erp-runtime");
  const { erp } = await loadErp(user.tenant);
  const state = (
    erp as unknown as { state: { captured?: Capture[]; parties?: { id: string; name: string }[] } }
  ).state;
  const pending = (state.captured || []).filter((c) => !c.billId && c.status !== "discarded");
  const partyName = (id?: string | null) =>
    (id && (state.parties || []).find((p) => p.id === id)?.name) || "";
  const matches = (capId: string) => registeredView(erp as unknown as ErpLike, capId);

  if (name === "listar_documentos_pendientes") {
    const n = Math.min(50, Math.max(1, Number(args.limite) || 25));
    const page = pending.slice(-n).reverse();
    /* WHETHER THE FILE IS REALLY THERE, asked once for the page and by key
       only. A record can point at a file that never arrived — dev's demo
       documents do — and «tieneArchivo: true» on those sent Claude to open
       three documents that had nothing to open. */
    const refs = page.map((c) => c.imageRef).filter((k): k is string => Boolean(k));
    const store = await blobStore(user.tenant);
    const present: Set<string> =
      typeof (store as { existing?: unknown }).existing === "function"
        ? await (store as unknown as { existing(k: string[]): Promise<Set<string>> }).existing(refs)
        : new Set(refs);
    const rows = page.map((c) => ({
      id: c.id,
      capturado: c.capturedAt || "",
      tipo: c.docType || "",
      emisor: partyName(c.supplierId) || c.confirmed?.issuerName || "",
      numero: c.confirmed?.docNumber || c.reference || "",
      tieneArchivo: Boolean(c.imageRef && present.has(c.imageRef)),
      /* CHECKED BEFORE, not discovered by a refused registration (operator,
         18/12): the invoices already in the ERP this document most likely is. */
      ...(() => {
        const m = matches(c.id);
        return m.length ? { yaRegistrada: m } : {};
      })(),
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
      const small = await shrinkImage(blob.bytes);
      return small
        ? { content: [head, { type: "image", data: toBase64(small), mimeType: "image/jpeg" }] }
        : { content: [head, { type: "image", data: toBase64(blob.bytes), mimeType: mime }] };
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

  if (name === "buscar_proveedor") {
    const parties = ((state as unknown as { parties?: Party[] }).parties || []).filter(
      (p) => p.active !== false && (p.roles || []).some((r) => SUPPLIER_ROLES.includes(r)),
    );
    const nif = squashTax(args.nif);
    const q = fold(args.nombre);
    if (!nif && !q) return { content: [text("Indica un NIF o un nombre.")], isError: true };
    const hits = parties
      .filter(
        (p) =>
          (nif && squashTax(p.taxId) === nif) ||
          (q && (fold(p.name).includes(q) || (p.aliases || []).some((a) => fold(a).includes(q)))),
      )
      .slice(0, 10)
      .map(supplierView);
    return {
      content: [
        text(
          hits.length
            ? `${hits.length} proveedor(es):\n` + JSON.stringify(hits, null, 2)
            : "Ningún proveedor coincide. Si los datos de la factura son correctos, se puede crear con crear_proveedor (tras confirmarlo el usuario).",
        ),
      ],
    };
  }

  if (name === "opciones_de_asignacion")
    return { content: [text(allocationOptions(erp as unknown as AllocErp, args))] };

  throw new FactoryError("BAD_REQUEST", "Unknown tool: " + name);
}

/* ------------------------------------------------------------------ *
 * Allocation — session 3b. Read only: what Claude needs to PROPOSE a
 * destination. The decision stays with the person, and the checks with
 * the engine when the bill is registered.
 * ------------------------------------------------------------------ */

interface AllocRow {
  projectId?: string | null;
  overheadCategory?: string | null;
  chapterNum?: string | null;
  lineId?: string | null;
  kind?: string;
  amountCents: number;
  note?: string;
}
interface AllocProject {
  id: string;
  code: string;
  partyId: string;
  propertyId?: string | null;
  budgetId?: string | null;
  closed?: boolean;
  status?: string;
  baseline: { costCents: number };
}
interface AllocErp {
  state: {
    projects: AllocProject[];
    parties: Party[];
    properties: { id: string; street?: string; postalCode?: string; city?: string }[];
    bills: {
      id: string;
      supplierId: string;
      number: string;
      date: string;
      baseCents: number;
      allocations?: AllocRow[];
    }[];
  };
  requireCostDestination(): boolean;
  requireCostSubpartida(): boolean;
  actualCostCents(projectId: string): number;
  chapterEconomics(projectId: string): {
    num: string;
    name?: string;
    title?: string;
    budgetCostCents: number;
    actualCents: number;
    variation?: boolean;
  }[];
  lineEconomics(
    projectId: string,
    chapterNum: string,
  ): {
    lineId: string | null;
    num: string | null;
    name: string | null;
    budgetCostCents: number;
    actualCents: number;
    unassigned?: boolean;
  }[];
}

const eur = (c: number) => Math.round(c) / 100;

function allocationOptions(erp: AllocErp, args: Record<string, unknown>): string {
  const st = erp.state;
  const partyName = (id?: string | null) => (id && st.parties.find((p) => p.id === id)?.name) || "";
  const address = (id?: string | null) => {
    const pr = id ? st.properties.find((x) => x.id === id) : null;
    return pr ? [pr.street, pr.postalCode, pr.city].filter(Boolean).join(", ") : "";
  };
  const projectView = (p: AllocProject) => ({
    obra_id: p.id,
    codigo: p.code,
    cliente: partyName(p.partyId),
    direccion: address(p.propertyId),
    con_presupuesto: Boolean(p.budgetId),
  });

  const obraId = String(args.obra_id || "");
  if (obraId) {
    const p = st.projects.find((x) => x.id === obraId || x.code === obraId);
    if (!p) return `No hay ninguna obra con id o código «${obraId}».`;
    const partidas = erp.chapterEconomics(p.id).map((c) => ({
      partida: String(c.num),
      nombre: c.title || c.name || "",
      ...(c.variation ? { adicional: true } : {}),
      coste_presupuestado: eur(c.budgetCostCents),
      gastado: eur(c.actualCents),
      queda: eur(c.budgetCostCents - c.actualCents),
      subpartidas: p.budgetId
        ? erp
            .lineEconomics(p.id, String(c.num))
            .filter((l) => !l.unassigned && l.lineId)
            .map((l) => ({
              subpartida_id: l.lineId,
              numero: l.num,
              nombre: l.name || "",
              coste_presupuestado: eur(l.budgetCostCents),
              gastado: eur(l.actualCents),
              queda: eur(l.budgetCostCents - l.actualCents),
            }))
        : [],
    }));
    return (
      `Obra ${p.code}${p.closed ? " (CERRADA)" : ""}:\n` +
      JSON.stringify(
        {
          ...projectView(p),
          exige_subpartida: Boolean(p.budgetId) && erp.requireCostSubpartida(),
          partidas,
        },
        null,
        2,
      )
    );
  }

  const q = fold(args.buscar);
  const open = st.projects
    .filter((p) => !p.closed)
    .map((p) => ({ p, v: projectView(p) }))
    .filter(({ v }) => !q || fold(`${v.codigo} ${v.cliente} ${v.direccion}`).includes(q))
    .map(({ p, v }) => ({
      ...v,
      coste_presupuestado: eur(p.baseline.costCents),
      gastado: eur(erp.actualCostCents(p.id)),
    }));

  const supplierId = String(args.proveedor_id || "");
  const projectCode = (id?: string | null) =>
    (id && st.projects.find((x) => x.id === id)?.code) || "";
  const history = supplierId
    ? st.bills
        .filter((b) => b.supplierId === supplierId && (b.allocations || []).length)
        .sort((a, b) => (a.date < b.date ? 1 : -1))
        .slice(0, 5)
        .map((b) => ({
          factura: b.number,
          fecha: b.date,
          asignacion: (b.allocations || []).map((a) => ({
            ...(a.projectId
              ? {
                  obra_id: a.projectId,
                  obra: projectCode(a.projectId),
                  partida: a.chapterNum || null,
                  subpartida_id: a.lineId || null,
                }
              : {
                  gasto_general: a.overheadCategory || "",
                  nombre: OVERHEAD_LABEL[a.overheadCategory || ""] || a.overheadCategory || "",
                }),
            tipo: a.kind || "material",
            ...(a.note ? { nota: a.note } : {}),
            porcentaje: b.baseCents ? Math.round((a.amountCents / b.baseCents) * 1000) / 10 : 0,
          })),
        }))
    : [];

  return JSON.stringify(
    {
      reglas: {
        exige_destino: erp.requireCostDestination(),
        exige_partida_y_subpartida_en_obras_con_presupuesto: erp.requireCostSubpartida(),
      },
      obras_abiertas: open,
      gastos_generales: Object.entries(OVERHEAD_LABEL).map(([codigo, nombre]) => ({
        codigo,
        nombre,
      })),
      tipos_de_coste: Object.entries(COST_KIND_LABEL).map(([codigo, nombre]) => ({
        codigo,
        nombre,
      })),
      ...(supplierId ? { historial_del_proveedor: history } : {}),
    },
    null,
    2,
  );
}

/* ------------------------------------------------------------------ *
 * Writing — session 3a
 * ------------------------------------------------------------------ */

const SUPPLIER_ROLES = ["supplier", "subcontractor", "selfEmployed"];

interface Party {
  id: string;
  name: string;
  taxId?: string;
  roles?: string[];
  active?: boolean;
  aliases?: string[];
  billStreet?: string;
  billPostalCode?: string;
  billCity?: string;
  irpfApplies?: boolean;
  irpfRateBp?: number;
  irpfKind?: string;
}

function fold(v: unknown): string {
  return String(v ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}
function squashTax(v: unknown): string {
  return String(v ?? "")
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "");
}
function supplierView(p: Party) {
  return {
    id: p.id,
    razon_social: p.name,
    nif: p.taxId || "",
    direccion: [p.billStreet, p.billPostalCode, p.billCity].filter(Boolean).join(", "),
    retencion_pct: p.irpfApplies ? (p.irpfRateBp || 0) / 100 : 0,
    tipo_retencion:
      p.irpfKind === "rent" ? "alquiler" : p.irpfKind === "professional" ? "profesional" : "",
  };
}
const euros = (v: unknown): number => Math.round(Number(v) * 100);
const isDate = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/**
 * One write, the way the screens write: load the stored document, apply the
 * change with the engine (its checks decide), save quoting the version that
 * was loaded. If somebody saved in between, it is done once more on the fresh
 * document rather than overwriting them. The audit names the person AND the
 * route: «diorca@… · Claude».
 */
async function withDocument<T>(
  user: ConnectorUser,
  fn: (erp: ErpLike, who: string) => T,
): Promise<T> {
  const { loadErp, saveErpDocument } = await import("./erp-runtime");
  const who = user.email + " · Claude";
  for (let attempt = 0; ; attempt++) {
    const { erp, version } = await loadErp(user.tenant);
    const out = fn(erp as unknown as ErpLike, who);
    try {
      await saveErpDocument(user.tenant, (erp as unknown as ErpLike).toJSON(), version, who);
      return out;
    } catch (e) {
      if (attempt === 0 && (e as { code?: string })?.code === "STALE_WRITE") continue;
      throw e;
    }
  }
}

interface ErpLike {
  state: {
    parties: Party[];
    captured: (Capture & { billIds?: string[]; sourcePath?: string })[];
    bills: {
      id: string;
      supplierId: string;
      number: string;
      supplierDocRef?: string;
      date?: string;
      totalCents?: number;
    }[];
    config?: { taxId?: string; requireCostDestination?: boolean };
    projects: { id: string; code: string; closed?: boolean }[];
  };
  toJSON(): unknown;
  addParty(p: Record<string, unknown>, user: string): Party;
  updateParty(id: string, patch: Record<string, unknown>, user: string): Party;
  registerBill(
    b: Record<string, unknown>,
    user: string,
  ): { id: string; number: string; totalCents: number };
  attachBillDoc(id: string, doc: Record<string, unknown>, user: string): unknown;
  registeredMatchesForCapture(capId: string): {
    billId: string;
    number: string;
    date: string;
    totalCents: number;
    supplierName: string;
  }[];
  attachCaptureToBill(capId: string, billId: string, user: string): { number: string };
  setCaptureSupplier(capId: string, supplierId: string, user: string): unknown;
  requireCostDestination(): boolean;
}

/** The registered invoices a pending document most likely is, as Claude reads them. */
function registeredView(erp: ErpLike, capId: string) {
  const fn = (erp as Partial<ErpLike>).registeredMatchesForCapture;
  if (typeof fn !== "function") return [];
  return fn.call(erp, capId).map((m) => ({
    factura_id: m.billId,
    numero: m.number,
    fecha: m.date,
    total: (m.totalCents / 100).toFixed(2),
    proveedor: m.supplierName,
  }));
}

function refuse(msg: string) {
  return { content: [text(msg)], isError: true };
}

async function writeTool(
  user: ConnectorUser,
  name: string,
  args: Record<string, unknown>,
): Promise<{ content: Content[]; isError?: boolean }> {
  /* NOT WITHOUT A YES. The tool cannot see the conversation, so it asks to be
     told: a call that does not say the person confirmed is refused, and the
     refusal tells Claude to go back and ask. */
  if (args.confirmado_por_el_usuario !== true)
    return refuse(
      "Falta la confirmación del usuario. Enséñale los datos en el chat, espera su «sí» y vuelve a llamar con confirmado_por_el_usuario = true.",
    );
  try {
    if (name === "crear_proveedor") {
      const nif = squashTax(args.nif);
      const nameIn = String(args.razon_social || "").trim();
      if (!nif || !nameIn) return refuse("Hacen falta la razón social y el NIF.");
      const res = await withDocument(user, (erp, who) => {
        const same = erp.state.parties.find(
          (p) => p.active !== false && squashTax(p.taxId) === nif,
        );
        if (same) {
          if (!(same.roles || []).some((r) => SUPPLIER_ROLES.includes(r)))
            erp.updateParty(same.id, { roles: (same.roles || []).concat("supplier") }, who);
          return { party: same, existed: true };
        }
        const pct = Number(args.retencion_pct) || 0;
        const party = erp.addParty(
          {
            name: nameIn,
            taxId: nif,
            roles: ["supplier"],
            partyType: /^[A-HJNP-SUVW]/.test(nif) ? "company" : "individual",
            billStreet: String(args.direccion || "").trim(),
            billPostalCode: String(args.codigo_postal || "").trim(),
            billCity: String(args.poblacion || "").trim(),
            billProvince: String(args.provincia || "").trim(),
            irpfApplies: pct > 0,
            irpfRateBp: Math.round(pct * 100),
            irpfKind:
              pct > 0
                ? args.tipo_retencion === "alquiler"
                  ? "rent"
                  : args.tipo_retencion === "profesional"
                    ? "professional"
                    : ""
                : "",
            sourceSystem: "Conector de Claude",
          },
          who,
        );
        return { party, existed: false };
      });
      return {
        content: [
          text(
            (res.existed
              ? "Ya existía un registro con ese NIF; se usa ése:\n"
              : "Proveedor creado:\n") + JSON.stringify(supplierView(res.party), null, 2),
          ),
        ],
      };
    }

    if (name === "adjuntar_a_factura_registrada") {
      const capId = String(args.documento_id || "");
      const billId = String(args.factura_id || "");
      const done = await withDocument(user, (erp, who) => {
        const cap = erp.state.captured.find((c) => c.id === capId);
        if (!cap) throw new Error(`No hay ningún documento con id «${capId}».`);
        if (cap.billId) throw new Error("Ese documento ya está registrado.");
        const known = erp.registeredMatchesForCapture(capId).some((m) => m.billId === billId);
        if (!known)
          throw new Error(
            "Esa factura no es una de las que el ERP reconoce para este documento (mismo proveedor y número, importe o fecha). Revísalo con el usuario.",
          );
        return erp.attachCaptureToBill(capId, billId, who);
      });
      return {
        content: [
          text(
            `Adjuntado: el documento es ahora el de la factura ${done.number} y ya no está pendiente. La factura no ha cambiado.`,
          ),
        ],
      };
    }

    // registrar_factura
    const docId = String(args.documento_id || "");
    const supplierId = String(args.proveedor_id || "");
    const number = String(args.numero || "").trim();
    if (!number) return refuse("Falta el número de la factura.");
    if (!isDate(args.fecha)) return refuse("La fecha tiene que ir como AAAA-MM-DD.");
    if (args.vencimiento != null && args.vencimiento !== "" && !isDate(args.vencimiento))
      return refuse("El vencimiento tiene que ir como AAAA-MM-DD.");
    const more = args.quedan_mas_facturas_en_el_documento === true;
    const { LISTS } = await import("./erp-engine");
    const rowsIn = Array.isArray(args.asignacion)
      ? (args.asignacion as Record<string, unknown>[])
      : [];
    const bill = await withDocument(user, (erp, who) => {
      const cap = erp.state.captured.find((c) => c.id === docId);
      if (!cap) throw new Error(`No hay ningún documento con id «${docId}».`);
      if (cap.billId) throw new Error("Ese documento ya está registrado.");
      const sup = erp.state.parties.find((p) => p.id === supplierId);
      if (!sup)
        throw new Error(
          `No hay ningún proveedor con id «${supplierId}». Búscalo con buscar_proveedor.`,
        );
      /* THE SAME INVOICE TWICE is refused here, not merely flagged: from a
         chat, a second registration is a repeated call, never a decision. */
      const key = squashTax(number);
      const ref = squashTax(args.referencia_proveedor);
      const dup = erp.state.bills.find(
        (b) =>
          b.supplierId === sup.id &&
          (squashTax(b.number) === key || (ref && squashTax(b.supplierDocRef) === ref)),
      );
      if (dup) {
        const d = dup;
        const same = erp.registeredMatchesForCapture(cap.id).some((m) => m.billId === d.id);
        throw new Error(
          `La factura ${number} de ${sup.name} ya está registrada (id ${d.id}` +
            (d.date ? `, fecha ${d.date}` : "") +
            (d.totalCents != null ? `, total ${(d.totalCents / 100).toFixed(2)} €` : "") +
            "). " +
            (same
              ? "Este documento parece ser esa misma factura: enséñasela al usuario y, si confirma, usa adjuntar_a_factura_registrada con este documento_id y factura_id; así sale de pendientes sin registrarla dos veces."
              : "Si el documento es esa misma factura, no hace falta registrarlo; si es otra, pide al usuario el número que la distingue."),
        );
      }
      /* A RATE THAT EXISTS. The amount is the paper's and may carry the
         supplier's rounding; the rate is what the books file it under, and
         21,01 % is not one. 4 % is legal on a supplier's invoice although
         our own documents never use it. */
      const vatBp = Math.round(Number(args.iva_pct) * 100);
      const legal = [...new Set([...LISTS.vatRates, 400])];
      if (!legal.includes(vatBp))
        throw new Error(
          `El IVA ${Number(args.iva_pct)} % no es un tipo legal (${legal
            .map((r) => r / 100 + " %")
            .join(
              ", ",
            )}). Si la cuota no cuadra exacta con el tipo por el redondeo del proveedor, indica el tipo legal y la cuota tal cual aparece en la factura; si la factura mezcla tipos, dímelo y se registra en el ERP.`,
        );
      const allocations = buildAllocations(erp, rowsIn, euros(args.base), LISTS);
      if (!allocations.length && erp.requireCostDestination())
        throw new Error(
          "La empresa exige que cada factura diga a dónde va (Configuración › Empresa: «Exigir que cada factura diga a dónde va»). Propón una obra o un gasto general con opciones_de_asignacion, confírmalo con el usuario y vuelve a llamar con «asignacion».",
        );
      const retPct = Number(args.retencion_pct) || 0;
      const rec = erp.registerBill(
        {
          supplierId: sup.id,
          number,
          supplierDocRef: String(args.referencia_proveedor || "").trim(),
          date: args.fecha,
          dueDate: args.vencimiento || null,
          baseCents: euros(args.base),
          vatBp,
          vatCents: euros(args.cuota_iva),
          irpfBp: Math.round(retPct * 100),
          ...(args.retencion != null ? { irpfCents: euros(args.retencion) } : {}),
          expectTotalCents: euros(args.total),
          allocations,
          // The last invoice of a document takes the document itself; the
          // ones before it carry it as their attachment, and the document
          // stays pending until the last is registered.
          ...(more ? {} : { capId: cap.id }),
        },
        who,
      );
      if (more && cap.imageRef)
        erp.attachBillDoc(
          rec.id,
          { storageKey: cap.imageRef, name: cap.sourcePath || cap.id },
          who,
        );
      cap.billIds = (cap.billIds || []).concat(rec.id);
      erp.setCaptureSupplier(cap.id, sup.id, who);
      return { ...rec, destino: describeAllocations(erp, allocations) };
    });
    return {
      content: [
        text(
          `Registrada: ${bill.number} · total ${(bill.totalCents / 100).toFixed(2)} € · ${bill.destino}.` +
            (more
              ? " El documento sigue pendiente para las demás facturas."
              : " El documento ya no está pendiente."),
        ),
      ],
    };
  } catch (e) {
    return refuse("El ERP lo ha rechazado: " + ((e as Error)?.message || String(e)));
  }
}

/**
 * The chat's «asignacion» in the engine's words. Only SHAPE is checked here —
 * one destination per row, codes the engine knows, a project that exists. The
 * rules (rows sum to the base, a subpartida belongs to that project and
 * partida, whether one is required) are the engine's, applied by
 * `registerBill` exactly as for the screen.
 */
function buildAllocations(
  erp: ErpLike,
  rows: Record<string, unknown>[],
  baseCents: number,
  lists: { overheadCategories: readonly string[]; costKinds: readonly string[] },
): AllocRow[] {
  return rows.map((r, i) => {
    const n = rows.length > 1 ? ` (fila ${i + 1})` : "";
    const obra = String(r.obra_id || "").trim();
    const ovh = String(r.gasto_general || "").trim();
    if (!!obra === !!ovh)
      throw new Error(`Cada fila de la asignación va a una obra o a un gasto general${n}.`);
    const kind = String(r.tipo || "material");
    if (!lists.costKinds.includes(kind)) throw new Error(`Tipo de coste desconocido: ${kind}${n}.`);
    let amountCents: number;
    if (r.importe == null || r.importe === "") {
      if (rows.length > 1) throw new Error(`Falta el importe${n}.`);
      amountCents = baseCents;
    } else amountCents = euros(r.importe);
    if (!(amountCents > 0)) throw new Error(`El importe tiene que ser positivo${n}.`);
    const noteText = String(r.nota ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);
    const note = noteText ? { note: noteText } : {};
    if (ovh) {
      if (!lists.overheadCategories.includes(ovh))
        throw new Error(`Gasto general desconocido: ${ovh}${n}.`);
      if (r.partida || r.subpartida_id)
        throw new Error(`Un gasto general no lleva partida ni subpartida${n}.`);
      return { projectId: null, overheadCategory: ovh, kind, amountCents, ...note };
    }
    const p = erp.state.projects.find((x) => x.id === obra || x.code === obra);
    if (!p) throw new Error(`No hay ninguna obra con id o código «${obra}»${n}.`);
    if (p.closed) throw new Error(`La obra ${p.code} está cerrada${n}.`);
    return {
      projectId: p.id,
      overheadCategory: null,
      chapterNum: r.partida != null && r.partida !== "" ? String(r.partida) : null,
      lineId: r.subpartida_id ? String(r.subpartida_id) : null,
      kind,
      amountCents,
      ...note,
    };
  });
}

function describeAllocations(erp: ErpLike, rows: AllocRow[]): string {
  if (!rows.length) return "sin asignar (se asigna en el ERP)";
  return rows
    .map((a) => {
      const where = a.projectId
        ? (erp.state.projects.find((p) => p.id === a.projectId)?.code || a.projectId) +
          (a.chapterNum ? ` · partida ${a.chapterNum}` : "") +
          (a.lineId ? " · subpartida" : "")
        : OVERHEAD_LABEL[a.overheadCategory || ""] || a.overheadCategory || "";
      return `${where}: ${(a.amountCents / 100).toFixed(2)} €${a.note ? ` (${a.note})` : ""}`;
    })
    .join("; ");
}
