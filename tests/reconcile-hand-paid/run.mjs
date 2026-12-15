/* =============================================================================
   Una factura «Pagada» a mano sigue siendo candidata (caso Mir, 15/12).

   `node tests/reconcile-hand-paid/run.mjs`

   Dos facturas de 302,50 € de Serveis a Empreses i Entitats Mir, dos cargos
   del banco. La de octubre se concilió con su cargo; la de noviembre se marcó
   pagada a mano. El cargo de noviembre no encontraba nada. Ahora la ofrece,
   marcada, y al conciliarla el pago a mano se sustituye por el del banco.
   ========================================================================== */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ERP } = require("../../site/erp-engine.js");

const checks = [];
const is = (cond, n, d) => checks.push({ n, pass: !!cond, d: cond ? "" : String(d ?? "") });

const erp = new ERP("2026-12-15");
erp.configureEntity({
  legalName: "Empresa de prueba",
  taxId: "B26942003",
  requireCostDestination: false,
});
const mir = erp.addParty(
  { name: "Serveis a Empreses i Entitats Mir S.R.L", roles: ["supplier"], taxId: "B19954973" },
  "t",
);
const bill = (number, date) =>
  erp.registerBill(
    {
      supplierId: mir.id,
      number,
      date,
      baseCents: 25000,
      vatBp: 2100,
      vatCents: 5250,
      allocations: [],
    },
    "t",
  );
const oct = bill("202610043", "2026-10-01");
const nov = bill("202611041", "2026-11-01");
const acc = erp.addBankAccount({ name: "Banco", kind: "bank" }, "t");
erp.importMovements(
  acc.id,
  [
    {
      accountingDate: "2026-10-05",
      concept: "ADEUDO SERVEIS A EMPRESES I ENTITATS MIR",
      amountCents: -30250,
    },
    {
      accountingDate: "2026-11-05",
      concept: "ENTITATS MIR, S.L. SERVEIS A EMPRESES",
      amountCents: -30250,
    },
  ],
  "t",
);
const [m1, m2] = erp.state.movements.filter((m) => /MIR/.test(m.concept));
erp.matchMovementSplit(m1.id, [{ billId: oct.id, amountCents: 30250 }], "t");
// November marked paid by hand — no bank line behind it.
erp.payBills(
  {
    amountCents: 30250,
    method: "transfer",
    billAllocations: [{ billId: nov.id, amountCents: 30250 }],
  },
  "t",
);
is(erp.billOutstandingCents(nov.id) === 0, "noviembre aparece pagada (a mano)");

const cands = erp.reconciliationCandidates(m2.id);
const c = cands.find((x) => x.id === nov.id);
is(
  c && c.paidByHand && c.outstandingCents === 30250,
  "el cargo de noviembre la encuentra, marcada «pagada sin movimiento»",
  JSON.stringify(c),
);
is(!cands.some((x) => x.id === oct.id), "la de octubre, pagada por el banco, no se ofrece");

erp.matchMovementSplit(m2.id, [{ billId: nov.id, amountCents: 30250 }], "t");
const pays = erp.state.payments.filter(
  (p) => p.billAllocations.some((a) => a.billId === nov.id) && !p.voided,
);
is(
  erp.billOutstandingCents(nov.id) === 0,
  "conciliada: sigue pagada, una sola vez",
  erp.billOutstandingCents(nov.id),
);
is(
  erp.state.payments.some(
    (p) => p.movementId === m2.id && p.billAllocations.some((a) => a.billId === nov.id),
  ),
  "y ahora la paga el cargo del banco",
);
is(
  !erp.state.payments.some(
    (p) => !p.movementId && p.billAllocations.some((a) => a.billId === nov.id),
  ),
  "el pago a mano se ha quitado",
  JSON.stringify(pays),
);
is(erp.billOutstandingCents(oct.id) === 0, "octubre no se toca");

/* A hand payment that also paid another invoice is not this question. */
{
  const a = bill("A-1", "2026-11-10");
  const b = bill("A-2", "2026-11-11");
  erp.payBills(
    {
      amountCents: 60500,
      method: "transfer",
      billAllocations: [
        { billId: a.id, amountCents: 30250 },
        { billId: b.id, amountCents: 30250 },
      ],
    },
    "t",
  );
  erp.importMovements(
    acc.id,
    [{ accountingDate: "2026-11-12", concept: "MIR PAGO A-1", amountCents: -30250 }],
    "t",
  );
  const m3 = erp.state.movements.find((m) => m.concept === "MIR PAGO A-1");
  is(
    !erp.reconciliationCandidates(m3.id).some((x) => x.id === a.id),
    "un pago a mano que pagó dos facturas no se deshace desde aquí",
  );
}

const failed = checks.filter((x) => !x.pass);
for (const x of checks)
  console.log((x.pass ? "  ✓ " : "  ✗ ") + x.n + (x.pass ? "" : "  → " + x.d));
console.log(
  `\n${checks.length - failed.length}/${checks.length} reconcile-hand-paid checks passed`,
);
process.exit(failed.length ? 1 : 0);
