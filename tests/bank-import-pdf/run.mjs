// =============================================================================
// Bank statement import: the PDF shape. A real page of text, through the same
// module the browser loads (site/erp-import-pdf.js), into the same
// previewImport/importMovements the .xlsx path uses — so a statement that
// does not add up is refused whichever file format it arrived in, and a
// statement that does is read the same either way.
//
// Fixture: tests/fixtures/bbva-extracto.pdf, built by
// tests/fixtures/make-bbva-pdf-fixture.py from the SHAPE of a real BBVA
// "Extracto integral" — never the tenant's actual export (see that script's
// header for why). Same account as bbva-cuenta.xlsx, an overlapping period,
// the OTHER shape the bank produces: printed text with wrapped concepts and
// an " EUR" suffix on every amount, instead of a spreadsheet's typed cells.
//
// pdfjs-dist ships a Node build (tests/ocr-spike/measure.mjs already uses
// it) — the browser gets the vendored copy via ErpOcr.loadPdfjs(), this test
// gets the npm one, and erp-import-pdf.js's parseBbvaPdf is written to not
// care which.
// Run: node tests/bank-import-pdf/run.mjs
// =============================================================================
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const {
  parseBbvaPdf,
  pdfLines,
  groupLines,
  parseRowGroup,
} = require("../../site/erp-import-pdf.js");
const { toCents, toIsoDate } = require("../../site/erp-import.js");
const { ERP } = require("../../site/erp-engine.js");
const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

const checks = [];
const assert = (cond, name, detail) =>
  checks.push({ name, pass: !!cond, detail: cond ? "" : String(detail || "") });

const buf = readFileSync(new URL("../fixtures/bbva-extracto.pdf", import.meta.url));
const parsed = await parseBbvaPdf(new Uint8Array(buf), pdfjs);

assert(
  parsed.rows.length === 16 && parsed.skipped === 0,
  "sixteen movements, nothing skipped — the repeated column headers on pages 2 and 3 are not rows",
  `${parsed.rows.length}/${parsed.skipped}`,
);
assert(
  parsed.rows[0].accountingDate === "2026-02-11" &&
    parsed.rows[parsed.rows.length - 1].accountingDate === "2026-06-26",
  "the newest-first PDF is turned round into a ledger, same as the .xlsx path",
  `${parsed.rows[0].accountingDate} → ${parsed.rows[parsed.rows.length - 1].accountingDate}`,
);

// The header comment's whole point: pdf.js hands back one item per
// text-showing operator — several per printed row — and pdfLines has to
// group them back onto their shared baseline before a row means anything.
const doc1 = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: true }).promise;
const rawItems1 = (await (await doc1.getPage(1)).getTextContent()).items.length;
const pages = await pdfLines(new Uint8Array(buf), pdfjs);
assert(
  rawItems1 > pages[0].length,
  "several raw text-showing items per page collapse into far fewer reconstructed lines",
  `${rawItems1} items → ${pages[0].length} lines`,
);
assert(
  pages.length === 3,
  "the fixture's three pages are read as three, not concatenated into one",
  pages.length,
);

// A wrapped concept, reassembled across its own continuation lines with no
// date and no amount of its own to identify it by.
const transfer = parsed.rows.find((r) => r.concept.includes("INMOBILIARIA DE PRUEBA"));
assert(
  transfer &&
    transfer.concept ===
      "TRANSFERENCIA A FAVOR DE INMOBILIARIA DE PRUEBA SL FACTURA 20/26 CLIENTE DE PRUEBA",
  "a three-line wrapped concept reassembles as one string, in order",
  transfer && transfer.concept,
);
assert(
  transfer && transfer.amountCents === 55327,
  "…and its amount is unaffected by the wrap",
  transfer && transfer.amountCents,
);

// THE BUG THIS FIXTURE WAS BUILT TO CATCH: a multi-page export reprints its
// column headers at the top of every page. Naive "everything after the
// first date belongs to that row" grouping swallowed page 2's own header
// into the concept of whichever movement fell last on page 1.
const nominas = parsed.rows.filter((r) => r.concept.includes("NOMINA ABRIL"));
assert(
  nominas.length === 2 && nominas.every((r) => !/F\. OPERACION|CONCEPTO|SALDO/.test(r.concept)),
  "a page-boundary row's concept never swallows the next page's repeated header",
  JSON.stringify(nominas.map((r) => r.concept)),
);
assert(
  nominas.every((r) => r.amountCents === -50000),
  "…and two identical payroll lines on one day are still two movements, not a duplicate merged early",
  JSON.stringify(nominas.map((r) => r.amountCents)),
);

