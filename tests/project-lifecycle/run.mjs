/* =============================================================================
   B3 · borrar una obra vacía · B5 · «finalizada» al 100 %.

   `node tests/project-lifecycle/run.mjs`
   ========================================================================== */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ERP } = require("../../site/erp-engine.js");

const checks = [];
const is = (cond, n, d) => checks.push({ n, pass: !!cond, d: cond ? "" : String(d ?? "") });

function accepted() {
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
  const bud = erp.createBudget({ partyId: cust.id, vatBp: 1000 });
  const ch = erp.addChapter(bud.id, { name: "Baño" });
  for (const [desc, eur] of [
    ["Alicatado", 1000],
    ["Sanitarios", 500],
  ])
    erp.addLine(bud.id, ch.id, {
      code: desc.slice(0, 3),
      desc,
      unit: "ud",
      qtyMilli: 1000,
      priceCents: eur * 100,
      costCents: 0,
    });
  const v = erp.currentVersion(bud.id);
  erp.issueVersion(bud.id, { channel: "email" });
  erp.acceptVersion(bud.id, v.id, { evidenceRef: "aceptacion.pdf" });
  const prj = erp.createProjectFromAcceptance(bud.id, "t");
  const lines = erp.currentVersion(bud.id).chapters.flatMap((c) => c.lines);
  return { erp, bud, prj, cust, lines };
}

/* ---------- B3 · una obra recién abierta y sin nada se puede borrar ---------- */
{
  const { erp, bud, prj } = accepted();
  is(
    erp.projectDeleteBlock(prj.id) === null,
    "una obra sin contrato ni nada se puede borrar",
    erp.projectDeleteBlock(prj.id),
  );
  erp.state.plans = { [prj.id]: { tasks: [] } };
  erp.deleteProject(prj.id, "t");
  is(!erp.state.projects.some((p) => p.id === prj.id), "borrada, ya no está");
  is(!(prj.id in erp.state.plans), "su planificación se va con ella");
  is(!!erp.budget(bud.id).acceptedVersionId, "el presupuesto sigue aceptado");
  const again = erp.createProjectFromAcceptance(bud.id, "t");
  is(again && again.budgetId === bud.id, "y puede volver a abrir su obra");
  is(
    erp.state.audit.some((a) => a.action === "deleteProject"),
    "queda en la auditoría",
  );
}

/* ---------- B3 · lo que la impide ---------- */
{
  const { erp, prj, lines } = accepted();
  erp.markLineProgress(prj.id, lines[0].id, { pct: 10 }, "t");
  is(
    erp.projectDeleteBlock(prj.id) === "has-progress",
    "con avance no se borra",
    erp.projectDeleteBlock(prj.id),
  );
}
{
  const { erp, prj } = accepted();
  const sup = erp.addParty({ name: "Proveedor", roles: ["supplier"], taxId: "B19954973" }, "t");
  erp.configureEntity({ requireCostSubpartida: false });
  erp.registerBill(
    {
      supplierId: sup.id,
      number: "F-1",
      baseCents: 10000,
      vatCents: 2100,
      allocations: [{ projectId: prj.id, kind: "material", amountCents: 10000 }],
    },
    "t",
  );
  is(
    erp.projectDeleteBlock(prj.id) === "has-records",
    "con un coste imputado no se borra",
    erp.projectDeleteBlock(prj.id),
  );
  let threw = false;
  try {
    erp.deleteProject(prj.id, "t");
  } catch (e) {
    threw = true;
  }
  is(
    threw && erp.state.projects.some((p) => p.id === prj.id),
    "y el motor se niega aunque se intente",
  );
}
{
  const { erp, prj } = accepted();
  prj.contractId = "con_x";
  is(
    erp.projectDeleteBlock(prj.id) === "has-contract",
    "con contrato no se borra",
    erp.projectDeleteBlock(prj.id),
  );
}

/* ---------- B5 · al 100 % está finalizada, sin cerrarla ---------- */
{
  const { erp, prj, lines } = accepted();
  is(!erp.projectFinished(prj.id), "sin avance no está finalizada");
  erp.markLineProgress(prj.id, lines[0].id, { pct: 100 }, "t");
  is(!erp.projectFinished(prj.id), "con una línea de dos, tampoco");
  erp.markLineProgress(prj.id, lines[1].id, { pct: 100 }, "t");
  is(erp.projectFinished(prj.id), "al 100 % está finalizada");
  is(!erp.project(prj.id).closed, "sin cerrarla: el cierre sigue siendo una decisión");
  erp.markLineProgress(prj.id, lines[1].id, { pct: 80 }, "t");
  is(!erp.projectFinished(prj.id), "si se reabre una línea, vuelve a estar en curso");
}

/* ---------- 14/12 · un presupuesto que nunca se envió se puede eliminar ---------- */
{
  const { erp, cust } = accepted();
  const draft = erp.createBudget({ partyId: cust.id, vatBp: 1000 });
  erp.state.visits.push({ id: "vis_e2e", budgetId: draft.id });
  is(
    erp.budgetDeleteBlock(draft.id) === null,
    "un borrador se puede eliminar",
    erp.budgetDeleteBlock(draft.id),
  );
  erp.deleteBudget(draft.id, "t");
  is(!erp.state.budgets.some((b) => b.id === draft.id), "eliminado");
  is(
    erp.state.visits.find((v) => v.id === "vis_e2e").budgetId === null,
    "la visita de la que salió queda libre para otro presupuesto",
  );
}
{
  const { erp, cust } = accepted();
  const sent = erp.createBudget({ partyId: cust.id, vatBp: 1000 });
  const ch = erp.addChapter(sent.id, { name: "X" });
  erp.addLine(sent.id, ch.id, {
    code: "PRU",
    desc: "Partida de prueba",
    unit: "ud",
    qtyMilli: 1000,
    priceCents: 10000,
    costCents: 0,
  });
  erp.issueVersion(sent.id, { channel: "email" });
  is(
    erp.budgetDeleteBlock(sent.id) === "issued",
    "uno enviado al cliente no se elimina",
    erp.budgetDeleteBlock(sent.id),
  );
}
{
  const { erp, bud } = accepted();
  is(
    erp.budgetDeleteBlock(bud.id) === "accepted",
    "uno aceptado no se elimina",
    erp.budgetDeleteBlock(bud.id),
  );
}

const failed = checks.filter((c) => !c.pass);
for (const c of checks)
  console.log((c.pass ? "  ✓ " : "  ✗ ") + c.n + (c.pass ? "" : "  → " + c.d));
console.log(`\n${checks.length - failed.length}/${checks.length} project-lifecycle checks passed`);
process.exit(failed.length ? 1 : 0);
