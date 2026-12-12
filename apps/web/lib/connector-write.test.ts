import { beforeEach, describe, expect, it, vi } from "vitest";
import { ERP } from "./erp-engine";

/* The write tools against the REAL engine. Only storage is faked: a document
   and its version kept in memory, saved the way the server saves — quoting
   the version that was loaded, refused if somebody saved in between. */
const store: { state: unknown; version: number; saves: string[]; raceOnce: boolean } = {
  state: null,
  version: 1,
  saves: [],
  raceOnce: false,
};
vi.mock("./erp-runtime", () => ({
  loadErp: async () => ({
    erp: ERP.from(JSON.parse(JSON.stringify(store.state))),
    version: store.version,
    migrated: [],
  }),
  saveErpDocument: async (_t: string, state: unknown, expected: number, user: string) => {
    if (store.raceOnce) {
      store.raceOnce = false;
      store.version++;
      const err = Object.assign(new Error("stale"), { code: "STALE_WRITE" });
      throw err;
    }
    if (expected !== store.version)
      throw Object.assign(new Error("stale"), { code: "STALE_WRITE" });
    store.state = JSON.parse(JSON.stringify(state));
    store.version++;
    store.saves.push(user);
    return { version: store.version, migrated: [] };
  },
  blobStore: async () => ({ get: async () => null, existing: async () => new Set() }),
}));

const USER = { email: "office@example.invalid", tenant: "t" };

function fresh() {
  const erp = new ERP("2026-12-12");
  erp.configureEntity({
    legalName: "Empresa de prueba",
    taxId: "B26942003",
    requireCostDestination: false,
  });
  const cap = (id: string) =>
    erp.state.captured.push({
      id,
      capturedAt: "2026-12-12",
      docType: "supplierInvoice",
      imageRef: "img-" + id,
      billId: null,
      status: "captured",
      supplierId: null,
      allocations: [],
    } as never);
  cap("cap_a");
  cap("cap_b");
  cap("cap_multi");
  store.state = JSON.parse(JSON.stringify(erp.toJSON()));
  store.version = 1;
  store.saves = [];
}
/* The stored document, read loosely: these checks look at fields the engine
   type does not narrow (finds that may be empty, nested records). */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Loose = {
  state: { parties: any[]; bills: any[]; captured: any[] };
  configureEntity(c: object): void;
  toJSON(): unknown;
};
const doc = (): Loose => ERP.from(JSON.parse(JSON.stringify(store.state))) as unknown as Loose;
/* eslint-enable @typescript-eslint/no-explicit-any */

async function call(name: string, args: Record<string, unknown>) {
  const { callTool } = await import("./connector");
  const r = await callTool(USER, name, args);
  return { text: r.content.map((c) => ("text" in c ? c.text : "")).join("\n"), error: !!r.isError };
}

const MKB = {
  razon_social: "MKB Topping Systems SL",
  nif: "B19954973",
  direccion: "Montseny 15",
  codigo_postal: "08903",
  poblacion: "L'Hospitalet de Llobregat",
  confirmado_por_el_usuario: true,
};

beforeEach(() => fresh());

