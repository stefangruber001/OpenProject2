/* =============================================================================
   Un documento pendiente que ya está registrado (operador, 18/12).

   `node tests/capture-already-registered/run.mjs`

   La factura 7 de Luengo (alquiler de octubre, 765 €) entró con la plantilla;
   su PDF se subió aparte y se quedó en pendientes. Registrarlo otra vez es un
   duplicado; lo correcto es adjuntarlo a la factura que ya existe.
   ========================================================================== */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ERP } = require("../../site/erp-engine.js");

const checks = [];
const is = (cond, n, d) => checks.push({ n, pass: !!cond, d: cond ? "" : String(d ?? "") });

const erp = new ERP("2026-12-18");
erp.configureEntity({ legalName: "Empresa de prueba", taxId: "B26942003" });
const luengo = erp.addParty(
  { name: "Luengo Sanchez C.B", roles: ["supplier"], taxId: "E16698854" },
  "t",
);
const other = erp.addParty({ name: "Otro SL", roles: ["supplier"], taxId: "B12345674" }, "t");
const bill = (sup, number, date) =>
  erp.registerBill(
    {
      supplierId: sup.id,
      number,
      date,
      baseCents: 75000,
      vatBp: 2100,
      vatCents: 15750,
      irpfBp: 1900,
      allocations: [{ overheadCategory: "rent", kind: "other", amountCents: 75000 }],
    },
    "plantilla",
  );
const b7 = bill(luengo, "7", "2026-10-01");
const b8 = bill(luengo, "8", "2026-11-01");
bill(other, "7", "2026-10-01");
is(b7.totalCents === 76500, "la factura 7 suma 765 €", b7.totalCents);

const cap = erp.captureDocument({ docType: "supplierInvoice", imageRef: "blob7" }, "t");
erp.confirmCapture(
  cap.id,
  {
    issuerName: "Luengo Sanchez C.B",
    issuerTaxId: "E16698854",
    docNumber: "Fac 7 contrato 24796",
    date: "2026-10-01",
    totalCents: 76500,
  },
  "t",
);

const m = erp.registeredMatchesForCapture(cap.id);
is(
  m.length === 1 && m[0].billId === b7.id,
  "reconoce la factura 7 de Luengo, sólo ésa",
  JSON.stringify(m),
);
is(m[0] && m[0].byNumber && m[0].byTotal && m[0].byDate, "por número, importe y fecha");

/* Not offered: another supplier, a number that is part of another number. */
const cap2 = erp.captureDocument({ docType: "supplierInvoice", imageRef: "blob2" }, "t");
erp.confirmCapture(
  cap2.id,
  {
    issuerName: "Luengo Sanchez C.B",
    issuerTaxId: "E16698854",
    docNumber: "Fac 17",
    date: "2026-12-01",
    totalCents: 99900,
  },
  "t",
);
is(erp.registeredMatchesForCapture(cap2.id).length === 0, "«Fac 17» no es la 7");

erp.attachCaptureToBill(cap.id, b7.id, "t");
const pending = erp.state.captured.filter((c) => !c.billId).map((c) => c.id);
is(!pending.includes(cap.id), "sale de pendientes");
is(
  b7.capId === cap.id && b7.totalCents === 76500 && b7.date === "2026-10-01",
  "la factura no cambia y lleva el documento",
);
is(
  erp.registeredMatchesForCapture(cap2.id).every((x) => x.billId !== b7.id),
  "una factura con documento ya no se ofrece",
);

let refused = "";
try {
  erp.attachCaptureToBill(cap2.id, b7.id, "t");
} catch (e) {
  refused = e.message;
}
is(
  /already has its document/.test(refused),
  "no se adjunta un segundo documento a la misma factura",
  refused,
);
refused = "";
const cap3 = erp.captureDocument(
  { docType: "supplierInvoice", imageRef: "b3", supplierId: other.id },
  "t",
);
try {
  erp.attachCaptureToBill(cap3.id, b8.id, "t");
} catch (e) {
  refused = e.message;
}
is(/another supplier/.test(refused), "ni a la factura de otro proveedor", refused);

const failed = checks.filter((x) => !x.pass);
for (const x of checks)
  console.log((x.pass ? "  ✓ " : "  ✗ ") + x.n + (x.pass ? "" : "  → " + x.d));
console.log(
  `\n${checks.length - failed.length}/${checks.length} capture-already-registered checks passed`,
);
process.exit(failed.length ? 1 : 0);
