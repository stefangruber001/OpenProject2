/* =============================================================================
   Una factura cobrada en dos pagos, y el borrador para la gestoría (22/12).

   `node tests/two-part-payment/run.mjs`

   Diorca: la factura 2026-0058 de María Teresa Tragant Calveras se cobró en
   dos transferencias y no la encontraba para ninguna. Y quiere pasar a la
   gestoría lo que hay aunque queden movimientos sin conciliar.
   ========================================================================== */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ERP } = require("../../site/erp-engine.js");

const checks = [];
const is = (cond, n, d) => checks.push({ n, pass: !!cond, d: cond ? "" : String(d ?? "") });

const erp = new ERP("2026-12-22");
erp.configureEntity({ legalName: "Empresa de prueba", taxId: "B26942003", priorInvoices: true });
const acc = erp.addBankAccount({ name: "Banco", kind: "bank" }, "t");
const cli = erp.addParty(
  { name: "María Teresa Tragant Calveras", roles: ["customer"], taxId: "12345678Z" },
  "t",
);
const noise = erp.addParty(
  { name: "Cliente Cercano SL", roles: ["customer"], taxId: "B12345674" },
  "t",
);
const inv = (party, number, baseCents) =>
  erp.registerExternalInvoice(
    {
      number,
      date: "2026-11-02",
      dueDate: "2026-11-02",
      partyId: party.id,
      baseCents,
      vatBp: 2100,
      vatCents: Math.round(baseCents * 0.21),
      irpfCents: 0,
      totalCents: baseCents + Math.round(baseCents * 0.21),
    },
    "t",
  );
const i58 = inv(cli, "2026-0058", 200000); // 2.420,00
// Several documents closer to each payment's amount, from somebody else.
for (let k = 0; k < 15; k++) inv(noise, "OTRA-" + k, 100000 + k * 100);
erp.importMovements(
  acc.id,
  [
    {
      accountingDate: "2026-11-10",
      concept: "TRANSFERENCIA DE MARIA TERESA TRAGANT CALVERAS",
      amountCents: 121000,
    },
    {
      accountingDate: "2026-12-10",
      concept: "TRANSFERENCIA DE MARIA TERESA TRAGANT CALVERAS 2 PAGO",
      amountCents: 121000,
    },
  ],
  "t",
);
const [p1, p2] = erp.state.movements.filter((m) => /TRAGANT/.test(m.concept));

const c1 = erp.reconciliationCandidates(p1.id);
is(
  c1[0] && c1[0].id === i58.id && c1[0].named,
  "la factura de la clienta que nombra el banco va la primera",
  JSON.stringify(c1.slice(0, 3).map((c) => [c.reference, c.gapCents])),
);

erp.matchMovementSplit(p1.id, [{ invoiceId: i58.id, amountCents: 121000 }], "t");
is(erp.invoiceOutstandingCents(i58.id) === 121000, "el primer pago deja la mitad pendiente");

const c2 = erp.reconciliationCandidates(p2.id);
is(
  c2[0] && c2[0].id === i58.id && c2[0].gapCents === 0,
  "el segundo pago la encuentra, por lo que falta, exacta",
);
erp.matchMovementSplit(p2.id, [{ invoiceId: i58.id, amountCents: 121000 }], "t");
is(erp.invoiceOutstandingCents(i58.id) === 0, "cobrada en dos pagos");

/* The draft package: no gate, no record, no lock. */
erp.importMovements(
  acc.id,
  [{ accountingDate: "2026-12-12", concept: "SIN EXPLICAR", amountCents: -5000 }],
  "t",
);
let refused = "";
try {
  erp.quarterlyPackage("2026-Q4", { recipient: "x" }, "t");
} catch (e) {
  refused = e.message;
}
is(/Excepciones sin justificar/.test(refused), "el envío de verdad sigue bloqueado", refused);
const before = erp.state.packagesSent.length;
const d = erp.draftPackage("2026-Q4");
is(
  d.draft && d.openExceptions > 0,
  "el borrador sale igual, y dice cuántas excepciones quedan",
  d.openExceptions,
);
is(
  d.bankMovements.length === 3 && d.issuedInvoices.length === 16,
  "con todos los movimientos y facturas del trimestre",
  d.bankMovements.length + "/" + d.issuedInvoices.length,
);
is(erp.state.packagesSent.length === before, "y no registra ningún envío");

const failed = checks.filter((x) => !x.pass);
for (const x of checks)
  console.log((x.pass ? "  ✓ " : "  ✗ ") + x.n + (x.pass ? "" : "  → " + x.d));
console.log(`\n${checks.length - failed.length}/${checks.length} two-part-payment checks passed`);
process.exit(failed.length ? 1 : 0);
