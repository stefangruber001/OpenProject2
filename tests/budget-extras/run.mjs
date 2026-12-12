/* =============================================================================
   A6 · Los adicionales aceptados, al pie del presupuesto aceptado.

   `node tests/budget-extras/run.mjs`

   El operador (10/12): los adicionales aprobados se añaden solos al
   presupuesto original, en una sección «Extras» al final y con el total
   actualizado; mientras no se aceptan, van aparte.
   ========================================================================== */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ERP } = require("../../site/erp-engine.js");
const D = require("../../site/erp-doctypes.js");
const FACTS = require("../../site/erp-facts.js");
const PDF = require("../../site/erp-pdf.js");
const I18N = require("../../site/erp-doc-i18n.js");

const checks = [];
const is = (cond, n, d) => checks.push({ n, pass: !!cond, d: cond ? "" : String(d ?? "") });
const BRAND = {
  wordmark: "Prueba",
  legal: "Empresa de prueba, S.L.",
  slogan: "",
  cif: "NIF B26942003",
  address: "C/ Prueba 1, 08001 Barcelona",
  phone: "+34 930 00 00 00",
  from: "pruebas@example.invalid",
  iban: "ES91 2100 0418 4502 0005 1332",
};

function addLines(erp, budgetId, chapters) {
  for (const [name, lines] of chapters) {
    const ch = erp.addChapter(budgetId, { name });
    for (const [desc, eur] of lines)
      erp.addLine(budgetId, ch.id, {
        code: desc.slice(0, 3).toUpperCase(),
        desc,
        unit: "ud",
        qtyMilli: 1000,
        priceCents: eur * 100,
        costCents: 0,
      });
  }
}

function job() {
  const erp = new ERP("2026-12-12");
  erp.configureEntity({ legalName: "Empresa de prueba", taxId: "B26942003" });
  const cust = erp.addParty(
    {
      name: "Cliente de prueba",
      roles: ["customer"],
      taxId: "12345678Z",
      billStreet: "C/ Prueba 1",
      billPostalCode: "08001",
      billCity: "Barcelona",
      mobile: "600000000",
      email: "cliente@example.invalid",
    },
    "t",
  );
  const prop = erp.addProperty({ partyId: cust.id, street: "C/ Obra 7", city: "Barcelona" }, "t");
  const bud = erp.createBudget({ partyId: cust.id, propertyId: prop.id, vatBp: 1000 });
  addLines(erp, bud.id, [
    [
      "Baño",
      [
        ["Alicatado", 1000],
        ["Sanitarios", 500],
      ],
    ],
  ]);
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
  erp.createProjectFromAcceptance(bud.id);
  const adicional = (reason, lines, { accept = true, vatBp } = {}) => {
    const a = erp.createAdicionalBudget(con.id, { reason }, "t");
    if (vatBp != null) a.vatBp = vatBp;
    addLines(erp, a.id, [["Extra", lines]]);
    const av = erp.currentVersion(a.id);
    erp.issueVersion(a.id, { channel: "email" });
    if (accept) erp.acceptVersion(a.id, av.id, { evidenceRef: "acepta-adicional.pdf" });
    return a;
  };
  return { erp, bud, adicional };
}

const doc = (erp, budgetId, kind = "presupuestoAceptado") =>
  FACTS.docFor(erp, kind, { budgetId }, D);
const row = (d, label) => (d.totals.find((r) => r[0] === label) || [])[1];
const bands = (d) => (d.groups || []).filter((g) => g.band === "Extras");

/* ---------- 1 · sin adicionales, el presupuesto se imprime como siempre ---------- */
{
  const { erp, bud } = job();
  const d = doc(erp, bud.id);
  is(
    bands(d).length === 0,
    "sin adicionales no hay banda «Extras»",
    JSON.stringify(d.groups && d.groups.map((g) => g.band)),
  );
  is(
    d.totals.map((r) => r[0]).join("|") === "Base imponible|Impuesto 10 %|Total",
    "sin adicionales los totales son los de siempre",
    JSON.stringify(d.totals),
  );
}

/* ---------- 2 · un adicional aceptado va al pie, con el total actualizado ---------- */
{
  const { erp, bud, adicional } = job();
  const a = adicional("Ducha de obra", [
    ["Mampara", 300],
    ["Grifería", 200],
  ]);
  adicional("Pintura pasillo", [["Pintura", 400]], { accept: false });
  const d = doc(erp, bud.id);
  const e = bands(d);
  is(e.length === 1, "sólo el adicional ACEPTADO entra en «Extras»", JSON.stringify(e));
  is(
    e[0] && e[0].chapter.startsWith("E1 · " + a.adiNumber) && /Ducha de obra/.test(e[0].chapter),
    "la partida del extra lleva su número de adicional y su motivo",
    e[0] && e[0].chapter,
  );
  is(
    e[0] && e[0].rows.map((r) => r.item).join("|") === "Mampara|Grifería",
    "con sus líneas",
    e[0] && JSON.stringify(e[0].rows.map((r) => r.item)),
  );
  is(
    row(d, "Presupuesto aceptado") === FACTS.eur(150000),
    "pie: presupuesto aceptado 1.500 €",
    row(d, "Presupuesto aceptado"),
  );
  is(
    row(d, "Extras aceptados") === FACTS.eur(50000),
    "pie: extras aceptados 500 €",
    row(d, "Extras aceptados"),
  );
  is(
    row(d, "Base imponible") === FACTS.eur(200000),
    "pie: base actualizada 2.000 €",
    row(d, "Base imponible"),
  );
  is(
    row(d, "Impuesto 10 %") === FACTS.eur(20000),
    "pie: IVA 10 % de los dos",
    row(d, "Impuesto 10 %"),
  );
  is(row(d, "Total") === FACTS.eur(220000), "pie: total actualizado 2.200 €", row(d, "Total"));
  let bytes = 0;
  for (const lang of ["es", "ca", "en"]) bytes += PDF.build(d, BRAND, I18N.tr(lang)).length;
  is(bytes > 3000, "el PDF se genera en los tres idiomas", bytes);
}

/* ---------- 3 · un extra a otro tipo de IVA lleva su propia línea ---------- */
{
  const { erp, bud, adicional } = job();
  adicional("Electrodomésticos", [["Horno", 1000]], { vatBp: 2100 });
  const d = doc(erp, bud.id);
  is(
    row(d, "Impuesto 10 %") === FACTS.eur(15000),
    "IVA 10 % sólo del presupuesto",
    row(d, "Impuesto 10 %"),
  );
  is(
    row(d, "Impuesto 21 %") === FACTS.eur(21000),
    "IVA 21 % del extra, en su línea",
    row(d, "Impuesto 21 %"),
  );
  is(
    row(d, "Total") === FACTS.eur(150000 + 15000 + 100000 + 21000),
    "el total suma los dos tipos",
    row(d, "Total"),
  );
}

const failed = checks.filter((c) => !c.pass);
for (const c of checks)
  console.log((c.pass ? "  ✓ " : "  ✗ ") + c.n + (c.pass ? "" : "  → " + c.d));
console.log(`\n${checks.length - failed.length}/${checks.length} budget-extras checks passed`);
process.exit(failed.length ? 1 : 0);
