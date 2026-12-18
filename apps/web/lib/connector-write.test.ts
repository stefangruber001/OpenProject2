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

/* ---------------- session 3b — where the cost goes ---------------- */

/* A job with an accepted budget: two partidas, three subpartidas, each with a
   budgeted cost, built through the engine's own doors. */
/* eslint-disable @typescript-eslint/no-explicit-any */
function withJob(opts: { requireSubpartida?: boolean; taxId?: string } = {}) {
  const erp: any = ERP.from(JSON.parse(JSON.stringify(store.state)));
  if (opts.requireSubpartida === false) erp.configureEntity({ requireCostSubpartida: false });
  const cust = erp.addParty(
    {
      name: "Cliente de prueba",
      roles: ["customer"],
      taxId: opts.taxId || "12345678Z",
      billStreet: "C/ Prueba 1",
      billPostalCode: "08001",
      billCity: "Barcelona",
      mobile: "600000000",
      email: "cliente@example.invalid",
    },
    "t",
  );
  const prop = erp.addProperty(
    { partyId: cust.id, street: "C/ Obra 7", postalCode: "08001", city: "Barcelona" },
    "t",
  );
  const bud = erp.createBudget({ partyId: cust.id, propertyId: prop.id, vatBp: 1000 });
  const chapters: [string, [string, number, number][]][] = [
    [
      "Baño",
      [
        ["Alicatado", 1000, 600],
        ["Sanitarios", 500, 300],
      ],
    ],
    ["Cocina", [["Muebles", 2000, 1400]]],
  ];
  for (const [name, lines] of chapters) {
    const ch = erp.addChapter(bud.id, { name });
    for (const [desc, sale, cost] of lines)
      erp.addLine(bud.id, ch.id, {
        code: desc.slice(0, 3),
        desc,
        unit: "ud",
        qtyMilli: 1000,
        priceCents: sale * 100,
        costCents: cost * 100,
      });
  }
  const v = erp.currentVersion(bud.id);
  erp.issueVersion(bud.id, { channel: "email" });
  erp.acceptVersion(bud.id, v.id, { evidenceRef: "aceptacion.pdf" });
  const tot = erp.budgetTotals(bud.id, v.id);
  const con = erp.createContract(bud.id, {
    installments: [{ pct: 100, trigger: "onCompletion", expectedDate: erp.today }],
    duration: { estimatedDays: 20, plannedStart: erp.today },
    guarantees: [
      { category: "executionAndFinishes", months: 12 },
      { category: "installations", months: 24 },
      { category: "structural", months: 120 },
    ],
    penalties: {
      latePaymentInterestPctYear: 8,
      delayPenaltyCentsPerWeek: 15000,
      capCents: Math.round(tot.grandCents * 0.1),
      graceDays: 7,
      suspendingEvents: ["fuerza mayor"],
    },
  });
  erp.signContract(con.id, { method: "physical", evidence: { ref: "contrato.pdf" } });
  const prj = erp.createProjectFromAcceptance(bud.id);
  const ver = erp.currentVersion(bud.id);
  const line = (desc: string) =>
    ver.chapters.flatMap((c: any) => c.lines).find((l: any) => l.desc === desc);
  store.state = JSON.parse(JSON.stringify(erp.toJSON()));
  return { prj, alicatado: line("Alicatado"), muebles: line("Muebles") };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

const BILL = {
  documento_id: "cap_a",
  numero: "MKB-2026-0607",
  fecha: "2026-12-09",
  base: 336,
  iva_pct: 21,
  cuota_iva: 70.56,
  total: 406.56,
  confirmado_por_el_usuario: true,
};
async function supplierId() {
  await call("crear_proveedor", MKB);
  return doc().state.parties.find((p: { taxId: string }) => p.taxId === "B19954973").id;
}

describe("connector allocation (session 3b)", () => {
  it("offers the open jobs, the overheads and the rules, and one job's partidas with what is left", async () => {
    const { prj, alicatado } = withJob();
    const all = JSON.parse((await call("opciones_de_asignacion", {})).text);
    expect(all.reglas).toEqual({
      exige_destino: false,
      exige_partida_y_subpartida_en_obras_con_presupuesto: true,
    });
    expect(all.obras_abiertas).toHaveLength(1);
    expect(all.obras_abiertas[0]).toMatchObject({
      obra_id: prj.id,
      codigo: prj.code,
      cliente: "Cliente de prueba",
      direccion: "C/ Obra 7, 08001, Barcelona",
      con_presupuesto: true,
      coste_presupuestado: 2300,
      gastado: 0,
    });
    expect(all.gastos_generales.map((g: { codigo: string }) => g.codigo)).toContain("vehicles");
    expect(
      JSON.parse((await call("opciones_de_asignacion", { buscar: "nadie" })).text).obras_abiertas,
    ).toEqual([]);

    const one = await call("opciones_de_asignacion", { obra_id: prj.code });
    const job = JSON.parse(one.text.slice(one.text.indexOf("{")));
    expect(job.exige_subpartida).toBe(true);
    expect(job.partidas.map((p: { nombre: string }) => p.nombre)).toEqual(["Baño", "Cocina"]);
    expect(job.partidas[0]).toMatchObject({ coste_presupuestado: 900, gastado: 0, queda: 900 });
    expect(job.partidas[0].subpartidas[0]).toMatchObject({
      subpartida_id: alicatado.id,
      nombre: "Alicatado",
      coste_presupuestado: 600,
      queda: 600,
    });
  });

  it("registers to an overhead with the whole base when one row has no amount", async () => {
    const sup = await supplierId();
    const r = await call("registrar_factura", {
      ...BILL,
      proveedor_id: sup,
      asignacion: [{ gasto_general: "vehicles" }],
    });
    expect(r.error).toBe(false);
    expect(r.text).toMatch(/Vehículos: 336\.00 €/);
    const bill = doc().state.bills[0];
    expect(bill.allocations).toHaveLength(1);
    expect(bill.allocations[0]).toMatchObject({
      projectId: null,
      overheadCategory: "vehicles",
      amountCents: 33600,
    });
    expect(bill.allocations[0].accountCode).toBe("624");
  });

  it("splits between a subpartida and an overhead, and shows it as the supplier's history", async () => {
    const { prj, alicatado } = withJob();
    const sup = await supplierId();
    const r = await call("registrar_factura", {
      ...BILL,
      proveedor_id: sup,
      asignacion: [
        { obra_id: prj.id, partida: "1", subpartida_id: alicatado.id, importe: 236 },
        { gasto_general: "office", importe: 100 },
      ],
    });
    expect(r.error).toBe(false);
    const bill = doc().state.bills[0];
    expect(bill.allocations.map((a: { amountCents: number }) => a.amountCents)).toEqual([
      23600, 10000,
    ]);
    expect(bill.allocations[0]).toMatchObject({
      projectId: prj.id,
      chapterNum: "1",
      lineId: alicatado.id,
      kind: "material",
    });
    const job = await call("opciones_de_asignacion", { obra_id: prj.id });
    expect(
      JSON.parse(job.text.slice(job.text.indexOf("{"))).partidas[0].subpartidas[0],
    ).toMatchObject({
      gastado: 236,
      queda: 364,
    });
    const hist = JSON.parse(
      (await call("opciones_de_asignacion", { proveedor_id: sup })).text,
    ).historial_del_proveedor;
    expect(hist[0].asignacion).toEqual([
      expect.objectContaining({
        obra: prj.code,
        partida: "1",
        subpartida_id: alicatado.id,
        porcentaje: 70.2,
      }),
      expect.objectContaining({ gasto_general: "office", porcentaje: 29.8 }),
    ]);
  });

  it("leaves the rules to the engine: subpartida required, from the right partida, summing to the base", async () => {
    const { prj, muebles } = withJob();
    const sup = await supplierId();
    const reg = (asignacion: unknown[]) =>
      call("registrar_factura", { ...BILL, proveedor_id: sup, asignacion });
    expect((await reg([{ obra_id: prj.id }])).text).toMatch(/partida and subpartida/);
    expect(
      (await reg([{ obra_id: prj.id, partida: "1", subpartida_id: muebles.id }])).text,
    ).toMatch(/belongs to chapter 2/);
    expect(
      (
        await reg([
          { obra_id: prj.id, subpartida_id: muebles.id, importe: 300 },
          { gasto_general: "office", importe: 30 },
        ])
      ).text,
    ).toMatch(/total the taxable base/);
    expect((await reg([{ obra_id: prj.id, gasto_general: "office" }])).text).toMatch(
      /a una obra o a un gasto general/,
    );
    expect((await reg([{ gasto_general: "yacht" }])).text).toMatch(/desconocido/);
    expect(doc().state.bills).toHaveLength(0);
    // the subpartida implies its partida
    const ok = await reg([{ obra_id: prj.code, subpartida_id: muebles.id }]);
    expect(ok.error).toBe(false);
    expect(doc().state.bills[0].allocations[0].chapterNum).toBe("2");
  });

  it("splits one invoice across two jobs, item by item or by proportion", async () => {
    const one = withJob();
    const two = withJob({ taxId: "87654321X" });
    expect(two.prj.id).not.toBe(one.prj.id);
    const sup = await supplierId();
    // 336 € of base: one item of 200 € to job 1; the other 136 €, 25 % / 75 %.
    const r = await call("registrar_factura", {
      ...BILL,
      proveedor_id: sup,
      asignacion: [
        {
          obra_id: one.prj.id,
          subpartida_id: one.alicatado.id,
          importe: 200 + 34,
          nota: "Azulejos 200 € + sanitarios 25 %",
        },
        {
          obra_id: two.prj.id,
          subpartida_id: two.muebles.id,
          importe: 102,
          nota: "  Sanitarios\n 75 %  ",
        },
      ],
    });
    expect(r.error).toBe(false);
    expect(r.text).toMatch(/102\.00 € \(Sanitarios 75 %\)/);
    /* The note is kept on the bill and reaches what the screens read: the
       subpartida's documents and the document register's allocation. */
    const d: any = ERP.from(JSON.parse(JSON.stringify(store.state))); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(d.chapterCosts(two.prj.id, "2")).toEqual([
      expect.objectContaining({ amountCents: 10200, note: "Sanitarios 75 %" }),
    ]);
    const cap = d.state.captured.find((c: { id: string }) => c.id === "cap_a");
    expect(cap.allocations).toEqual([]);
    expect(d.captureAllocations(cap).map((a: { note: string }) => a.note)).toEqual([
      "Azulejos 200 € + sanitarios 25 %",
      "Sanitarios 75 %",
    ]);
    const hist = JSON.parse(
      (await call("opciones_de_asignacion", { proveedor_id: sup })).text,
    ).historial_del_proveedor;
    expect(hist[0].asignacion[1].nota).toBe("Sanitarios 75 %");
    expect(
      doc().state.bills[0].allocations.map((a: { projectId: string; amountCents: number }) => [
        a.projectId,
        a.amountCents,
      ]),
    ).toEqual([
      [one.prj.id, 23400],
      [two.prj.id, 10200],
    ]);
  });

  it("refuses a tax rate that does not exist, and keeps the supplier's rounded amount", async () => {
    const sup = await supplierId();
    const base = {
      ...BILL,
      proveedor_id: sup,
      base: 365,
      asignacion: [{ gasto_general: "office" }],
    };
    const bad = await call("registrar_factura", {
      ...base,
      iva_pct: 21.01,
      cuota_iva: 76.69,
      total: 441.69,
    });
    expect(bad.error).toBe(true);
    expect(bad.text).toMatch(/no es un tipo legal/);
    const ok = await call("registrar_factura", {
      ...base,
      iva_pct: 21,
      cuota_iva: 76.69,
      total: 441.69,
    });
    expect(ok.error).toBe(false);
    expect(doc().state.bills[0]).toMatchObject({ vatBp: 2100, vatCents: 7669 });
  });

  it("takes a job without its subpartida when the company allows it", async () => {
    const { prj } = withJob({ requireSubpartida: false });
    const sup = await supplierId();
    const r = await call("registrar_factura", {
      ...BILL,
      proveedor_id: sup,
      asignacion: [{ obra_id: prj.id, tipo: "subcontract" }],
    });
    expect(r.error).toBe(false);
    expect(doc().state.bills[0].allocations[0]).toMatchObject({
      projectId: prj.id,
      lineId: null,
      kind: "subcontract",
    });
  });
});

describe("a pending document that is already registered (operator, 18/12)", () => {
  /* Luengo's October rent came in through the Plantilla; its PDF was uploaded
     separately and stayed pending. The connector says so BEFORE registering,
     refuses the duplicate with the way out, and attaches the document. */
  function luengo() {
    const erp = ERP.from(JSON.parse(JSON.stringify(store.state))) as unknown as {
      addParty(p: object, u: string): { id: string };
      registerBill(b: object, u: string): { id: string };
      confirmCapture(id: string, c: object, u: string): void;
      toJSON(): unknown;
    };
    const sup = erp.addParty(
      { name: "Luengo Sanchez C.B", roles: ["supplier"], taxId: "E16698854" },
      "t",
    );
    const bill = erp.registerBill(
      {
        supplierId: sup.id,
        number: "7",
        date: "2026-10-01",
        baseCents: 75000,
        vatBp: 2100,
        vatCents: 15750,
        irpfBp: 1900,
      },
      "plantilla",
    );
    erp.confirmCapture(
      "cap_a",
      {
        issuerName: "Luengo Sanchez C.B",
        issuerTaxId: "E16698854",
        docNumber: "Fac 7 contrato 24796",
        date: "2026-10-01",
        totalCents: 76500,
      },
      "t",
    );
    store.state = JSON.parse(JSON.stringify(erp.toJSON()));
    return { supId: sup.id, billId: bill.id };
  }

  it("flags it in the list, refuses it as a duplicate with the way out, and attaches it", async () => {
    const { supId, billId } = luengo();
    const list = await call("listar_documentos_pendientes", {});
    expect(list.text).toMatch(/yaRegistrada/);
    expect(list.text).toContain(billId);

    const again = await call("registrar_factura", {
      documento_id: "cap_a",
      proveedor_id: supId,
      numero: "7",
      fecha: "2026-10-01",
      base: 750,
      iva_pct: 21,
      cuota_iva: 157.5,
      retencion_pct: 19,
      total: 765,
      confirmado_por_el_usuario: true,
    });
    expect(again.error).toBe(true);
    expect(again.text).toMatch(/adjuntar_a_factura_registrada/);
    expect(doc().state.bills).toHaveLength(1);

    const unasked = await call("adjuntar_a_factura_registrada", {
      documento_id: "cap_a",
      factura_id: billId,
    });
    expect(unasked.error).toBe(true);

    const ok = await call("adjuntar_a_factura_registrada", {
      documento_id: "cap_a",
      factura_id: billId,
      confirmado_por_el_usuario: true,
    });
    expect(ok.error).toBe(false);
    const after = doc().state;
    expect(after.captured.find((c) => c.id === "cap_a").billId).toBe(billId);
    expect(after.bills[0]).toMatchObject({ capId: "cap_a", totalCents: 76500 });
    const list2 = await call("listar_documentos_pendientes", {});
    expect(list2.text).not.toContain('"cap_a"');
  });

  it("refuses to attach it to an invoice that is not the one it matches", async () => {
    luengo();
    const r = await call("adjuntar_a_factura_registrada", {
      documento_id: "cap_b",
      factura_id: doc().state.bills[0].id,
      confirmado_por_el_usuario: true,
    });
    expect(r.error).toBe(true);
    expect(doc().state.bills[0].capId ?? null).toBeNull();
  });
});
