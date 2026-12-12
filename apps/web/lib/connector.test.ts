import { beforeEach, describe, expect, it, vi } from "vitest";

/* The account checks and the stored document are the only things faked: the
   sign-in, the tokens and the MCP answers are the real route handlers, driven
   the way Claude drives them — register, approve, trade the code, call. */
const users = { active: new Set(["office@example.invalid"]) };
vi.mock("./user-admin", () => ({
  sessionStillValid: async (_t: string, email: string) => users.active.has(email),
  may: async (_t: string, email: string) => users.active.has(email),
}));
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
vi.mock("./erp-runtime", () => ({
  loadErp: async () => ({
    erp: {
      state: {
        parties: [{ id: "pty_1", name: "Proveedor de prueba" }],
        captured: [
          {
            id: "cap_1",
            capturedAt: "2026-12-10",
            docType: "invoice",
            imageRef: "img-1",
            billId: null,
            status: "captured",
            supplierId: "pty_1",
          },
          {
            id: "cap_2",
            capturedAt: "2026-12-09",
            docType: "invoice",
            imageRef: "img-2",
            billId: "bil_9",
            status: "captured",
          },
        ],
      },
    },
    version: 1,
    migrated: [],
  }),
  blobStore: async () => ({
    get: async (k: string) =>
      k === "img-1" ? { bytes: PNG, mime: "image/png", size: PNG.length } : null,
  }),
}));

const BASE = "https://dev.example.invalid";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

beforeEach(() => {
  process.env.ERP_ENVIRONMENT = "dev";
  process.env.SESSION_SECRET = "test-secret-for-the-connector";
  process.env.ERP_PUBLIC_URL = BASE;
  users.active = new Set(["office@example.invalid"]);
});

async function sessionCookie(email: string) {
  const { signSession, SESSION_COOKIE } = await import("./session-token");
  const t = await signSession(email, process.env.SESSION_SECRET!, Math.floor(Date.now() / 1000));
  return `${SESSION_COOKIE}=${t}`;
}

async function register(redirect = CALLBACK) {
  const { POST } = await import("@/app/api/connector/register/route");
  return POST(
    new Request(BASE + "/api/connector/register", {
      method: "POST",
      body: JSON.stringify({ redirect_uris: [redirect], client_name: "Claude" }),
    }),
  );
}

async function signIn(email = "office@example.invalid") {
  const reg = await (await register()).json();
  const { pkceChallenge } = await import("./connector-token");
  const verifier = "v".repeat(50);
  const q = new URLSearchParams({
    response_type: "code",
    client_id: reg.client_id,
    redirect_uri: CALLBACK,
    code_challenge: await pkceChallenge(verifier),
    code_challenge_method: "S256",
    state: "st-1",
  });
  const { POST: approve } = await import("@/app/connector/authorize/route");
  q.set("decision", "allow");
  const res = await approve(
    new Request(BASE + "/connector/authorize", {
      method: "POST",
      headers: { cookie: await sessionCookie(email) },
      body: q.toString(),
    }),
  );
  const loc = new URL(res.headers.get("location")!);
  return { reg, verifier, loc, code: loc.searchParams.get("code") };
}

