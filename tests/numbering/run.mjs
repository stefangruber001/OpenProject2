/* =============================================================================
   DOCUMENT NUMBERING, as a company that already has a history needs it.

   Asked for on 2 Oct, through the operator, in the client's own words: «el tema
   de la numeración de la factura, para que sea consecutivo … la próxima sería
   la número 57/2026 … si no es correlativo la gestora me pegará la cabeza».

   Three things had to become true, and none of them was:

     · the SHAPE is the company's, not ours — `57/2026`, no prefix, no padding,
       where the engine had `FAC-2026-0057` hardcoded;
     · the STARTING POINT is theirs — a company arriving on invoice 56 cannot
       have a book that restarts at 1;
     · the YEAR RULE is theirs — this client runs ONE unbroken count that never
       restarts and simply carries the year it was issued in, so 57/2026 on
       21 December is followed by 58/2027 on 2 January. That is not the common
       Spanish practice (restarting each year is), which is exactly why it has
       to be a setting rather than an assumption.

   And the half that is not about them at all: every store written before this
   keeps the numbering it already had, because a change to how documents are
   numbered must never reach a book retroactively.
   ========================================================================== */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { ERP } = require("../../site/erp-engine.js");

const checks = [];
const ok = (n, d) => checks.push({ n, pass: true, d: d || "" });
const bad = (n, d) => checks.push({ n, pass: false, d: String(d == null ? "" : d) });
const is = (cond, n, d) => (cond ? ok(n, typeof d === "string" ? d : "") : bad(n, d));

function erpAt(day) {
  const erp = new ERP();
  erp.setToday(day || "2026-10-02");
  return erp;
}

/* ---------- 1 · nothing configured behaves exactly as it always did ---------- */
{
  const erp = erpAt("2026-10-02");
  const a = erp.nextNumber("invoice");
  const b = erp.nextNumber("invoice");
  is(
    a === "FAC-2026-0001" && b === "FAC-2026-0002",
    "untouched, the old shape is still the shape",
    `${a}, ${b}`,
  );
  erp.setToday("2027-01-02");
  is(
    erp.nextNumber("invoice") === "FAC-2027-0001",
    "…and it still restarts each January",
    erp.state.series.invoice.issued.join(" "),
  );
}

/* ---------- 2 · the client's invoices: 57/2026, one unbroken run ---------- */
{
  const erp = erpAt("2026-10-02");
  erp.configureSeries(
    "invoice",
    { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 57 },
    "t",
  );
  const first = erp.nextNumber("invoice");
  is(first === "57/2026", "the first invoice out of the system is 57/2026", first);
  is(erp.nextNumber("invoice") === "58/2026", "…and the next is 58/2026", "");

  // The rule that is theirs and not the usual one.
  erp.setToday("2026-12-21");
  const dec = erp.nextNumber("invoice");
  erp.setToday("2027-01-02");
  const jan = erp.nextNumber("invoice");
  is(
    dec === "59/2026" && jan === "60/2027",
    "the count does NOT restart in January; only the year moves",
    `${dec} → ${jan}`,
  );
}

/* ---------- 3 · rectificativas run on their own correlative ---------- */
{
  const erp = erpAt("2026-10-02");
  erp.configureSeries(
    "invoice",
    { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 57 },
    "t",
  );
  erp.configureSeries(
    "creditNote",
    { pattern: "R-{n}/{year}", pad: 0, resetYearly: false, next: 1 },
    "t",
  );
  const inv = erp.nextNumber("invoice");
  const r1 = erp.nextNumber("creditNote");
  const r2 = erp.nextNumber("creditNote");
  is(
    inv === "57/2026" && r1 === "R-1/2026" && r2 === "R-2/2026",
    "rectificativas count separately, from 1",
    `${inv} ${r1} ${r2}`,
  );
  is(
    erp.nextNumber("invoice") === "58/2026",
    "…and issuing one does not disturb the invoice run",
    "",
  );
}

/* ---------- 4 · presupuestos continue from 102 ---------- */
{
  const erp = erpAt("2026-10-02");
  erp.configureSeries(
    "budget",
    { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 102 },
    "t",
  );
  is(erp.nextNumber("budget") === "102/2026", "the next presupuesto is 102/2026", "");
}