describe("connector write tools (session 3a)", () => {
  it("refuses to write without the user's confirmation", async () => {
    const r = await call("crear_proveedor", { ...MKB, confirmado_por_el_usuario: false });
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/confirmación/);
    expect(store.saves).toHaveLength(0);
  });

  it("finds nothing, creates the supplier, then finds it — and never duplicates it", async () => {
    expect((await call("buscar_proveedor", { nif: "B-19954973" })).text).toMatch(
      /Ningún proveedor/,
    );
    const made = await call("crear_proveedor", MKB);
    expect(made.error).toBe(false);
    expect(made.text).toMatch(/Proveedor creado/);
    expect(store.saves).toEqual(["office@example.invalid · Claude"]);
    const found = await call("buscar_proveedor", { nif: "b19954973" });
    expect(found.text).toMatch(/MKB Topping Systems SL/);
    const again = await call("crear_proveedor", MKB);
    expect(again.text).toMatch(/Ya existía/);
    expect(
      doc().state.parties.filter((p: { taxId: string }) => p.taxId === "B19954973"),
    ).toHaveLength(1);
  });

  it("registers the MKB invoice from its document, and the document stops being pending", async () => {
    await call("crear_proveedor", MKB);
    const sup = doc().state.parties.find((p: { taxId: string }) => p.taxId === "B19954973");
    const r = await call("registrar_factura", {
      documento_id: "cap_a",
      proveedor_id: sup.id,
      numero: "MKB-2026-0607",
      fecha: "2026-12-09",
      base: 336,
      iva_pct: 21,
      cuota_iva: 70.56,
      total: 406.56,
      confirmado_por_el_usuario: true,
    });
    expect(r.error).toBe(false);
    expect(r.text).toMatch(/406\.56/);
    const d = doc();
    const bill = d.state.bills.find((b: { number: string }) => b.number === "MKB-2026-0607");
    expect([bill.baseCents, bill.vatCents, bill.irpfCents, bill.totalCents]).toEqual([
      33600, 7056, 0, 40656,
    ]);
    expect(bill.allocations).toEqual([]);
    expect(d.state.captured.find((c: { id: string }) => c.id === "cap_a").billId).toBe(bill.id);
    // the same invoice again is refused, not flagged
    const dup = await call("registrar_factura", {
      documento_id: "cap_b",
      proveedor_id: sup.id,
      numero: "MKB 2026 0607",
      fecha: "2026-12-09",
      base: 336,
      iva_pct: 21,
      cuota_iva: 70.56,
      total: 406.56,
      confirmado_por_el_usuario: true,
    });
    expect(dup.error).toBe(true);
    expect(dup.text).toMatch(/ya está registrada/);
  });

  it("registers a rent invoice with its withholding, and refuses figures that do not add up", async () => {
    await call("crear_proveedor", {
      razon_social: "Luengo Sanchez C.B.",
      nif: "E16698854",
      retencion_pct: 19,
      tipo_retencion: "alquiler",
      confirmado_por_el_usuario: true,
    });
    const sup = doc().state.parties.find((p: { taxId: string }) => p.taxId === "E16698854");
    expect(sup.irpfKind).toBe("rent");
    const wrong = await call("registrar_factura", {
      documento_id: "cap_a",
      proveedor_id: sup.id,
      numero: "9",
      fecha: "2026-12-01",
      base: 750,
      iva_pct: 21,
      cuota_iva: 157.5,
      retencion_pct: 19,
      retencion: 142.5,
      total: 907.5,
      confirmado_por_el_usuario: true,
    });
    expect(wrong.error).toBe(true);
    expect(wrong.text).toMatch(/rechazado/);
    const ok = await call("registrar_factura", {
      documento_id: "cap_a",
      proveedor_id: sup.id,
      numero: "9",
      fecha: "2026-12-01",
      base: 750,
      iva_pct: 21,
      cuota_iva: 157.5,
      retencion_pct: 19,
      retencion: 142.5,
      total: 765,
      confirmado_por_el_usuario: true,
    });
    expect(ok.error).toBe(false);
    const bill = doc().state.bills.find((b: { number: string }) => b.number === "9");
    expect([bill.irpfBp, bill.irpfCents, bill.totalCents]).toEqual([1900, 14250, 76500]);
  });

  it("keeps a document with several invoices pending until the last one", async () => {
    await call("crear_proveedor", MKB);
    const sup = doc().state.parties.find((p: { taxId: string }) => p.taxId === "B19954973");
    const one = (numero: string, more: boolean) =>
      call("registrar_factura", {
        documento_id: "cap_multi",
        proveedor_id: sup.id,
        numero,
        fecha: "2026-12-05",
        base: 100,
        iva_pct: 21,
        cuota_iva: 21,
        total: 121,
        quedan_mas_facturas_en_el_documento: more,
        confirmado_por_el_usuario: true,
      });
    expect((await one("A-1", true)).text).toMatch(/sigue pendiente/);
    let cap = doc().state.captured.find((c: { id: string }) => c.id === "cap_multi");
    expect(cap.billId).toBeNull();
    const first = doc().state.bills.find((b: { number: string }) => b.number === "A-1");
    expect(first.supportingDoc.storageKey).toBe("img-cap_multi");
    expect((await one("A-2", false)).text).toMatch(/ya no está pendiente/);
    cap = doc().state.captured.find((c: { id: string }) => c.id === "cap_multi");
    expect(cap.billId).toBeTruthy();
    expect(cap.billIds).toHaveLength(2);
  });

  it("says what to change when the company requires allocation", async () => {
    const d = doc();
    d.configureEntity({ requireCostDestination: true });
    store.state = JSON.parse(JSON.stringify(d.toJSON()));
    await call("crear_proveedor", MKB);
    const sup = doc().state.parties.find((p: { taxId: string }) => p.taxId === "B19954973");
    const r = await call("registrar_factura", {
      documento_id: "cap_a",
      proveedor_id: sup.id,
      numero: "X-1",
      fecha: "2026-12-09",
      base: 100,
      iva_pct: 21,
      cuota_iva: 21,
      total: 121,
      confirmado_por_el_usuario: true,
    });
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/Exigir que cada factura diga a dónde va/);
  });

  it("does it again on fresh data when somebody saved in between", async () => {
    store.raceOnce = true;
    const r = await call("crear_proveedor", MKB);
    expect(r.error).toBe(false);
    expect(doc().state.parties.some((p: { taxId: string }) => p.taxId === "B19954973")).toBe(true);
  });
});
