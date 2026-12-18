/**
 * The connector endpoint: MCP over Streamable HTTP, answered as plain JSON.
 *
 * Stateless — no session id, no server-sent stream (GET is 405) — because every
 * request carries its Bearer token and every tool reads the stored document
 * fresh. JSON-RPC methods: initialize, ping, tools/list, tools/call;
 * notifications are acknowledged with 202 and no body.
 */
import { isDevEnvironment } from "@/lib/environment";
import {
  PROTOCOL_VERSIONS,
  TOOLS,
  bearerUser,
  callTool,
  challenge,
  connectorEnabled,
  json,
  notFound,
} from "@/lib/connector";

export const dynamic = "force-dynamic";

type Rpc = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

const rpcResult = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result });
const rpcError = (id: Rpc["id"], code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

async function handle(msg: Rpc, user: NonNullable<Awaited<ReturnType<typeof bearerUser>>>) {
  const id = msg.id;
  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion || "");
      return rpcResult(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "canei-erp", title: "Canei ERP", version: "0.1.0-spike" },
        instructions:
          (isDevEnvironment()
            ? "ERP de Canei Subirats (entorno de desarrollo, datos inventados). "
            : "ERP de Canei Subirats (datos reales de la empresa). ") +
          "Para registrar facturas de proveedor: listar_documentos_pendientes → ver_documento → buscar_proveedor por NIF → (crear_proveedor si no existe) → opciones_de_asignacion (con proveedor_id: reglas, obras abiertas, gastos generales e historial; con obra_id: partidas y subpartidas con lo que queda) → propón a dónde va la base (sin asignar si la empresa lo permite, una obra o gasto general, o un reparto; partida y subpartida si se exigen o el usuario las quiere) → registrar_factura con «asignacion». Si un documento pendiente trae «yaRegistrada», esa factura ya está en el ERP: enséñasela al usuario y, si es la misma, adjunta el documento con adjuntar_a_factura_registrada en vez de registrarla otra vez. Enseña SIEMPRE los datos al usuario y espera su confirmación antes de crear o registrar nada. No hay herramientas para borrar ni modificar lo ya registrado. Al terminar el lote, recuerda al usuario que borre el chat.",
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS });
    case "tools/call": {
      const name = String(msg.params?.name || "");
      if (!TOOLS.some((t) => t.name === name)) return rpcError(id, -32602, "Unknown tool: " + name);
      const args = (msg.params?.arguments as Record<string, unknown>) || {};
      try {
        return rpcResult(id, await callTool(user, name, args));
      } catch (e) {
        return rpcResult(id, {
          content: [{ type: "text", text: "Error: " + ((e as Error)?.message || String(e)) }],
          isError: true,
        });
      }
    }
    default:
      return rpcError(id, -32601, "Method not found: " + msg.method);
  }
}

export async function POST(req: Request) {
  if (!connectorEnabled()) return notFound();
  const user = await bearerUser(req);
  if (!user) return challenge(req);
  let body: Rpc | Rpc[];
  try {
    body = (await req.json()) as Rpc | Rpc[];
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }
  const batch = Array.isArray(body) ? body : [body];
  const requests = batch.filter((m) => m && m.id !== undefined && m.id !== null);
  if (!requests.length) return new Response(null, { status: 202 });
  const out = await Promise.all(requests.map((m) => handle(m, user)));
  return json(Array.isArray(body) ? out : out[0]);
}

export async function GET(req: Request) {
  if (!connectorEnabled()) return notFound();
  if (!(await bearerUser(req))) return challenge(req);
  return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });
}

export async function DELETE() {
  if (!connectorEnabled()) return notFound();
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}