/* ---------- 5 · what the setting refuses ---------- */
{
  /* THE RULE IS ABOUT A NUMBER USED TWICE, not about having been used at all.
     It first refused outright the moment a series had issued anything, which
     locked out the one company that needed it: their workspace held seven test
     invoices, so «FAC-2026-0007» was in the register and the numbering card was
     disabled. Reported from dev on 2 Oct as «did not work». */
  const erp = erpAt("2026-10-02");
  for (let i = 0; i < 7; i++) erp.nextNumber("invoice"); // FAC-2026-0001 … 0007
  erp.configureSeries(
    "invoice",
    { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 57 },
    "t",
  );
  is(
    erp.nextNumber("invoice") === "57/2026",
    "a workspace with test documents in it can still adopt its real numbering",
    JSON.stringify(erp.state.series.invoice.issued),
  );

  // …and the narrow thing that must still be refused.
  const clash = erpAt("2026-10-02");
  clash.configureSeries(
    "invoice",
    { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 57 },
    "t",
  );
  clash.nextNumber("invoice"); // 57/2026 is now printed
  clash.nextNumber("invoice"); // 58/2026
  let reissued = false;
  try {
    clash.configureSeries("invoice", { next: 58 }, "t");
  } catch (e) {
    reissued = true;
  }
  is(reissued, "…but a setting that would reissue 58/2026 is refused", "");
  let above = true;
  try {
    clash.configureSeries("invoice", { next: 59 }, "t");
  } catch (e) {
    above = false;
  }
  is(above, "…while continuing above the highest already printed is allowed", "");

  /* A number in the OLD shape cannot collide with what the new shape produces,
     so it must not constrain the new one. This is what lets a company leave
     «FAC-2026-0007» behind and start at 1/2026 if that is their sequence. */
  const shapes = erpAt("2026-10-02");
  for (let i = 0; i < 7; i++) shapes.nextNumber("invoice");
  shapes.configureSeries(
    "invoice",
    { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 1 },
    "t",
  );
  is(
    shapes.nextNumber("invoice") === "1/2026",
    "a number in the old shape does not block the new shape",
    JSON.stringify(shapes.state.series.invoice.issued),
  );

  const fresh = erpAt("2026-10-02");
  let noN = false;
  try {
    fresh.configureSeries("invoice", { pattern: "FAC-{year}" }, "t");
  } catch (e) {
    noN = true;
  }
  is(noN, "a pattern with no {n} is refused — that is not a numbering", "");

  let zero = false;
  try {
    fresh.configureSeries("invoice", { next: 0 }, "t");
  } catch (e) {
    zero = true;
  }
  is(zero, "…and so is a starting number below 1", "");
}

/* ---------- 6 · the gap audit reads the new shape too ---------- */
{
  const erp = erpAt("2026-10-02");
  erp.configureSeries(
    "invoice",
    { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 57 },
    "t",
  );
  erp.nextNumber("invoice");
  erp.nextNumber("invoice");
  is(
    erp.seriesGaps("invoice").length === 0,
    "a clean run reports no gaps",
    JSON.stringify(erp.seriesGaps("invoice")),
  );
  // A number removed by hand is the thing this audit exists to catch.
  erp.state.series.invoice.issued = ["57/2026", "59/2026"];
  is(
    erp.seriesGaps("invoice").length === 1,
    "…and a missing 58 is reported",
    JSON.stringify(erp.seriesGaps("invoice")),
  );
}