// A short, unwrapped, single-line row — the parser is not tuned to expect a wrap.
const fuel = parsed.rows.find((r) => r.concept.includes("COMBUSTIBLES"));
assert(
  fuel && fuel.amountCents === -8215 && fuel.concept.includes("GASOLINERA DE PRUEBA"),
  "a two-line row and a one-line row parse by the same rule",
  fuel && JSON.stringify(fuel),
);

// The running balance chain — PK7-A's own arithmetic, read off a PDF this time.
let chainBreaks = 0;
for (let i = 1; i < parsed.rows.length; i++)
  if (parsed.rows[i - 1].balanceCents + parsed.rows[i].amountCents !== parsed.rows[i].balanceCents)
    chainBreaks++;
assert(chainBreaks === 0, "the running balance chain closes on every row", chainBreaks);

// ---- into the engine, exactly as the screen will do it, exactly as the .xlsx path does --------
const e = new ERP("2026-07-01");
const acc = e.addBankAccount({ name: "BBVA", kind: "bank" }, "bo");
const pv = e.previewImport(acc.id, parsed.rows);
assert(
  pv.statement && pv.statement.closes,
  "111: the PDF's own saldos join up — opening + Σ = closing, same assertion as the .xlsx path",
  JSON.stringify(pv.statement),
);
assert(
  pv.fresh.length === 16 && pv.duplicates.length === 0,
  "first preview: all sixteen are fresh",
  JSON.stringify({ f: pv.fresh.length, d: pv.duplicates.length }),
);
e.importMovements(acc.id, pv.fresh, "bo", { statement: pv.statement });
assert(e.state.movements.length === 16, "imported once", e.state.movements.length);
assert(
  e.accountBalanceCents(acc.id) === pv.statement.closingCents,
  "111: after the import the account equals the PDF's own closing balance, to the cent",
  `${e.accountBalanceCents(acc.id)} vs ${pv.statement.closingCents}`,
);
assert(
  e.state.bankAccounts.find((a) => a.id === acc.id).openingCents === pv.statement.openingCents,
  "111: …because the opening balance came off the PDF, same as it comes off the .xlsx",
);

// THE NEGATIVE CONTROL THE PLAN NAMES: re-importing the same PDF is
// sixteen duplicates, not sixteen new movements.
const pv2 = e.previewImport(acc.id, parsed.rows);
assert(
  pv2.fresh.length === 0 && pv2.duplicates.length === 16,
  "re-importing the SAME PDF: sixteen duplicates, zero fresh",
  JSON.stringify({ f: pv2.fresh.length, d: pv2.duplicates.length }),
);

// A statement that does not add up is refused — proved on PDF-sourced rows,
// not just on the .xlsx fixture PK7-A already covers, so the PDF path gets
// no exemption from defect 111's protection.
const holedRows = parsed.rows.filter((_, i) => i !== 4);
const e2 = new ERP("2026-07-01");
const acc2 = e2.addBankAccount({ name: "BBVA", kind: "bank" }, "bo");
const pv3 = e2.previewImport(acc2.id, holedRows);
assert(
  !pv3.statement.closes,
  "111: dropping one PDF row breaks the chain",
  JSON.stringify(pv3.statement),
);
let refused = null;
try {
  e2.importMovements(acc2.id, holedRows, "bo", { statement: pv3.statement });
} catch (err) {
  refused = err.message;
}
assert(refused, "111: a PDF import that does not add up is refused", refused);
assert(e2.state.movements.length === 0, "…and nothing is written, not even the opening balance");

// A date-led line with no readable money on it is counted, not dropped —
// same contract as the .xlsx parser's `skipped`. Exercised directly against
// parseRowGroup/groupLines, the same units parseBbvaPdf itself calls.
assert(
  parseRowGroup(["31/12/2026", "MOVIMIENTO SIN IMPORTE LEGIBLE"]) === null,
  "a date-led row with no readable amount parses to null, not a row with amountCents: NaN",
);
const groups = groupLines([
  ["FECHA", "CONCEPTO", "31/12/2026", "SIN IMPORTE", "01/01/2027", "COMPRA -1,00 EUR"],
]);
assert(
  groups.length === 2 && groups[0][0] === "31/12/2026" && groups[1][0] === "01/01/2027",
  "groupLines: preamble before the first date is dropped, and each date starts its own group",
  JSON.stringify(groups),
);

