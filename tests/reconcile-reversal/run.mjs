/* =============================================================================
   Un cargo y su devolución (operador, 15/12).

   `node tests/reconcile-reversal/run.mjs`

   Un proveedor carga 302,50 € por error y los devuelve: dos líneas, ninguna
   factura. Se emparejan, no cuentan como gasto ni ingreso, se deshacen juntas.
   ========================================================================== */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ERP } = require("../../site/erp-engine.js");

const checks = [];
const is = (cond, n, d) => checks.push({ n, pass: !!cond, d: cond ? "" : String(d ?? "") });

const erp = new ERP("2026-12-15");
erp.configureEntity({ legalName: "Empresa de prueba", taxId: "B26942003" });
const acc = erp.addBankAccount({ name: "Banco", kind: "bank" }, "t");
erp.importMovements(
  acc.id,
  [
    {
      accountingDate: "2026-11-05",
      concept: "ADEUDO ENTITATS MIR SERVEIS A EMPRESES",
      amountCents: -30250,
    },
    { accountingDate: "2026-11-09", concept: "DEVOLUCION ADEUDO ENTITATS MIR", amountCents: 30250 },
    { accountingDate: "2026-11-10", concept: "INGRESO CLIENTE PEREZ", amountCents: 30250 },
    { accountingDate: "2027-03-01", concept: "DEVOLUCION LEJANA MIR", amountCents: 30250 },
  ],
  "t",
);
const mv = (re) => erp.state.movements.find((m) => re.test(m.concept));
const out = mv(/^ADEUDO/),
  back = mv(/^DEVOLUCION ADEUDO/),
  other = mv(/PEREZ/),
  far = mv(/LEJANA/);

const c = erp.reversalCandidates(out.id);
is(
  c[0] && c[0].movement.id === back.id && c[0].sharedWords > 0,
  "la devolución con el mismo concepto va primero",
  JSON.stringify(c.map((x) => [x.movement.concept, x.sharedWords])),
);
is(
  c.some((x) => x.movement.id === other.id),
  "otra entrada del mismo importe también se ofrece, después",
);
is(!c.some((x) => x.movement.id === far.id), "una a más de 60 días, no");

erp.markReversal(out.id, back.id, "t");
const open = erp.unreconciledMovements(null, null, acc.id).map((m) => m.id);
is(!open.includes(out.id) && !open.includes(back.id), "los dos salen de la cola");
is(out.excludedFromPL && back.excludedFromPL, "y no cuentan como gasto ni ingreso");
is(
  erp.movementExplanation(out).how === "reversal",
  "Conciliados los explica como cargo y su devolución",
  JSON.stringify(erp.movementExplanation(out)),
);
is(open.includes(other.id), "la otra entrada sigue en la cola");

let refused = "";
try {
  erp.markReversal(other.id, mv(/^ADEUDO/).id, "t");
} catch (e) {
  refused = e.message;
}
is(
  /ya está explicado/.test(refused),
  "un movimiento ya emparejado no se empareja otra vez",
  refused,
);

erp.unexplainMovement(back.id, "t");
const open2 = erp.unreconciledMovements(null, null, acc.id).map((m) => m.id);
is(open2.includes(out.id) && open2.includes(back.id), "deshacer uno deshace los dos");
is(!out.excludedFromPL && !out.reversalPair && !back.reversalPair, "y quedan como estaban");

const failed = checks.filter((x) => !x.pass);
for (const x of checks)
  console.log((x.pass ? "  ✓ " : "  ✗ ") + x.n + (x.pass ? "" : "  → " + x.d));
console.log(`\n${checks.length - failed.length}/${checks.length} reconcile-reversal checks passed`);
process.exit(failed.length ? 1 : 0);