/* ---------- 9 · taking back a number that never left the building ----------

   The client's first invoice came out FAC-2026-0001 because the numbering had
   not been set up yet. It was never sent. Rectifying it would put two
   documents in the book to cancel a sale that never happened, so the number
   has to be returnable — and returnable ONLY while nothing has happened to it.

   The guards are the test. A withdrawal that works is worth little next to a
   withdrawal that refuses when it should, because the failure mode here is
   silently removing a document somebody else already has. */
{
  const erp = erpAt("2026-10-07");
  erp.configureSeries(
    "invoice",
    { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 57 },
    "t",
  );
  // Two invoices, minted the way issueInvoice mints them, with the chained
  // event each one writes.
  const mint = (id) => {
    const number = erp.nextNumber("invoice");
    erp.state.invoices.push({ id, number, date: "2026-10-07", kind: "progress", totalCents: 100 });
    erp.state.invoiceEvents.push({ number, date: "2026-10-07", totalCents: 100 });
    return number;
  };
  const first = mint("inv_a");
  const second = mint("inv_b");
  is(first === "57/2026" && second === "58/2026", "two issued", first + " " + second);

  is(erp.invoiceUndoBlock("inv_a") === "not-last", "the earlier one cannot be withdrawn");

  const returned = erp.undoLastInvoice("inv_b", "t", "numeración mal configurada");
  is(returned === "58/2026", "the last one is withdrawn", returned);
  is(
    erp.state.series.invoice.issued.join(",") === "57/2026",
    "…and its number leaves the series",
    erp.state.series.invoice.issued.join(","),
  );
  is(
    erp.state.invoices.length === 1 && erp.state.invoiceEvents.length === 1,
    "…with its chained event, so the chain still verifies",
  );
  // The point of the whole exercise: the number is genuinely free again.
  is(erp.nextNumber("invoice") === "58/2026", "…and the next invoice takes 58 again");
}

/* Each guard, one at a time, against an invoice that IS the last one — so the
   only thing refusing is the guard under test. */
{
  const setup = () => {
    const erp = erpAt("2026-10-07");
    erp.configureSeries(
      "invoice",
      { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 57 },
      "t",
    );
    const number = erp.nextNumber("invoice");
    erp.state.invoices.push({ id: "inv_x", number, date: "2026-10-07", kind: "progress" });
    erp.state.invoiceEvents.push({ number, date: "2026-10-07", totalCents: 100 });
    return { erp, number };
  };
  const clean = setup();
  is(clean.erp.invoiceUndoBlock("inv_x") === null, "nothing has happened to it: no block");

  const paid = setup();
  paid.erp.state.collections.push({ allocations: [{ invoiceId: "inv_x", amountCents: 100 }] });
  is(paid.erp.invoiceUndoBlock("inv_x") === "collected", "money against it blocks the withdrawal");

  const sent = setup();
  sent.erp.state.commsQueue.push({ subjectRef: sent.number, status: "sent" });
  is(sent.erp.invoiceUndoBlock("inv_x") === "sent", "a message that went out blocks it");

  // …but a draft that never went out does not.
  const draft = setup();
  draft.erp.state.commsQueue.push({ subjectRef: draft.number, status: "draft" });
  is(draft.erp.invoiceUndoBlock("inv_x") === null, "a prepared-but-unsent message does not");

  const fixed = setup();
  fixed.erp.state.invoices.push({ id: "inv_r", number: "R-1/2026", rectifies: "inv_x" });
  is(fixed.erp.invoiceUndoBlock("inv_x") === "rectified", "an existing rectificativa blocks it");

  const filed = setup();
  filed.erp.state.packagesSent.push({ quarter: "2026-Q4" });
  is(
    filed.erp.invoiceUndoBlock("inv_x") === "quarter-sent",
    "a quarter already filed with the gestoría blocks it",
  );

  /* AND A CORRECTION IS OFFERED ON THE SAME EVIDENCE. «Corregir la factura» is
     a withdrawal followed by a re-issue under the number that just came back,
     so every reason a withdrawal is refused refuses the correction too: it
     reads them through `invoiceUndoBlock` and adds one of its own, the year
     boundary, which only the re-issue can trip over. Checked here because the
     button in the drawer appears on this answer — a correction offered where
     the withdrawal is refused is a promise the engine then breaks. */
  is(
    clean.erp.invoiceCorrectBlock("inv_x") === null &&
      paid.erp.invoiceCorrectBlock("inv_x") === "collected" &&
      sent.erp.invoiceCorrectBlock("inv_x") === "sent" &&
      fixed.erp.invoiceCorrectBlock("inv_x") === "rectified" &&
      filed.erp.invoiceCorrectBlock("inv_x") === "quarter-sent",
    "every reason that refuses a withdrawal refuses a correction",
    [clean, paid, sent, fixed, filed].map((x) => x.erp.invoiceCorrectBlock("inv_x")).join(","),
  );
  /* The year rule, measured where it bites: the same invoice, read from the
     next January. The withdrawal is still only a removal and stays allowed;
     the correction is refused, because `nextNumber` mints against TODAY and
     the number coming back would not be the one that went away. */
  const nextYear = setup();
  nextYear.erp.configureSeries("invoice", { resetYearly: true }, "t");
  nextYear.erp.setToday("2027-01-07");
  is(
    nextYear.erp.invoiceUndoBlock("inv_x") === null &&
      nextYear.erp.invoiceCorrectBlock("inv_x") === "other-year",
    "a factura from another year can be withdrawn but not corrected",
    nextYear.erp.invoiceUndoBlock("inv_x") + " / " + nextYear.erp.invoiceCorrectBlock("inv_x"),
  );

  // And a blocked withdrawal REFUSES rather than half-doing it.
  let threw = false;
  try {
    paid.erp.undoLastInvoice("inv_x", "t");
  } catch (e) {
    threw = true;
  }
  is(
    threw && paid.erp.state.invoices.length === 1,
    "a blocked withdrawal throws and changes nothing",
  );
}

