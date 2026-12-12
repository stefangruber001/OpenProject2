/* =============================================================================
   Lo que se puede facturar por avance, con partidas en negativo.

   `node tests/invoice-progress/run.mjs`

   El caso real (PRE-2026-0016, audio del 04/12): un presupuesto con una línea
   de descuento de −105 €. Nadie marca un descuento como «Terminado», así que el
   capítulo leía más del 100 % y el generador ofrecía facturar el valor sin
   descontar. La regla nueva: el avance es el de las partidas positivas y la
   deducción lo sigue — a la mitad, la mitad; al 100 %, entera.
   ========================================================================== */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ERP } = require("../../site/erp-engine.js");

const checks = [];
const is = (cond, n, d) => checks.push({ n, pass: !!cond, d: cond ? "" : String(d ?? "") });

function job(chapters) {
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
  const prop = erp.addProperty({ partyId: cust.id, street: "C/ Prueba 1", city: "Barcelona" }, "t");
  const bud = erp.createBudget({ partyId: cust.id, propertyId: prop.id, vatBp: 1000 });
  for (const [name, lines] of chapters) {
    const ch = erp.addChapter(bud.id, { name });
    for (const [desc, eur] of lines)
      erp.addLine(bud.id, ch.id, {
        code: desc.slice(0, 3),
        desc,
        unit: "ud",
        qtyMilli: 1000,
        priceCents: eur * 100,
        costCents: 0,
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
  const lines = erp.currentVersion(bud.id).chapters.flatMap((c) => c.lines);
  const mark = (pct) => {
    for (const l of lines) if (l.priceCents > 0) erp.markLineProgress(prj.id, l.id, { pct }, "t");
  };
  return { erp, prj, bud, tot, mark };
}

/* ---------- 1 · el descuento se resta, en proporción al trabajo ---------- */
{
  const { erp, prj, bud, tot, mark } = job([
    [
      "Baño",
      [
        ["Alicatado", 1000],
        ["Sanitarios", 500],
        ["Descuento", -105],
      ],
    ],
  ]);
  is(tot.baseCents === 139500, "el presupuesto vale 1.395,00 € de base", tot.baseCents);
  mark(50);
  is(
    erp.invoiceBases(prj.id).certification.proposedCents === 69750,
    "a la mitad del trabajo se puede facturar la mitad del neto: 697,50 €",
    erp.invoiceBases(prj.id).certification.proposedCents,
  );
  mark(100);
  const ib = erp.invoiceBases(prj.id);
  is(
    ib.certification.proposedCents === 139500,
    "terminado, se puede facturar el neto con el descuento restado: 1.395,00 €",
    ib.certification.proposedCents,
  );
  is(
    erp.chapterProgress(prj.id)[0].progressPct === 100,
    "y el capítulo lee 100 %, no 108 %",
    JSON.stringify(erp.chapterProgress(prj.id)),
  );
  is(
    erp.projectProgressPct(prj.id) === 100,
    "el avance de la obra también es 100 %",
    erp.projectProgressPct(prj.id),
  );
  is(
    erp.currentVersion(bud.id).chapters[0].progress === "done",
    "y el capítulo llega a «Terminado» aunque nadie marque el descuento",
    erp.currentVersion(bud.id).chapters[0].progress,
  );
}

/* ---------- 2 · sin negativos, nada cambia ---------- */
{
  const { erp, prj, mark } = job([
    [
      "Pintura",
      [
        ["Paredes", 800],
        ["Techos", 200],
      ],
    ],
  ]);
  mark(30);
  is(
    erp.invoiceBases(prj.id).certification.proposedCents === 30000,
    "un capítulo sin descuentos se factura como siempre: 30 % de 1.000 € = 300,00 €",
    erp.invoiceBases(prj.id).certification.proposedCents,
  );
}

/* ---------- informe ---------- */
const failed = checks.filter((c) => !c.pass);
console.log("\n──── facturar por avance con negativos ────\n");
for (const c of checks) console.log(`${c.pass ? "✓" : "✗"} ${c.n}${c.d ? `  → ${c.d}` : ""}`);
console.log(`\n${checks.length - failed.length}/${checks.length} invoice-progress checks passed`);
process.exit(failed.length ? 1 : 0);