/* ---- A TRAILING ZERO THE BANK DOES NOT PRINT -------------------------------
 *
 * BBVA trims it: «-427,5 EUR» is 427,50 and «2.311,1 EUR» is 2.311,10. The
 * money pattern used to insist on two decimals, so it did not see those
 * amounts at all — and the damage was not a missing row, it was a WRONG one.
 * With the amount unmatched, the first money token on the line became the
 * running BALANCE, so the movement was imported with the balance as its
 * amount, usually sign-flipped: a charge of 2.729,40 arrived as a credit of
 * 8.301,21. The balance then came out null, and one null balance anywhere
 * turns off the opening+movements=closing check for the entire statement —
 * so the guard built to catch exactly this was disabled by the same defect.
 *
 * Found on a real statement of 74 rows: 10 amounts wrong, 13 balances
 * missing, net +41.134,51 against a true +381,26. Asserted here at the unit
 * the PDF path actually uses, because the generated fixture prints every
 * figure with two decimals and therefore could never have caught it.
 */
{
  const one = parseRowGroup(["20/10/2026 20/10/2026 00326 -2.729,4 EUR 8.301,21 EUR"]);
  assert(
    one && one.amountCents === -272940,
    "a one-decimal amount is the AMOUNT, not the balance standing in for it",
    one && one.amountCents,
  );
  assert(
    one && one.balanceCents === 830121,
    "…and the balance still reads, so the statement check is not disabled",
    one && one.balanceCents,
  );
  const bal = parseRowGroup(["13/10/2026 13/10/2026 00919 -16,42 EUR 1.584,3 EUR"]);
  assert(
    bal && bal.amountCents === -1642 && bal.balanceCents === 158430,
    "a one-decimal BALANCE reads too — it used to come back null and switch the check off",
    bal && `${bal.amountCents} / ${bal.balanceCents}`,
  );
  const two = parseRowGroup(["06/10/2026 06/10/2026 00007 2.311,1 EUR 3.030,95 EUR"]);
  assert(
    two && two.amountCents === 231110,
    "a one-decimal credit keeps its sign and its size",
    two && two.amountCents,
  );
  // And the two-decimal shape every other row uses is untouched.
  const std = parseRowGroup(["22/10/2026 22/10/2026 00919 -13,79 EUR 3.728,28 EUR"]);
  assert(
    std && std.amountCents === -1379 && std.balanceCents === 372828,
    "the ordinary two-decimal row is unchanged",
    std && `${std.amountCents} / ${std.balanceCents}`,
  );
}

// ---- the value parsers this module reuses, at their edges (shared with the .xlsx path) ------
assert(toIsoDate("11/2/2026") === "2026-02-11", "single-digit month pads, same as the .xlsx path");
assert(
  toCents("1.234,56") === 123456,
  "«1.234,56» is still 1234,56 euros when it arrives as PDF text",
);