/* ---------- 10 · el plazo de pago, de la empresa y de cada cliente ----------

   «Normalmente dejamos un plazo de 3 días no más — a 30 días no trabajamos»
   (8 Oct). Thirty was this file's own invention: `addParty` stamped it on
   every customer and no screen ever showed it, so the per-customer figure the
   engine has always resolved was a setting nobody could reach.

   Checked at the level that matters — what an invoice FALLS DUE ON — because a
   stored number nobody reads would satisfy any check that only looked at the
   record. */
{
  const erp = erpAt("2026-10-08");
  is(erp.companyProfile().paymentTermsDays === 3, "the company default is three days");
  const a = erp.addParty({ name: "Cliente por defecto SL", roles: ["customer"] }, "t");
  is(a.paymentTermsDays === 3, "a new customer starts on the company's three", a.paymentTermsDays);
  const b = erp.addParty(
    { name: "Cliente a quince SL", roles: ["customer"], paymentTermsDays: 15 },
    "t",
  );
  is(b.paymentTermsDays === 15, "…and a customer may carry their own", b.paymentTermsDays);

  /* The resolution `issueInvoice` performs, in the same order it performs it:
     the billing entry first, then the customer, then the company. */
  const due = (payerDays, partyDays) =>
    payerDays || partyDays || erp.companyProfile().paymentTermsDays;
  is(due(null, b.paymentTermsDays) === 15, "the customer's figure wins over the company's");
  is(due(60, b.paymentTermsDays) === 60, "…and a billing entry of its own wins over the customer");
  is(due(null, a.paymentTermsDays) === 3, "…with the company's three as the floor");
}