async function trade(body: Record<string, string>) {
  const { POST } = await import("@/app/api/connector/token/route");
  return POST(
    new Request(BASE + "/api/connector/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    }),
  );
}

async function mcp(token: string | null, body: unknown) {
  const { POST } = await import("@/app/api/mcp/route");
  return POST(
    new Request(BASE + "/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
}

describe("the Claude connector (dev-only feasibility)", () => {
  it("answers 404 everywhere outside dev", async () => {
    process.env.ERP_ENVIRONMENT = "";
    expect((await register()).status).toBe(404);
    expect((await mcp("x", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(404);
  });

  it("points an unsigned client at its sign-in", async () => {
    const r = await mcp(null, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    expect(r.status).toBe(401);
    expect(r.headers.get("www-authenticate")).toContain(
      BASE + "/.well-known/oauth-protected-resource",
    );
    const { GET } = await import("@/app/.well-known/oauth-authorization-server/[[...rest]]/route");
    const meta = await (
      await GET(new Request(BASE + "/.well-known/oauth-authorization-server"))
    ).json();
    expect(meta.registration_endpoint).toBe(BASE + "/api/connector/register");
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
  });

  it("registers only Claude's own callback", async () => {
    expect((await register("https://evil.example/cb")).status).toBe(400);
    expect((await register()).status).toBe(201);
  });

  it("signs in, trades the code once, and refuses a wrong verifier", async () => {
    const { reg, verifier, loc, code } = await signIn();
    expect(loc.origin + loc.pathname).toBe(CALLBACK);
    expect(loc.searchParams.get("state")).toBe("st-1");
    const bad = await trade({
      grant_type: "authorization_code",
      code: code!,
      code_verifier: "w".repeat(50),
      client_id: reg.client_id,
      redirect_uri: CALLBACK,
    });
    expect(bad.status).toBe(400);
    const ok = await trade({
      grant_type: "authorization_code",
      code: code!,
      code_verifier: verifier,
      client_id: reg.client_id,
      redirect_uri: CALLBACK,
    });
    expect(ok.status).toBe(200);
    const tok = await ok.json();
    expect(tok.token_type).toBe("Bearer");
    const again = await trade({
      grant_type: "authorization_code",
      code: code!,
      code_verifier: verifier,
      client_id: reg.client_id,
      redirect_uri: CALLBACK,
    });
    expect(again.status).toBe(400);
    const refreshed = await trade({
      grant_type: "refresh_token",
      refresh_token: tok.refresh_token,
      client_id: reg.client_id,
    });
    expect(refreshed.status).toBe(200);
  });

  it("does not let an account without office rights approve", async () => {
    const { loc } = await signIn("worker@example.invalid");
    expect(loc.searchParams.get("error")).toBe("access_denied");
    expect(loc.searchParams.get("code")).toBeNull();
  });

  it("lists pending documents and hands over a document's image", async () => {
    const { reg, verifier, code } = await signIn();
    const tok = await (
      await trade({
        grant_type: "authorization_code",
        code: code!,
        code_verifier: verifier,
        client_id: reg.client_id,
        redirect_uri: CALLBACK,
      })
    ).json();
    const init = await (
      await mcp(tok.access_token, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      })
    ).json();
    expect(init.result.protocolVersion).toBe("2025-06-18");
    const tools = await (
      await mcp(tok.access_token, { jsonrpc: "2.0", id: 2, method: "tools/list" })
    ).json();
    expect(tools.result.tools.map((t: { name: string }) => t.name)).toEqual([
      "listar_documentos_pendientes",
      "ver_documento",
    ]);
    const list = await (
      await mcp(tok.access_token, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "listar_documentos_pendientes", arguments: {} },
      })
    ).json();
    const listed = list.result.content[0].text as string;
    expect(listed).toContain("cap_1");
    expect(listed).toContain("Proveedor de prueba");
    expect(listed).not.toContain("cap_2"); // already registered as a bill
    const doc = await (
      await mcp(tok.access_token, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "ver_documento", arguments: { id: "cap_1" } },
      })
    ).json();
    const img = doc.result.content.find((c: { type: string }) => c.type === "image");
    expect(img.mimeType).toBe("image/png");
    expect(Buffer.from(img.data, "base64")).toEqual(Buffer.from(PNG));
    const missing = await (
      await mcp(tok.access_token, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "ver_documento", arguments: { id: "cap_2" } },
      })
    ).json();
    expect(missing.result.isError).toBe(true);
  });

  it("stops working the moment the account is disabled", async () => {
    const { reg, verifier, code } = await signIn();
    const tok = await (
      await trade({
        grant_type: "authorization_code",
        code: code!,
        code_verifier: verifier,
        client_id: reg.client_id,
        redirect_uri: CALLBACK,
      })
    ).json();
    users.active.delete("office@example.invalid");
    expect((await mcp(tok.access_token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(
      401,
    );
  });

  it("accepts the shared test password on dev only", async () => {
    process.env.ERP_ACCESS_PASSWORD = "pw";
    const { signSession, SESSION_COOKIE } = await import("./session-token");
    const shared = async () =>
      `${SESSION_COOKIE}=${await signSession("invitado-ab12", process.env.SESSION_SECRET!, Math.floor(Date.now() / 1000), "shared")}`;
    const reg = await (await register()).json();
    const { pkceChallenge } = await import("./connector-token");
    const q = new URLSearchParams({
      response_type: "code",
      client_id: reg.client_id,
      redirect_uri: CALLBACK,
      code_challenge: await pkceChallenge("v".repeat(50)),
      code_challenge_method: "S256",
      decision: "allow",
    });
    const { POST: approve } = await import("@/app/connector/authorize/route");
    const res = await approve(
      new Request(BASE + "/connector/authorize", {
        method: "POST",
        headers: { cookie: await shared() },
        body: q.toString(),
      }),
    );
    expect(new URL(res.headers.get("location")!).searchParams.get("code")).toBeTruthy();
    const { allowed } = await import("./connector");
    expect(await allowed("t", "invitado-ab12", 0)).toBe(true);
    process.env.ERP_ENVIRONMENT = "";
    expect(await allowed("t", "invitado-ab12", 0)).toBe(false);
    delete process.env.ERP_ACCESS_PASSWORD;
  });

  it("keeps the four kinds of signed string apart", async () => {
    const { signToken, readToken } = await import("./connector-token");
    const code = await signToken("code", { sub: "a" }, 60);
    expect(await readToken("access", code)).toBeNull();
    expect(await readToken("code", code)).not.toBeNull();
  });
});