// =============================================================================
// THE CARD LISTING — BBVA's other PDF, «Listado de movimientos de tarjeta».
// The client's two real listings were REFUSED by the statement reader («no
// he encontrado ningún movimiento con fecha»): ISO dates, no balance, a type
// column. The fixture reproduces that shape with invented values; see
// tests/fixtures/make-bbva-card-pdf-fixture.py for every trap it carries.
{
  const { pdfItemLines, parseCardListing } = require("../../site/erp-import-pdf.js");
  const cbuf = readFileSync(new URL("../fixtures/bbva-tarjeta.pdf", import.meta.url));
  const card = await parseBbvaPdf(new Uint8Array(cbuf), pdfjs);
  assert(
    card.layout === "card",
    "card: the listing is recognised as a card, not refused",
    card.layout,
  );
  assert(
    card.rows.length === 54 && card.skipped === 0,
    "card: every movement on both pages read, the repeated header on page 2 is not one",
    `${card.rows.length}/${card.skipped}`,
  );
  assert(
    card.card.last4 === "1234" && card.card.holder === "TITULAR DE PRUEBA",
    "card: which card and whose, from the header",
    JSON.stringify(card.card),
  );
  const sum = card.rows.reduce((a, r) => a + r.amountCents, 0);
  assert(
    card.card.verified && card.card.totalCents === sum && sum === 21334,
    "card: the rows add up to the «Importe total» the bank prints — the format's completeness check",
    `${sum} vs ${card.card.totalCents}`,
  );
  const find = (c) => card.rows.find((r) => r.concept === c);
  assert(
    find("COMPRA FACIL SL") && find("COMPRA FACIL SL").opCode === "Compra",
    "card: a merchant called «COMPRA…» stays a concept — cells go to the column they sit under",
    JSON.stringify(find("COMPRA FACIL SL")),
  );
  assert(
    find("MATERIALES DE OBRA SUMINISTROS DEL VALLES") &&
      find("MATERIALES DE OBRA SUMINISTROS DEL VALLES").amountCents === -123456,
    "card: a wrapped concept is joined back, and «1.234,56» is 1.234,56",
  );
  assert(
    find("ESTACION DE SERVICIO").amountCents === -5000,
    "card: «50,0 EUR» — the trimmed zero — is 50,00",
  );
  assert(
    card.rows.filter((r) => r.concept === "TOT DEGUSTACIO").length === 2,
    "card: two identical purchases on one day are two movements",
  );
  const dates = card.rows.map((r) => r.accountingDate);
  assert(
    dates.every((d, i) => i === 0 || dates[i - 1] <= d) && dates[dates.length - 1] === "2026-11-26",
    "card: sorted oldest first — the pending block printed at the top lands at the end",
    dates.slice(-3).join(","),
  );
  const rep = card.rows.filter((r) => r.cardRepayment);
  assert(
    rep.length === 2 &&
      rep.every((r) => r.concept === "RECIBO MES ANTERIOR" && r.amountCents > 0) &&
      card.repayments === 2,
    "card: «RECIBO MES ANTERIOR» is flagged as the card being paid off, not a purchase",
  );
  assert(
    card.rows.every(
      (r) => r.card === "…1234" && r.merchantText === r.concept && r.balanceCents === null,
    ),
    "card: every row names its card, carries the merchant for the rules (BNK-05), and no balance",
  );

  /* THE GUARD. One movement lost in the reading — here, deleted from the
     item lines — and the listing no longer adds up to its own total. Nothing
     may be imported from it. */
  const pages = await pdfItemLines(new Uint8Array(cbuf), pdfjs);
  const at = pages[0].findIndex((l) => l.items.some((i) => i.str === "BRICO SANT BOI"));
  pages[0].splice(at, 1);
  let refused = "";
  try {
    parseCardListing(pages);
  } catch (err) {
    refused = err.message;
  }
  assert(
    /suman 213,34 € y los que he leído suman 226,31 €/.test(refused),
    "card: a listing that does not add up to its printed total is refused, with both figures",
    refused || "not refused",
  );

  /* It lands on a card account through the same door as any statement, and
     the same file imported twice is all duplicates the second time. */
  const ec = new ERP("2026-11-27");
  const visa = ec.addBankAccount({ name: "Visa de prueba", kind: "card" }, "bo");
  const pv = ec.previewImport(visa.id, card.rows);
  const made = ec.importMovements(visa.id, pv.fresh, "bo");
  assert(
    made.length === 54 && made.every((m) => m.card === "…1234"),
    "card: imported onto the card account, 54 movements",
  );
  assert(
    ec.previewImport(visa.id, card.rows).fresh.length === 0,
    "card: the same listing again is all duplicates",
  );
}
// =============================================================================
// THE «MOVIMIENTOS» LISTING — the account as BBVA's web exports it today.
// The client's real export read every amount and balance to the cent and filed
// almost every DESCRIPTION against the wrong movement: the text is centred on
// the date line, so its first line sits above the date. The fixture
// reproduces that shape with invented values; see
// tests/fixtures/make-bbva-movimientos-pdf-fixture.py for every trap it carries.
{
  const { pdfLines, groupLines, parseRowGroup } = require("../../site/erp-import-pdf.js");
  const mbuf = readFileSync(new URL("../fixtures/bbva-movimientos.pdf", import.meta.url));
  const mv = await parseBbvaPdf(new Uint8Array(mbuf), pdfjs);
  assert(
    mv.layout === "movimientos" && mv.rows.length === 36 && mv.skipped === 0,
    "movimientos: recognised, every movement on all three pages read, no header taken for one",
    `${mv.layout}/${mv.rows.length}/${mv.skipped}`,
  );
  const breaks = mv.rows.filter(
    (r, i) => i > 0 && r.balanceCents !== mv.rows[i - 1].balanceCents + r.amountCents,
  );
  assert(
    breaks.length === 0 &&
      mv.rows[0].balanceCents - mv.rows[0].amountCents === 1234567 &&
      mv.rows[mv.rows.length - 1].balanceCents === 1331438,
    "movimientos: oldest first, every balance joins the next, 12.345,67 opens and 13.314,38 closes",
    `${breaks.length} breaks`,
  );

  /* THE TRAP, proved present: the statement reader's rule («a line after a
     date belongs to that date») on this same file hands each movement the
     next one's opening line. If this stops failing, the fixture stopped
     carrying the shape that broke the real file. */
  const naive = groupLines(await pdfLines(new Uint8Array(mbuf), pdfjs))
    .map(parseRowGroup)
    .filter(Boolean);
  assert(
    naive.some((r) => r.amountCents === -100430 && /TRANSFERENCIA RECIBIDA/.test(r.concept)),
    "movimientos: the fixture carries the trap — read the old way, a payment says «TRANSFERENCIA RECIBIDA»",
  );

  const at = (cents) => mv.rows.filter((r) => r.amountCents === cents);
  const pay = at(-100430)[0];
  assert(
    pay && pay.observations === "TRANSFERENCIA REALIZADA" && pay.merchantText === "FACTURA 005",
    "movimientos: a payment says what it is and to what, and nothing of its neighbours",
    JSON.stringify(pay),
  );
  const payroll = at(-450000)[0];
  assert(
    payroll && payroll.concept === "PAGO DE NOMINAS NOMINA SEPTIEMBRE",
    "movimientos: the payroll keeps its own words, not the card payment printed above it",
    payroll && payroll.concept,
  );
  const shop = at(-2342)[0];
  assert(
    shop &&
      shop.observations === "PAGO CON TARJETA EN HOGAR, BRICOLAJE, JARDINERIA Y MASCOTA" &&
      shop.merchantText === "ALMACEN CONSTR.-PRUEBA ES" &&
      shop.card === "…8765",
    "movimientos: a card payment — both 8 pt lines, the shop (and its continuation) for the rules, the card",
    JSON.stringify(shop),
  );
  assert(
    at(-3208)[0].card === "…8765" &&
      at(-3208)[0].merchantText === "LA PLATAFORMA SANT JUST DESVERN ES",
    "movimientos: a masked card number («************8765») names the same card",
    JSON.stringify(at(-3208)[0]),
  );
  assert(
    at(-100000)[0].card === "…4321" && at(-390)[0].card === "…4321",
    "movimientos: a cash withdrawal's card is the line's FIRST token, not the ATM id at its end",
    `${at(-100000)[0].card}/${at(-390)[0].card}`,
  );
  assert(
    at(-390).length === 1 && at(-100430).length === 1,
    "movimientos: «-3,9 EUR» and «-1.004,3 EUR» — the trimmed zero — are 3,90 and 1.004,30",
  );
  const settle = mv.rows.filter((r) => r.concept === "ADEUDO MENSUAL DE TARJETA");
  assert(
    settle.length === 2 && settle.every((r) => r.merchantText === "" && !r.card),
    "movimientos: a one-line description, printed on the date line itself, is still read",
  );
  const water = at(-8257)[0];
  assert(
    water.valueDate === "2026-10-06" &&
      water.accountingDate === "2026-10-05" &&
      water.opCode === "00148" &&
      water.merchantText === "SUMINISTROS DE AGUA DE PRUEBA",
    "movimientos: the value date, the CÓDIGO and a direct debit's creditor",
    JSON.stringify(water),
  );
  assert(
    mv.rows.filter((r) => r.card).length === 24 &&
      mv.rows.filter((r) => r.amountCents > 0).length === 3,
    "movimientos: 24 card movements, 3 receipts",
  );

  /* Through the same door as any statement, and idempotent. */
  const em = new ERP("2026-11-27");
  const acct = em.addBankAccount({ name: "Cuenta de prueba" }, "bo");
  const made = em.importMovements(acct.id, em.previewImport(acct.id, mv.rows).fresh, "bo");
  assert(
    made.length === 36 && made.filter((m) => m.card === "…4321").length === 2,
    "movimientos: imported onto the account, 36 movements, the cards kept",
  );
  assert(
    em.previewImport(acct.id, mv.rows).fresh.length === 0,
    "movimientos: the same export again is all duplicates",
  );
}
{
  /* And the statement reader is still the statement reader: the refactor that
     keeps positions for the card did not change a single line it returns. */
  const again = await parseBbvaPdf(new Uint8Array(buf), pdfjs);
  assert(
    again.layout === undefined && again.rows.length === 16,
    "statement: still read as a statement after the card layout was added",
    `${again.layout}/${again.rows.length}`,
  );
}

// =============================================================================
const failed = checks.filter((c) => !c.pass);
for (const c of checks)
  console.log((c.pass ? "✓" : "✗") + " " + c.name + (c.pass ? "" : " — " + c.detail));
console.log(`\n${checks.length - failed.length}/${checks.length} passed`);
if (failed.length) {
  console.log("\nFAILED:");
  for (const c of failed) console.log("  " + c.name + " — " + c.detail);
  process.exit(1);
}
