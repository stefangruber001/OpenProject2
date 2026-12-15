/* =============================================================================
   Deshacer un reintegro de efectivo, y explicar de nuevo (operador, 15/12).

   `node tests/reconcile-undo-cash/run.mjs`

   Factura 77 de Union Familiar Cala se marcó como reintegro por error y se
   deshizo: volvió a la cola, pero seguía en «Efectivo pendiente de
   justificar». Deshacer un reintegro lo deshace del todo, y una marca vieja
   que un deshacer anterior dejó atrás no cuenta.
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
    { accountingDate: "2026-11-18", concept: "TRANSFERENCIAS Factura 77", amountCents: -16940 },
    { accountingDate: "2026-11-19", concept: "RETIRADA CAJERO", amountCents: -20000 },
    { accountingDate: "2026-11-20", concept: "INGRESO EFECTIVO", amountCents: 5000 },
  ],
  "t",
);
const mv = (re) => erp.state.movements.find((m) => re.test(m.concept));
const f77 = mv(/Factura 77/),
  atm = mv(/CAJERO/),
  dep = mv(/INGRESO/);
const openCash = () => erp.openCashWithdrawals(acc.id).map((m) => m.id);
const queue = () => erp.unreconciledMovements(null, null, acc.id).map((m) => m.id);

erp.markCashWithdrawal(f77.id, "t");
is(
  openCash().includes(f77.id) && !queue().includes(f77.id),
  "marcado: en efectivo, fuera de la cola",
);
erp.unexplainMovement(f77.id, "t");
is(!openCash().includes(f77.id), "deshecho: ya no está en «Efectivo pendiente»", openCash());
is(queue().includes(f77.id), "deshecho: vuelve a la cola");
is(!f77.cashWithdrawal, "y no le queda la marca");

/* The state an older build left in production: flag kept, line in the queue. */
f77.cashWithdrawal = { at: "2026-11-30", by: "t" };
is(!openCash().includes(f77.id), "una marca vieja en una línea de la cola no cuenta");
erp.classifyMovement(f77.id, "salary", "t");
is(
  !openCash().includes(f77.id) && !f77.cashWithdrawal,
  "clasificarla de nuevo borra la marca vieja",
);
erp.unexplainMovement(f77.id, "t");

/* A withdrawal with a return tied to it: undoing the withdrawal unties the return. */
erp.markCashWithdrawal(atm.id, "t");
erp.markCashReturn(dep.id, atm.id, "t");
is(erp.cashWithdrawalState(atm.id).returnedCents === 5000, "la devolución cuenta");
erp.unexplainMovement(atm.id, "t");
is(
  queue().includes(atm.id) && queue().includes(dep.id) && !dep.cashReturn,
  "deshacer el reintegro devuelve también su ingreso a la cola",
  JSON.stringify(dep),
);

/* Undoing only the return: the withdrawal stands, the return no longer counts. */
erp.markCashWithdrawal(atm.id, "t");
erp.markCashReturn(dep.id, atm.id, "t");
erp.unexplainMovement(dep.id, "t");
is(
  openCash().includes(atm.id) && erp.cashWithdrawalState(atm.id).returnedCents === 0,
  "deshacer el ingreso lo desata del reintegro, que sigue abierto",
);

const failed = checks.filter((c) => !c.pass);
for (const c of checks) console.log(`${c.pass ? "✓" : "✗"} ${c.n}${c.d ? " — " + c.d : ""}`);
console.log(`\n${checks.length - failed.length}/${checks.length} passed`);
process.exit(failed.length ? 1 : 0);
