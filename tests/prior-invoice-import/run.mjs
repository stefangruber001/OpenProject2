/* =============================================================================
   Las facturas emitidas antes de la plataforma, desde una hoja.

   `node tests/prior-invoice-import/run.mjs`

   LO QUE ESTO FIJA:
     · la plantilla vuelve a entrar por el lector y registra lo que dice;
     · el cliente se reconoce por su NIF, y si no está se crea con el nombre
       de la hoja — una sola vez aunque salga en varias filas;
     · la obra: un código que existe cuelga de ella; otra cosa queda en
       palabras;
     · el IVA se comprueba contra el total, y sin tipo se deduce sólo si un
       único tipo de la empresa lo da;
     · la segunda pasada no hace nada;
     · con la puerta cerrada en Configuración, el plan sale bloqueado.
   ========================================================================== */
import { createRequire } from "node:module";
import { deflateRawSync } from "node:zlib";
const require = createRequire(import.meta.url);
const X = require("../../site/erp-prior-invoice-import.js");
const { ERP } = require("../../site/erp-engine.js");

const checks = [];
const ok = (n, d) => checks.push({ n, pass: true, d: d || "" });
const bad = (n, d) => checks.push({ n, pass: false, d: String(d == null ? "" : d) });
const is = (cond, n, d) => (cond ? ok(n) : bad(n, d));

function freshErp() {
  const erp = new ERP("2026-11-27");
  erp.configureEntity({ legalName: "Empresa de prueba, S.L.", taxId: "B26942003" });
  return erp;
}

