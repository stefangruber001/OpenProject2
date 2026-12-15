/* =============================================================================
   B2 · «Eliminar partida»: el adicional que quita lo que no se va a hacer.

   `node tests/removal-adicional/run.mjs`

   Una obra con dos subpartidas; el alicatado se termina y de los sanitarios se
   hace el 40 %. El resto (300 € de 500) no se hará: se quita con un adicional
   negativo que firma el cliente. Desde entonces la obra puede llegar al 100 %,
   lo facturable por avance es lo hecho, y nada se quita dos veces.
   ========================================================================== */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ERP } = require("../../site/erp-engine.js");

const checks = [];
const is = (cond, n, d) => checks.push({ n, pass: !!cond, d: cond ? "" : String(d ?? "") });
const throwsLike = (fn, re, n) => {
  try {
    fn();
    is(false, n, "no lanzó");
  } catch (e) {
    is(re.test(e.message), n, e.message);
  }
};

function job() {
  const erp = new ERP("2026-12-15");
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
  const bud = erp.createBudget({ partyId: cust.id, vatBp: 1000 });
  const ch = erp.addChapter(bud.id, { name: "Baño" });
  erp.addLine(bud.id, ch.id, {
    code: "ALI",
    desc: "Alicatado",
    unit: "m2",
    qtyMilli: 10000,
    priceCents: 10000,
    costCents: 6000,
  });
  erp.addLine(bud.id, ch.id, {
    code: "SAN",
    desc: "Sanitarios",
    unit: "ud",
    qtyMilli: 5000,
    priceCents: 10000,
    costCents: 6000,
  });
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
  const lines = erp.currentVersion(bud.id).chapters[0].lines;
  const [ali, san] = lines;
  erp.markLineProgress(prj.id, ali.id, { pct: 100 }, "t");
  erp.markLineProgress(prj.id, san.id, { pct: 40 }, "t");
  return { erp, con, prj, ali, san };
}

/* ---------- 1 · la lista: lo hecho y lo que queda por quitar ---------- */
{
  const { erp, prj, ali, san } = job();
  const c = erp.removalCandidates(prj.id);
  const cs = c.find((x) => x.lineId === san.id);
  const ca = c.find((x) => x.lineId === ali.id);
  is(
    cs && cs.progressPct === 40 && cs.leftQtyMilli === 3000 && cs.leftCents === 30000,
    "sanitarios: hecho 40 %, quedan 3 ud = 300 €",
    JSON.stringify(cs),
  );
  is(ca && ca.leftCents === 0, "alicatado terminado: no queda nada que quitar", JSON.stringify(ca));
}

/* ---------- 2 · el adicional negativo se crea, se envía y se acepta ---------- */
{
  const { erp, con, prj, san } = job();
  is(
    erp.projectProgressPct(prj.id) === 80,
    "antes: la obra está al 80 % (1.200 de 1.500)",
    erp.projectProgressPct(prj.id),
  );
  const a = erp.createRemovalAdicional(
    con.id,
    [{ lineId: san.id }],
    { reason: "El cliente no quiere los sanitarios" },
    "t",
  );
  const line = erp.currentVersion(a.id).chapters[0].lines[0];
  is(
    line.removesLineId === san.id &&
      line.qtyMilli === -3000 &&
      line.priceCents === 10000 &&
      line.desc === "Sanitarios",
    "una línea negativa: −3 ud × 100 €, apuntando a la que quita",
    JSON.stringify(line),
  );
  is(erp.currentVersion(a.id).chapters[0].name === "Baño", "bajo la misma partida");
  throwsLike(
    () => erp.createRemovalAdicional(con.id, [{ lineId: san.id }], {}, "t"),
    /No queda nada/,
    "mientras está con el cliente, la misma parte no se puede quitar otra vez",
  );
  const blocks = erp.validateBudget(a.id).filter((x) => x.level === "block");
  is(
    blocks.length === 0,
    "se puede enviar: una minoración no es una venta a pérdida",
    JSON.stringify(blocks),
  );
  const av = erp.currentVersion(a.id);
  erp.issueVersion(a.id, { channel: "email" });
  erp.acceptVersion(a.id, av.id, { evidenceRef: "acepta-minoracion.pdf" });
  const annex = erp.annexOfAdicional(a.id);
  is(
    annex && annex.valueCents === -30000,
    "el anexo del contrato es de −300 €",
    JSON.stringify(annex),
  );
  is(
    erp.projectProgressPct(prj.id) === 80,
    "aceptado pero sin firmar el anexo: la obra todavía no lo incorpora",
  );
  erp.signContractAnnex(con.id, annex.number, { method: "verbal", by: "Cliente de prueba" }, "t");

  /* ---------- 3 · desde la firma: 100 % y facturable = lo hecho ---------- */
  is(
    erp.projectProgressPct(prj.id) === 100,
    "firmado: la obra está al 100 %",
    erp.projectProgressPct(prj.id),
  );
  is(erp.projectFinished(prj.id), "y pasa a «Finalizada» (B5)");
  const bases = erp.invoiceBases(prj.id);
  const exec = bases.certification.chapters.reduce((s, x) => s + x.doneCents, 0);
  is(
    exec === 120000,
    "facturable por avance: 1.200 € — lo hecho, sin la parte quitada",
    JSON.stringify(bases.certification.chapters),
  );
  is(
    !bases.certification.chapters.some((x) => x.valueCents < 0),
    "la partida de la minoración no se factura ni se descuenta otra vez",
    JSON.stringify(bases.certification.chapters),
  );
  const c2 = erp.removalCandidates(prj.id).find((x) => x.lineId === san.id);
  is(c2.leftCents === 0, "ya no queda nada de los sanitarios por quitar", JSON.stringify(c2));
}

/* ---------- 4 · una parte, no todo ---------- */
{
  const { erp, con, san } = job();
  const a = erp.createRemovalAdicional(con.id, [{ lineId: san.id, qtyMilli: 1000 }], {}, "t");
  is(
    erp.currentVersion(a.id).chapters[0].lines[0].qtyMilli === -1000,
    "se puede quitar sólo 1 ud de las 3 que quedan",
  );
  throwsLike(
    () => erp.createRemovalAdicional(con.id, [{ lineId: san.id, qtyMilli: 3000 }], {}, "t"),
    /sólo quedan 2/,
    "y entonces sólo quedan 2 por quitar",
  );
}

/* ---------- 5 · un presupuesto normal sigue sin poder venderse a pérdida ---------- */
{
  const { erp } = job();
  const cust = erp.state.parties.find((p) => p.taxId === "12345678Z");
  const b = erp.createBudget({ partyId: cust.id, vatBp: 1000 });
  const ch = erp.addChapter(b.id, { name: "Descuento" });
  erp.addLine(b.id, ch.id, {
    code: "DTO",
    desc: "Descuento comercial",
    unit: "ud",
    qtyMilli: 1000,
    priceCents: -5000,
    costCents: 0,
  });
  is(
    erp.validateBudget(b.id).some((x) => x.level === "block" && /margen negativo/.test(x.msg)),
    "fuera de un adicional, la regla del margen negativo sigue igual",
  );
}

const failed = checks.filter((c) => !c.pass);
for (const c of checks)
  console.log((c.pass ? "  ✓ " : "  ✗ ") + c.n + (c.pass ? "" : "  → " + c.d));
console.log(`\n${checks.length - failed.length}/${checks.length} removal-adicional checks passed`);
process.exit(failed.length ? 1 : 0);