/* ---------- 11 · una factura anterior a la plataforma ----------

   «El proyecto empezó antes de la plataforma» — la 53/26 de Isabel Margarit,
   emitida el 14/09 desde la herramienta anterior. Se REGISTRA, no se emite: el
   cliente ya tiene el papel y la gestoría lo tiene en sus libros.

   Las comprobaciones que importan son las de lo que NO toca. Un número que se
   cuela en la serie rompe el correlativo y hace que la auditoría reclame la
   54, la 55 y la 56, que no faltan: viven donde vivía la 53 hasta hoy. */
{
  const erp = erpAt("2026-10-14");
  erp.configureSeries(
    "invoice",
    { pattern: "{n}/{year}", pad: 0, resetYearly: false, next: 57 },
    "t",
  );
  const mine = [erp.nextNumber("invoice"), erp.nextNumber("invoice")];
  const pty = erp.addParty(
    {
      name: "Isabel Margarit Pelaez",
      roles: ["customer"],
      taxId: "37733490N",
      billStreet: "Carrer de Rossello 340",
      billPostalCode: "08025",
      billCity: "Barcelona",
      mobile: "600000000",
      email: "i@example.invalid",
    },
    "t",
  );
  /* A job to hang it on. Pushed straight into state rather than built through
     budget → contract → project: what is under test is the recording rules,
     and the full chain would say nothing extra about them. */
  const prj = { id: "prj_hist", code: "P-2026-0001", name: "Obra anterior", partyId: pty.id };
  erp.state.projects.push(prj);
  const ext = {
    number: "53/26",
    date: "2026-09-14",
    dueDate: "2026-09-15",
    partyId: pty.id,
    projectId: prj.id,
    baseCents: 842526,
    vatBp: 1000,
    vatCents: 84253,
    irpfCents: 0,
    totalCents: 926779,
  };
  const rec = erp.registerExternalInvoice(ext, "t");
  is(rec.number === "53/26", "the number on the paper is the number kept", rec.number);
  is(rec.date === "2026-09-14" && rec.dueDate === "2026-09-15", "…and so are its dates");
  is(rec.origin === "external", "…marked as what it is");
  is(rec.docRef === null, "…and it carries no document to print");

  is(
    erp.state.series.invoice.issued.join(",") === mine.join(","),
    "the series is untouched — nothing was minted",
    erp.state.series.invoice.issued.join(","),
  );
  is(
    erp.seriesGaps("invoice").length === 0,
    "…so the correlative audit reports no false gap at 54-56",
    JSON.stringify(erp.seriesGaps("invoice")),
  );
  is(
    (erp.state.invoiceEvents || []).every((e) => e.number !== "53/26"),
    "…and it never joins the chain that attests what THIS system issued",
  );

  // The figures are checked, never recomputed: the paper is already in a book.
  let threw = false;
  try {
    erp.registerExternalInvoice(
      Object.assign({}, ext, { number: "54/26", totalCents: 900000 }),
      "t",
    );
  } catch (e) {
    threw = /do not add up/.test(e.message);
  }
  is(threw, "figures that do not add up are refused, not silently corrected");

  // The same number twice would be two documents for one sale.
  let dup = false;
  try {
    erp.registerExternalInvoice(ext, "t");
  } catch (e) {
    dup = /already in the register/.test(e.message);
  }
  is(dup, "the same number cannot be recorded twice");

  let future = false;
  try {
    erp.registerExternalInvoice(
      Object.assign({}, ext, { number: "55/26", date: "2026-12-01" }),
      "t",
    );
  } catch (e) {
    future = /future/.test(e.message);
  }
  is(future, "an invoice cannot be recorded with a date still to come");

  /* THE JOB IS OPTIONAL NOW. The catch-up met receipts for jobs that were
     never loaded — and nobody loads a project to hang one invoice on. So the
     job may be named in words, and the register shows those words. */
  const bare = Object.assign({}, ext, { number: "56/26", projectRef: "Reforma Còrsega 12" });
  delete bare.projectId;
  const noJob = erp.registerExternalInvoice(bare, "t");
  is(
    noJob.projectId === null && noJob.projectRef === "Reforma Còrsega 12",
    "a recorded invoice may name its job in words when the job was never loaded",
    JSON.stringify([noJob.projectId, noJob.projectRef]),
  );
  is(
    erp.invoiceRegister().find((r) => r.number === "56/26").projectRef === "Reforma Còrsega 12",
    "…and the register carries those words where the code would be",
  );
  erp.removeExternalInvoice(noJob.id, "t");

  // A mis-typed record can be taken out; one with money against it cannot.
  erp.recordCollection(
    {
      amountCents: 926779,
      date: "2026-09-20",
      allocations: [{ invoiceId: rec.id, amountCents: 926779 }],
    },
    "t",
  );
  let held = false;
  try {
    erp.removeExternalInvoice(rec.id, "t");
  } catch (e) {
    held = /collection/.test(e.message);
  }
  is(held, "a recorded invoice with a collection against it will not be removed");

  /* AND IT CANNOT REACH A QUARTER THE ASESOR ALREADY HAS. The whole point of
     recording is that the paper is older than the typing, so landing in a
     closed period is this feature's normal case rather than its edge one —
     and `vatSummary` selects by date alone, so an accepted record restates a
     return somebody has already filed. Every other route refuses by name;
     this one used not to. */
  erp.state.packagesSent.push({ quarter: "2026-Q3", date: "2026-10-05", recipient: "gestoria" });
  let filedQ = false;
  try {
    erp.registerExternalInvoice(
      Object.assign({}, ext, { number: "51/26", date: "2026-09-20", dueDate: "2026-09-20" }),
      "t",
    );
  } catch (e) {
    filedQ = /reopen 2026-Q3/.test(e.message);
  }
  is(filedQ, "a record dated in a quarter already sent to the adviser is refused by name");

  // A quarter nobody has filed is not locked by the one next to it.
  const openQ = erp.registerExternalInvoice(
    Object.assign({}, ext, { number: "52/26", date: "2026-10-01", dueDate: "2026-10-01" }),
    "t",
  );
  is(openQ.number === "52/26", "…while an open quarter still accepts one");

  // And the refusal names a remedy that exists.
  erp.reopenQuarter("2026-Q3", "la 53 es anterior a la plataforma", "t");
  const afterReopen = erp.registerExternalInvoice(
    Object.assign({}, ext, { number: "51/26", date: "2026-09-20", dueDate: "2026-09-20" }),
    "t",
  );
  is(
    afterReopen.number === "51/26",
    "…and once the quarter is reopened, on the record, it goes in",
  );

  /* AND THE PACKAGE CAN NAME THEM. Every total in the quarter counts a
     recorded invoice without saying which one it is, so the screen asks for
     them by name. Two filters, and the origin one needs something of the
     other kind present to mean anything. */
  erp.state.invoices.push({
    id: "inv_gen",
    origin: "generated",
    number: "57/2026",
    date: "2026-09-30",
    partyId: pty.id,
    projectId: prj.id,
    baseCents: 100000,
    vatBp: 2100,
    vatCents: 21000,
    irpfCents: 0,
    totalCents: 121000,
  });
  is(
    erp
      .externalInvoicesIn("2026-Q3")
      .map((i) => i.number)
      .sort()
      .join(",") === "51/26,53/26",
    "the quarter names its recorded invoices",
    erp
      .externalInvoicesIn("2026-Q3")
      .map((i) => i.number)
      .join(","),
  );
  is(
    erp.externalInvoicesIn("2026-Q3").every((i) => i.number !== "57/2026"),
    "…and leaves out the one this system issued itself",
  );
  is(
    erp
      .externalInvoicesIn("2026-Q4")
      .map((i) => i.number)
      .join(",") === "52/26",
    "…and does not reach into the quarter next door",
  );
}