function xlsx(sheets) {
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const col = (n) => {
    let s = "";
    n++;
    while (n > 0) {
      const r = (n - 1) % 26;
      s = String.fromCharCode(65 + r) + s;
      n = ((n - (r + 1)) / 26) | 0;
    }
    return s;
  };
  const sheetXml = (rows) =>
    `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>` +
    rows
      .map(
        (r, i) =>
          `<row r="${i + 1}">` +
          r
            .map((c, j) => `<c r="${col(j)}${i + 1}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`)
            .join("") +
          `</row>`,
      )
      .join("") +
    `</sheetData></worksheet>`;
  const files = [["xl/workbook.xml", "<workbook/>"]].concat(
    sheets.map((rows, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(rows)]),
  );
  const crcT = [];
  for (let k = 0; k < 256; k++) {
    let c = k;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcT[k] = c >>> 0;
  }
  const crc = (b) => {
    let c = 0xffffffff;
    for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const parts = [],
    cen = [];
  let off = 0;
  for (const [name, content] of files) {
    const data = Buffer.from(content),
      comp = deflateRawSync(data),
      nb = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc(data), 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nb.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc(data), 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nb.length, 28);
    ch.writeUInt32LE(off, 42);
    parts.push(lh, nb, comp);
    cen.push(ch, nb);
    off += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(cen),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  const buf = Buffer.concat([...parts, cd, end]);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}
const HEAD = X.COLUMNS.map((c) => c.lab);
const row = (o) => X.COLUMNS.map((c) => (o[c.key] == null ? "" : String(o[c.key])));

/* ---------- 1 · la plantilla, tal cual, entra ---------- */
{
  const erp = freshErp();
  const t = X.plantilla();
  const parsed = await X.parse(xlsx([t.sheets[0].rows]));
  const plan = X.plan(erp, parsed.rows);
  is(
    plan.creates.length === 2 && !plan.errors.length && !plan.blocked,
    "la plantilla sin tocar se lee entera y sin errores",
    JSON.stringify(plan.errors),
  );
  const done = X.apply(erp, plan, "t");
  is(
    done.created === 2 && !done.failed.length,
    "…y registra sus dos facturas",
    JSON.stringify(done.failed),
  );
  const a = erp.state.invoices.find((i) => i.number === "52/26");
  const b = erp.state.invoices.find((i) => i.number === "53/26");
  is(
    a.origin === "external" &&
      a.projectId === null &&
      a.projectRef === "Reforma baño, calle Mayor 1",
    "la obra en palabras se guarda como palabras",
    JSON.stringify([a.projectId, a.projectRef]),
  );
  is(
    b.irpfCents === 30000 && b.vatCents === 42000 && b.vatBp === 2100 && b.dueDate === "2026-10-30",
    "la retención resta del total, el IVA sale al céntimo y el vencimiento se lee",
    JSON.stringify([b.irpfCents, b.vatCents, b.vatBp, b.dueDate]),
  );
  is(a.dueDate === a.date, "sin vencimiento, vence el día de la factura");
  const again = X.plan(erp, parsed.rows);
  is(
    !again.creates.length && again.unchanged.length === 2,
    "la segunda pasada no hace nada",
    JSON.stringify([again.creates.length, again.unchanged.length]),
  );
  is(
    erp.state.series.invoice ? erp.state.series.invoice.issued.length === 0 : true,
    "no se acuña ningún número propio",
  );
}

/* ---------- 2 · clientes y obras ---------- */
{
  const erp = freshErp();
  const known = erp.addParty(
    { name: "Cliente Conocido", taxId: "37733490N", roles: ["customer"] },
    "t",
  );
  erp.state.projects.push({
    id: "prj_x",
    code: "P-2026-0007",
    name: "Obra cargada",
    partyId: known.id,
  });
  const rows = [
    HEAD,
    row({
      number: "60/2026",
      date: "02/10/2026",
      customerTaxId: "37733490n",
      customerName: "Otro nombre",
      project: "P-2026-0007",
      base: "100,00",
      vatRate: "10",
      total: "110,00",
    }),
    row({
      number: "61/2026",
      date: "03/10/2026",
      customerTaxId: "12345678Z",
      customerName: "Cliente Nuevo",
      base: "200,00",
      total: "220,00",
    }),
    row({
      number: "62/2026",
      date: "04/10/2026",
      customerTaxId: "12345678Z",
      base: "300,00",
      total: "330,00",
    }),
    row({
      number: "63/2026",
      date: "05/10/2026",
      customerTaxId: "B12345674",
      base: "50,00",
      total: "60,50",
    }),
  ];
  const plan = X.plan(erp, (await X.parse(xlsx([rows]))).rows);
  const by = (n) => plan.creates.find((c) => c.number === n);
  is(
    by("60/2026").partyId === known.id,
    "un NIF que ya está es ese cliente, diga lo que diga el nombre",
  );
  is(
    by("60/2026").projectId === "prj_x" && !by("60/2026").projectRef,
    "un código de obra que existe cuelga de ella",
  );
  is(
    by("61/2026").vatBp === 1000,
    "sin tipo, el único IVA de la empresa que da el total",
    String(by("61/2026").vatBp),
  );
  is(
    by("62/2026") && !by("62/2026").partyId,
    "un NIF nuevo sin nombre vale si otra fila ya lo nombra",
  );
  is(
    plan.errors.some((e) => e.row === 5 && /nombre/.test(e.msg)),
    "un NIF nuevo que ninguna fila nombra no entra",
    JSON.stringify(plan.errors),
  );
  const n0 = erp.state.parties.length;
  X.apply(erp, plan, "t");
  is(
    erp.state.parties.length === n0 + 1,
    "el cliente nuevo se crea una sola vez aunque salga en dos filas",
  );
  const nuevo = erp.state.parties.find((p) => p.taxId === "12345678Z");
  is(
    nuevo && nuevo.name === "Cliente Nuevo" && nuevo.roles.includes("customer"),
    "…con el nombre y el NIF de la hoja",
  );
}

/* ---------- 3 · lo que no entra ---------- */
{
  const erp = freshErp();
  erp.state.packagesSent.push({ quarter: "2026-Q3", date: "2026-10-05", recipient: "gestoria" });
  const rows = [
    HEAD,
    row({
      number: "70/26",
      date: "15/09/2026",
      customerTaxId: "12345678Z",
      customerName: "A",
      base: "100",
      total: "121",
    }),
    row({
      number: "71/26",
      date: "15/10/2026",
      customerTaxId: "12345678Z",
      customerName: "A",
      base: "100",
      vatRate: "21",
      total: "110",
    }),
    row({
      number: "72/26",
      date: "15/10/2026",
      customerTaxId: "123",
      customerName: "A",
      base: "100",
      total: "121",
    }),
    row({
      number: "73/26",
      date: "15/12/2026",
      customerTaxId: "12345678Z",
      customerName: "A",
      base: "100",
      total: "121",
    }),
    row({
      number: "74/26",
      date: "15/10/2026",
      customerTaxId: "12345678Z",
      customerName: "A",
      base: "100",
      total: "111,20",
    }),
    row({ number: "75/26", date: "15/10/2026", customerName: "A", base: "100", total: "121" }),
    row({
      number: "76/26",
      date: "15/10/2026",
      customerTaxId: "B26942003",
      customerName: "Yo",
      base: "100",
      total: "121",
    }),
  ];
  const plan = X.plan(erp, (await X.parse(xlsx([rows]))).rows);
  const why = (r) => (plan.errors.find((e) => e.row === r) || {}).msg || "";
  is(
    /2026-Q3/.test(why(2)),
    "un trimestre ya enviado a la gestoría se refusa por su nombre",
    why(2),
  );
  is(/total sería/.test(why(3)), "un tipo que no da el total se refusa con las cuentas", why(3));
  is(/no es válido/.test(why(4)), "un NIF inválido no entra", why(4));
  is(/posterior/.test(why(5)), "una fecha futura no entra", why(5));
  is(/qué IVA/.test(why(6)), "un total que ningún tipo explica pide el IVA %", why(6));
  is(/falta el NIF/.test(why(7)), "sin NIF no entra", why(7));
  is(/propia empresa/.test(why(8)), "una factura a uno mismo no entra", why(8));
  is(!plan.creates.length, "…y ninguna de ellas se crea");
}

/* ---------- 4 · la puerta cerrada ---------- */
{
  const erp = freshErp();
  erp.configureEntity({ allowPriorInvoices: false });
  const t = X.plantilla();
  const plan = X.plan(erp, (await X.parse(xlsx([t.sheets[0].rows]))).rows);
  is(
    /Configuración/.test(plan.blocked || ""),
    "apagada en Configuración, la carga sale bloqueada y dice dónde",
  );
  let threw = false;
  try {
    X.apply(erp, plan, "t");
  } catch (e) {
    threw = true;
  }
  is(threw && !erp.state.invoices.length, "…y aplicarla no registra nada");
}

/* ---------- 5 · sin encabezados ---------- */
{
  let msg = "";
  try {
    await X.parse(xlsx([[["hola"], ["mundo"]]]));
  } catch (e) {
    msg = e.message;
  }
  is(/plantilla/.test(msg), "una hoja sin las columnas manda a la plantilla", msg);
}

/* ---------- report ---------- */
const failed = checks.filter((c) => !c.pass);
console.log("\n──── facturas emitidas anteriores ────\n");
for (const c of checks) console.log(`${c.pass ? "✓" : "✗"} ${c.n}${c.d ? `  → ${c.d}` : ""}`);
console.log(
  `\n${checks.length - failed.length}/${checks.length} prior-invoice import checks passed`,
);
process.exit(failed.length ? 1 : 0);
