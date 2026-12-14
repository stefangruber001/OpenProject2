/* =============================================================================
   «Corregir factura» — una factura de proveedor se corrige en su sitio.

   `node tests/bill-correction/run.mjs`

   Los dos casos del 14/12: Luengo nº 7 (alquiler sin la retención, total
   correcto y ya pagado) y Bon Preu (número leído mal, 21 € de IVA en vez del
   21 %, sin NIF).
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

function book() {
  const erp = new ERP("2026-12-14");
  erp.configureEntity({ legalName: "Empresa de prueba", taxId: "B26942003" });
  const luengo = erp.addParty(
    { name: "Luengo Sanchez C.B.", roles: ["supplier"], taxId: "E12345674" },
    "t",
  );
  const bonpreu = erp.addParty({ name: "Bon Preu SAU", roles: ["supplier"] }, "t");
  return { erp, luengo, bonpreu };
}

/* ---------- Luengo nº 7: se añade la retención, el total y el pago no se mueven ---------- */
{
  const { erp, luengo } = book();
  const b = erp.registerBill(
    {
      supplierId: luengo.id,
      number: "7",
      date: "2026-10-01",
      baseCents: 75000,
      vatBp: 2100,
      vatCents: 1500,
      allocations: [{ overheadCategory: "rent", kind: "other", amountCents: 75000 }],
    },
    "t",
  );
  erp.payBills(
    {
      amountCents: 76500,
      movementId: "mov_banco",
      billAllocations: [{ billId: b.id, amountCents: 76500 }],
    },
    "t",
  );
  erp.correctBill(
    b.id,
    { vatCents: 15750, irpfBp: 1900, irpfCents: 14250, irpfKind: "rent", expectTotalCents: 76500 },
    "t",
  );
  is(
    [b.baseCents, b.vatCents, b.irpfBp, b.irpfCents, b.totalCents].join("/") ===
      "75000/15750/1900/14250/76500",
    "Luengo 7: 750 + 157,50 − 142,50 = 765,00",
    [b.baseCents, b.vatCents, b.irpfBp, b.irpfCents, b.totalCents].join("/"),
  );
  is(erp.withholdingKindOf(b) === "rent", "como alquiler (modelo 115)", erp.withholdingKindOf(b));
  is(
    erp.billOutstandingCents(b.id) === 0,
    "sigue pagada: el pago y el banco no cambian",
    erp.billOutstandingCents(b.id),
  );
  is(b.allocations[0].amountCents === 75000, "el reparto se queda");
  const audit = erp.state.audit.filter((a) => a.action === "correctBill").pop();
  is(
    audit && /IRPF 0\.00\/142\.50/.test(audit.ref),
    "la auditoría guarda antes y después",
    audit && audit.ref,
  );
  throwsLike(
    () => erp.correctBill(b.id, { baseCents: 80000 }, "t"),
    /paid/,
    "pagada: el total no puede cambiar",
  );
}

/* ---------- Bon Preu: número, IVA y NIF ---------- */
{
  const { erp, bonpreu } = book();
  const b = erp.registerBill(
    {
      supplierId: bonpreu.id,
      number: "Data factura Divisa",
      date: "2026-10-31",
      baseCents: 35537,
      vatBp: 2100,
      vatCents: 2100,
      allocations: [
        { overheadCategory: "office", kind: "material", amountCents: 35537, note: "Compra" },
      ],
    },
    "t",
  );
  is(b.totalCents === 37637 && b.supplierTaxId === "", "registrada mal: 376,37 y sin NIF");
  erp.updateParty(bonpreu.id, { taxId: "A08665838" }, "t");
  erp.correctBill(
    b.id,
    {
      number: "VEB-26446371",
      vatBp: 2100,
      vatCents: 7463,
      dueDate: "2026-10-31",
      expectTotalCents: 43000,
      refreshSupplier: true,
    },
    "t",
  );
  is(
    [b.number, b.vatCents, b.totalCents, b.dueDate, b.supplierTaxId].join("|") ===
      "VEB-26446371|7463|43000|2026-10-31|A08665838",
    "Bon Preu: VEB-26446371, IVA 74,63, total 430,00, NIF en la factura",
    [b.number, b.vatCents, b.totalCents, b.dueDate, b.supplierTaxId].join("|"),
  );
  is(
    b.allocations[0].note === "Compra" && b.allocations[0].amountCents === 35537,
    "el reparto y su nota se quedan",
  );
}

/* ---------- lo que se rechaza ---------- */
{
  const { erp, bonpreu } = book();
  const mk = (number, baseCents) =>
    erp.registerBill(
      {
        supplierId: bonpreu.id,
        number,
        date: "2026-11-10",
        baseCents,
        vatBp: 2100,
        allocations: [
          { overheadCategory: "office", kind: "material", amountCents: baseCents - 1000 },
          { overheadCategory: "fuel", kind: "other", amountCents: 1000 },
        ],
      },
      "t",
    );
  const a = mk("A-1", 10000);
  mk("A-2", 5000);
  throwsLike(
    () => erp.correctBill(a.id, { vatBp: 2101 }, "t"),
    /legal/,
    "un tipo de IVA que no existe",
  );
  throwsLike(
    () => erp.correctBill(a.id, { number: "A 2" }, "t"),
    /already/,
    "el número de otra factura del proveedor",
  );
  throwsLike(
    () => erp.correctBill(a.id, { irpfBp: 1900, irpfCents: 1000 }, "t"),
    /withholding/,
    "una retención que no sale de su tipo",
  );
  throwsLike(
    () => erp.correctBill(a.id, { vatCents: 2000, expectTotalCents: 12100 }, "t"),
    /add up/,
    "cifras que no dan el total del documento",
  );
  erp.correctBill(a.id, { baseCents: 20000 }, "t");
  is(
    a.vatCents === 4200 &&
      a.allocations.map((x) => x.amountCents).join("+") === "18000+2000" &&
      a.allocations.every((x) => x.accountCode),
    "otra base: IVA recalculado y el reparto reescalado, con su cuenta",
    a.vatCents + " " + a.allocations.map((x) => x.amountCents).join("+"),
  );
  erp.state.packagesSent = [{ quarter: "2026-Q4" }];
  throwsLike(
    () => erp.correctBill(a.id, { number: "A-9" }, "t"),
    /quarter-sent/,
    "trimestre enviado: abono",
  );
}

const failed = checks.filter((c) => !c.pass);
for (const c of checks)
  console.log((c.pass ? "  ✓ " : "  ✗ ") + c.n + (c.pass ? "" : "  → " + c.d));
console.log(`\n${checks.length - failed.length}/${checks.length} bill-correction checks passed`);
process.exit(failed.length ? 1 : 0);