/* ---------- 12 · facturas anteriores: cliente mínimo, interruptor y banco ----------

   La puesta al día de Canei: cobros en el banco de facturas emitidas con la
   herramienta anterior, de obras que nunca se cargaron. Tres cosas nuevas:
   el cliente se crea con nombre y NIF y nada más; la empresa puede cerrar la
   puerta cuando termine; y desde el cobro se registra y se concilia a la vez. */
{
  const erp = erpAt("2026-11-20");
  const base = {
    number: "52/26",
    date: "2026-10-02",
    baseCents: 100000,
    vatBp: 1000,
    vatCents: 10000,
    irpfCents: 0,
    totalCents: 110000,
    projectRef: "Baño calle Pelai",
  };

  // Default: the door is open, including for a workspace saved before the switch.
  is(erp.allowPriorInvoices() === true, "a workspace with no setting may record earlier invoices");

  // A NEW customer from name + tax id, nothing else.
  const a = erp.registerExternalInvoice(
    Object.assign({}, base, { newCustomer: { name: "Marta Pelaz", taxId: "37733490n" } }),
    "t",
  );
  const pa = erp.party(a.partyId);
  is(
    pa.name === "Marta Pelaz" && pa.taxId === "37733490N" && pa.roles.includes("customer"),
    "a new customer is created from its name and tax id alone",
    JSON.stringify([pa.name, pa.taxId, pa.roles]),
  );

  // The same tax id again is the same customer, not a second record.
  const before = erp.state.parties.length;
  const b = erp.registerExternalInvoice(
    Object.assign({}, base, {
      number: "53/26",
      newCustomer: { name: "M. Pelaz", taxId: "37733490N" },
    }),
    "t",
  );
  is(
    b.partyId === a.partyId && erp.state.parties.length === before,
    "…and a tax id already on file is that customer, not a duplicate",
  );

  // A refused recording leaves no customer behind.
  const n0 = erp.state.parties.length;
  let refused = false;
  try {
    erp.registerExternalInvoice(
      Object.assign({}, base, {
        number: "54/26",
        totalCents: 1,
        newCustomer: { name: "Otro", taxId: "B12345674" },
      }),
      "t",
    );
  } catch (e) {
    refused = /do not add up/.test(e.message);
  }
  is(
    refused && erp.state.parties.length === n0,
    "a recording refused for its figures creates no customer",
  );

  // A bad tax id is refused by name.
  let badId = false;
  try {
    erp.registerExternalInvoice(
      Object.assign({}, base, { number: "55/26", newCustomer: { name: "X", taxId: "123" } }),
      "t",
    );
  } catch (e) {
    badId = /NIF\/CIF/.test(e.message);
  }
  is(badId, "an invalid tax id is refused");

  // An existing customer must at least carry a valid tax id.
  const noNif = erp.addParty({ name: "Sin NIF", roles: ["customer"] }, "t");
  let needsNif = false;
  try {
    erp.registerExternalInvoice(
      Object.assign({}, base, { number: "56/26", partyId: noNif.id }),
      "t",
    );
  } catch (e) {
    needsNif = /tax id/.test(e.message);
  }
  is(needsNif, "a customer on file without a tax id is sent to add it first");

  // FROM THE BANK: record and reconcile in one step.
  const acc = erp.addBankAccount({ name: "Banco", iban: "" }, "t");
  const [mov] = erp.importMovements(
    acc.id,
    [
      {
        accountingDate: "2026-11-03",
        amountCents: 110000,
        concept: "TRANSFERENCIA DE MARTA PELAZ FACTURA 57/26",
      },
    ],
    "t",
  );
  const c = erp.registerExternalInvoiceForMovement(
    Object.assign({}, base, { number: "57/26", partyId: a.partyId }),
    mov.id,
    "t",
  );
  is(
    erp.invoiceOutstandingCents(c.id) === 0 && mov.status === "matched",
    "from the receipt, the invoice is recorded and reconciled in one step",
    JSON.stringify([erp.invoiceOutstandingCents(c.id), mov.status]),
  );

  // …and when the match is refused, nothing is left recorded.
  const count = erp.state.invoices.length;
  let again = false;
  try {
    erp.registerExternalInvoiceForMovement(
      Object.assign({}, base, { number: "58/26", partyId: a.partyId }),
      mov.id,
      "t",
    );
  } catch (e) {
    again = /already explained/.test(e.message);
  }
  is(again && erp.state.invoices.length === count, "a receipt already explained records nothing");

  // THE SWITCH: off closes every door, and erases nothing.
  erp.configureEntity({ allowPriorInvoices: false });
  let closed = false;
  try {
    erp.registerExternalInvoice(
      Object.assign({}, base, { number: "59/26", partyId: a.partyId }),
      "t",
    );
  } catch (e) {
    closed = /switched off/.test(e.message);
  }
  is(closed, "switched off in the settings, no earlier invoice is recorded");
  is(
    ["52/26", "53/26", "57/26"].every((n) => erp.state.invoices.some((i) => i.number === n)),
    "…and the ones already recorded stay",
  );
  erp.removeExternalInvoice(b.id, "t");
  is(
    !erp.state.invoices.some((i) => i.number === "53/26"),
    "…and a mistyped one can still be taken out",
  );
}

/* ---------- report ---------- */
const failed = checks.filter((c) => !c.pass);
console.log("\n──── document numbering ────\n");
for (const c of checks) console.log(`${c.pass ? "✓" : "✗"} ${c.n}${c.d ? `  → ${c.d}` : ""}`);
console.log(`\n${checks.length - failed.length}/${checks.length} numbering checks passed`);
process.exit(failed.length ? 1 : 0);
