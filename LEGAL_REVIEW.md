# LEGAL_REVIEW — compliance findings, citations, and gates

Nothing here is legal advice; everything ships behind `legally_verified: false`
until a human (gestor/asesor) clears it. Each entry: finding → source (with
date) → how it's implemented → gate.

## 1. Verifactu (RD 1007/2023 + Orden HAC/1177/2024) — **deadlines moved again**

- **Finding (verified 2026-07-16):** RD-ley 15/2025 (disp. final 1ª) postponed
  mandatory adoption: **IS taxpayers → 2027-01-01; IRPF/others → 2027-07-01.**
  Previous dates (2026-01-01 / 2026-07-01, set by RD 254/2025) are superseded.
- Sources: [Noticias Jurídicas — nueva prórroga a 2027](https://noticias.juridicas.com/actualidad/noticias/20735-nueva-prorroga:-verifactu-no-sera-obligatorio-hasta-2027-para-sociedades-y-otros-contribuyentes/) ·
  [inza.blog 2025-12-04 — modificación de plazos](https://inza.blog/2025/12/04/modificacion-de-plazos-de-obligatoriedad-de-adopcion-de-verifactu/) ·
  [ICAM — se retrasa a 2027](https://web.icam.es/se-retrasa-al-2027-la-entrada-en-vigor-de-verifactu-la-nueva-normativa-de-facturacion-electronica/)
- **Implementation:** billing capability enforces immutability + rectificativa
  path; es-ES pack chains invoices (SHA-256, per-tenant sequence). The official
  _registro de facturación_ record layout, QR content and AEAT submission are
  **not** implemented yet.
- **Gate:** `config.jurisdiction.verifactu.enabled` exists; production use
  before certification is blocked. `INTEGRATIONS_PENDING.md` tracks the AEAT
  submission adapter. **legally_verified: false.**

## 2. Reduced IVA on dwelling renovation — art. 91.Uno.2.10º LIVA

- **Finding (verified 2026-07-16):** reduced rate applies only if ALL hold:
  (a) recipient is a natural person (not acting as business) using the dwelling
  privately, or a comunidad de propietarios; (b) construction or last
  rehabilitation completed **≥ 2 years** before works start; (c) materials
  supplied by the contractor **≤ 40 %** of the taxable base. One failure ⇒ the
  whole invoice at the general rate. Proof of age: any valid means (catastro,
  escritura, nota simple; STS 82/2025 relaxed cédula-only readings).
- Sources: [AEAT — ¿Qué tipo se aplica a las obras en viviendas?](https://sede.agenciatributaria.gob.es/Sede/iva/iva-operaciones-inmobiliarias/que-tipo-se-aplica-obras-viviendas.html) ·
  [Agremia — cuándo aplicar el 10 %](https://agremia.com/cuando-aplicar-el-tipo-de-iva-reducido-del-10/) ·
  [Trustin — guía 2026](https://trustin.es/blog/iva-reforma-vivienda)
- **Implementation:** effective-dated decision rule in `pack-jurisdiction-es-es`
  (`renovation_repair` category). Inputs (recipient type, private use, age
  years, materials share in bp) + rule id + legal basis + pack version are
  **persisted as the justification** on the invoice (mandate §6.3).
- **Open sub-questions for the asesor:** exact treatment of mixed
  works/materials invoices; _rehabilitación_ structural path (art.
  20.Uno.22º.B — currently falls back to general rate, conservative).
  **legally_verified: false.**

## 3. IRPF retention on subcontractor invoices

- **Finding:** retention applies to **professional** activities (15 % general,
  7 % first 3 years — art. 101.5 LIRPF); most construction subcontractor
  autónomos are **empresarial** (IAE business headings) ⇒ **no retention**;
  módulos cases can carry 1 %. The mandate's premise ("retention on autónomo
  subcontractors") is therefore _sometimes_ true — profile-dependent.
- **Implementation:** retention engine keyed by supplier profile
  (`professional | professional_new | modulos_1 | business`), default
  `business` ⇒ none. Needs asesor confirmation per real supplier.
  **legally_verified: false.**

## 4. Invoice content — RD 1619/2012 (Reglamento de facturación)

- Required fields modelled: series+number (correlative), issue date, parties
  with NIF and address, description, base, rate, cuota, total; rectificativas
  reference the original and use their own series. Simplified-invoice rules not
  yet modelled. **legally_verified: false.**

## 5. Split billing — one job, an end customer AND a general contractor

- **The situation:** a general contractor hired by the end customer sub-hires
  Canei. Part of the work is invoiced to the contractor, part directly to the
  end customer — one project, one budget, one margin, two recipients.
- **Why this needs an asesor and not a rule in code:** the two recipients are
  usually taxed differently, and one of the two treatments is a determination
  rather than a rate. Work invoiced to a private individual on their own
  dwelling may qualify for the reduced rate (§2 above). The same work invoiced
  to a contractor within a construction execution chain points at **inversión
  del sujeto pasivo** — the recipient self-assesses, the issuer charges no VAT,
  and the invoice must carry the legal mention. Whether a given engagement is
  inside that chain depends on the contractual relationship, not on the shape of
  either party's record.
- **What the system does, deliberately:** nothing automatic. Each payer on a
  project carries `taxTreatment` (`standard` | `reverseCharge` | `exempt`) and a
  free-text `taxJustification`, both set by the operator. `issueInvoice`
  persists **both** on the invoice, so the document records the decision and its
  stated reason rather than leaving it to be re-derived years later from a rule
  that may since have changed (mandate §6.3, same treatment as §2).
- **What is NOT modelled:** no inference of reverse charge from party type,
  role or activity code; no check that the chain condition actually holds; no
  automatic legal-mention wording beyond what the operator writes. A wrong
  determination here is a wrong filing, and guessing it silently is the failure
  this entry exists to prevent.
- **Open questions for the asesor:** whether an engagement of this shape is
  inside the execution chain; the exact mention required on the invoice; how a
  mixed invoice (some lines chain, some not) must be split — the system
  currently requires one treatment per payer, which forces the split to be made
  as scope rather than hidden inside one document.
  **legally_verified: false.**

## 6. Late-payment interest on the contract — Ley 3/2004 (morosidad)

- **What the system asserts.** Every contract is drawn up carrying
  `penalties.latePaymentInterestPctYear`, taken from tenant configuration and
  defaulting to **8 % per year**, and prints it on the customer's contract as
  «LATE PAYMENT · 8 % per year» beside the clause that interest accrues from
  the due date.
- **Why it needs review.** That is a legal assertion printed at a customer, and
  nobody has checked it. Ley 3/2004 sets the statutory rate for commercial
  transactions by reference to the ECB rate plus a margin, published twice a
  year — so a hardcoded default is a figure that is right on the day it was
  chosen and silently wrong afterwards. A B2C contract is a different regime
  again, and tenant #1 sells to both.
- **What is NOT asserted.** Nothing computes or charges interest anywhere in
  the engine; the figure is printed as a contract term only. No invoice, no
  ageing report and no dunning uses it.
- **Open questions for the asesor:** whether the default should track the
  published statutory rate rather than sit in config; whether a consumer
  contract may carry it at all in this form; and what the contract must say
  when the parties have not agreed a rate.
  **legally_verified: false.**

## 7. Still to research before production (tracked, not blocking P0/P1)

Facturae 3.2.x + FACe for public-sector clients; B2B e-invoice under Ley Crea y
Crece (development pending its reglamento); Modelo 303/390/347/111/115/190 data
feeds; Registro de jornada (RD-ley 8/2019) retention rules; SEPA N19/N34/N43;
REA + Libro de Subcontratación + CAE/PRL docs (bridge-adapter pattern,
ADR-0011); RGPD/LOPDGDD data residency + retention + subject rights as
features. Each lands with its own entry here when implemented.

**Note (session 12):** the Torre de Control alert `GES-PACKAGE-DUE` and the
Mi Día calendar's matching "Envío a gestoría" milestone are an **internal,
tenant-configurable reminder** ("send the package within N days of
quarter-end," default 15) — not an asserted AEAT filing deadline. No specific
Modelo 303/390/etc. due date is modelled anywhere in `site/erp-engine.js`;
that remains tracked above, unstarted.

## 8. The privacy policy published for the App Store (session 78)

`site/privacy.html` was written because Apple will not accept a submission
without a reachable privacy-policy URL and this project had none. It is a
**factual description of what the system actually does** — no public sign-up,
no advertising, no analytics, no IDFA, no third-party trackers; the camera only
when somebody attaches a photo to a visit; the session cookie and the interface
language the only things left on the device; email composed into the company's
own Drafts folder and never sent by the system. Every one of those statements
was checked against the code before it was written down, and each is testable.

**What is asserted and needs an asesor's eye:**

- **Retention periods.** The text says "generally six years for commercial
  documentation and four for tax" (Código de Comercio art. 30; LGT art. 66).
  Those are the ordinary periods; the actual obligation varies with the document
  and with any interruption of the limitation period, and the policy states them
  as a general rule rather than a per-document schedule.
- **Roles.** It names Canei Subirats, S.L. as _responsable del tratamiento_ and
  the server, mail and banking providers as _encargados_. That is the ordinary
  reading, but no DPA (contrato de encargado) is on file with any of them, and
  the RGPD requires one in writing. **That gap is real and is not closed by the
  policy saying so.**
- **Legal bases** are described in prose (performance of the contract, legal
  obligation) rather than enumerated per purpose in the way art. 13 RGPD
  expects a full information clause to do.
- **Subject rights** name the AEPD as the supervisory authority, which is
  correct for a Spanish controller, and give an address to write to. No DPO is
  appointed; whether one is required has not been assessed.
- **The contact address is `if@2iberia.com`**, which is the operator's mailbox
  and not a dedicated privacy contact.

**legally_verified: false.** The policy is honest about the software; it is not
a lawyer's information clause and should be read by the gestoría or an asesor
in protección de datos before the app is submitted for public review. It is
published now because an app cannot be submitted at all without one, and a
truthful description of the real processing is a better starting point for that
review than a template.

## 9. A passport where a NIF is expected — foreign customers (session 79)

- **Finding (verified 2026-09-17):** art. 6.1.c RD 1619/2012 requires the
  recipient's **name and address** on every invoice, but their **NIF only in
  specific cases** — an intra-EU supply exempt under art. 25 LIVA, an operation
  where the recipient is the taxable person (reverse charge), or an operation
  located in Spanish territory where the recipient is an established business or
  professional. A foreign natural person buying as a consumer is **none of
  those**, so an invoice to them is complete without a Spanish NIF, and their
  passport is the identification actually available.
- Sources: [BOE — RD 1619/2012](https://www.boe.es/buscar/act.php?id=BOE-A-2012-14696) ·
  [Art. 6 consolidated (Iberley)](https://www.iberley.es/legislacion/articulo-6-reglamento-regulan-obligaciones-facturacion) ·
  [Cuéntica — emitir factura sin el NIF del cliente](https://como-se-hace.cuentica.com/es/articles/13141113-como-emitir-una-factura-si-no-se-dispone-del-nif-del-cliente)
- **Implementation:** `taxIdKind` in `site/erp-engine.js` classifies rather than
  merely accepting or refusing. A value with the SHAPE of a Spanish document is
  still checked against its control character and still refused when it fails —
  the check letter is what keeps a mistyped DNI off an invoice. A value matching
  no Spanish shape is stored as `foreign`, and the party forms name it on screen
  («Pasaporte o documento extranjero — no es un NIF español») so a foreign
  document is never passed off as a NIF.
- **The open question, and it is the one that matters.** The cases where the NIF
  _is_ mandatory are also the cases a passport cannot satisfy: an intra-EU B2B
  supply needs a **VAT number**, not a passport, or the exemption/reverse charge
  does not hold. The engine does not yet refuse to issue such an invoice against
  a `foreign` identifier — `_requireComplete` (MDM-10) asks only that a tax id is
  present, not that it is the right KIND for the operation. So today the product
  permits an invoice the regulation would not. Narrow in practice for a reformas
  SME billing local work, and worth closing before any intra-EU B2B invoicing.
  **legally_verified: false.**

## 10. Una numeración de facturas que no reinicia cada ejercicio (session 80)

- **What the client instructed (relayed by the operator, 2 Oct), in their own
  words:** «cada año se tendría que poner el año en curso por ejemplo factura
  57/2026 emitida el día 21/12/2026 y el día 2 de enero emitimos una factura
  debería poner por ejemplo 58/2027». That is **one unbroken counter** whose
  `{year}` is simply the year of issue — not a per-year series. They also asked
  for the next invoice to be **57/2026**, with no prefix, and for
  rectificativas to run their own correlative series (`R-01/2026`).
- **Why this is flagged rather than simply implemented as the default.** The
  ordinary Spanish practice is the opposite — the count restarts at 1 each
  ejercicio — and that is what this product did before. The shape the client
  described is unusual enough to need confirming.
- **NOT VERIFIED HERE, and that is the point of this entry.** No source was read
  for this finding in the session that implemented it: what follows is the
  shape of the question, not an answer to it. The requirement everyone cites is
  that invoice numbering be **correlative and without gaps within its series**
  (RD 1619/2012, art. 6), which a single continuous counter carrying the issue
  year as a label arguably satisfies — but «arguably» is not the standard for
  somebody else's books, and nobody here has checked whether an annual restart
  is required, merely customary. Unlike §9 above, this entry cites no sources
  because none were consulted.
- **The specific question for the gestoría**, so it can be answered in one
  reply: _is a single continuous invoice counter acceptable when the printed
  number carries the year of issue (…57/2026, then 58/2027), or must the count
  restart at 1 each ejercicio?_ The answer changes one setting
  (`resetYearly`), not any code.
- **Implementation.** `configureSeries` / `nextNumber` in `site/erp-engine.js`.
  Each series carries a pattern (`{n}`, `{year}`), a starting number and a
  `resetYearly` flag; for this tenant `resetYearly` is **false**, which is what
  produces 58/2027 after 57/2026. Two locks: a series refuses a next number at
  or below one it has already issued (that is how two documents end up sharing
  a number), and any workspace written before this keeps the numbering it
  already had, because a change to how documents are numbered must never reach
  a book retroactively. Covered by `tests/numbering/run.mjs` (16/16), including
  the December→January case.
- **What is NOT at risk here:** no invoice has been issued yet — the client held
  off precisely because the numbering was unclear — so there is no history to
  reconcile and no renumbering of existing documents. The setting can be
  changed before the first invoice at no cost.
  **legally_verified: false.**

## 11. Withdrawing an invoice that was issued and never sent (session 82)

- **What happened.** The client issued their first real invoice before the
  numbering had been configured, so it came out `FAC-2026-0001` when their book
  continues at 57. They did not send it — «no la mandes porfavor» — and asked
  whether they could go back, set the correlativo, and issue it again.
- **What the product said until now.** Nothing could be undone. An issued
  invoice is immutable and prints that claim on its own face: «las correcciones
  se emiten como factura rectificativa; esta factura es inmutable». The only
  remedy was a rectificativa, which for a document that reached nobody puts two
  entries in the book to cancel a sale that never happened.
- **What was built, and how narrow it is.** `undoLastInvoice` withdraws an
  invoice and returns its number to the series. It refuses unless the invoice
  is the MOST RECENT one — `invoiceEvents` is a hash chain (VFU-01) and only
  the last entry can be removed while leaving every remaining hash verifiable,
  and only the highest number can be returned without opening a gap in a
  gapless series. It refuses besides if a collection is applied, if a
  rectificativa references it, if a message carrying its number is recorded as
  **sent**, or if its quarter has already gone to the gestoría. The audit log
  entry — with the operator's stated reason — is deliberately NOT undone.
- **NOT VERIFIED HERE.** No source was read on whether an invoice that was
  generated but never delivered counts as _expedida_ for the purposes of
  art. 6 RD 1619/2012 and the duty to preserve it. The argument for allowing
  this is that nothing was issued to anybody and nothing entered the VAT books;
  the argument against is that the number was minted and the document existed.
  This entry does not settle that, and like §10 it cites no sources because
  none were consulted.
- **The question for the gestoría**, in one line: _is withdrawing an invoice
  that was never sent acceptable as a normal correction, or only as a one-off
  for this first mis-numbered document — and in the latter case should the
  feature be removed once used?_
- **What is NOT at stake:** anything already sent, collected, rectified or
  filed is refused by name, so the hole cannot reach a document anybody else
  holds. **legally_verified: false.**

## 12. Recording an invoice this company issued before it had this system (session 83)

- **What happened.** A job started before the platform existed, so its
  first invoice — `53/26`, dated 14/09/2026, base 8.425,26 € + 10 % =
  9.267,79 € — was issued by the client's previous tool and is already in
  the customer's hands and in the gestoría's books. The client asked
  whether it could be added by hand so the job's history in the platform
  is complete.
- **What was built, and how narrow it is.** `registerExternalInvoice`
  records the fact and nothing else. It does not mint a number (the
  number is the one on the paper, so `series.issued` does not grow and
  the gap audit does not report 54–56 as missing), it does not join
  `invoiceEvents` (that chain attests to what THIS system issued, and
  claiming otherwise would be a false statement of provenance), it
  cannot be printed (`docRef` stays null and the drawer offers no
  document, because one already exists), and it does not pick its own
  dates. The total is checked against base + VAT − withholding rather
  than recomputed, so a paper already in somebody's books is never
  silently "corrected".
- **NOT VERIFIED HERE — two questions, neither settled.** First, whether
  a record of a document issued outside this system belongs in the same
  register as the documents this system issues, or whether the two must
  be distinguishable to anybody who reads the register as a libro
  registro de facturas expedidas. The record is distinguishable in the
  data (`origin`), and the screen says so, but no source was read on
  what the obligation actually requires. Second, and more concretely:
  `vatSummary(quarter)` filters invoices by date alone, so this record
  DOES enter that quarter's output VAT. That is arguably right — the
  sale happened and the VAT is owed whichever tool printed the
  document — but if the gestoría already holds the paper by another
  route and adds the platform's package to what they have, the quarter
  is counted twice. How visible that is was checked rather than
  assumed: the package's itemised list carries `invoiceNumber`, so
  «53/26» appears by name and a human reading the detail can recognise
  a paper they already have, and `docRef` is null where every
  platform-issued invoice has one, which is a tell for anybody who
  knows to look for it. What is NOT labelled is the totals block
  (`packageBlocks` reports a count and an amount only) and the
  transaction dictionary itself, which does not carry `origin`. So the
  risk is a reader working from totals, not a reader working from the
  list — and whether the gestoría does one or the other has not been
  asked.
- **A known inconsistency, stated rather than hidden.** Recording does
  not check the period lock. An invoice dated inside a quarter already
  sent to the gestoría is accepted and changes that quarter's VAT
  summary with no warning, while withdrawing an issued invoice and both
  purchase-side guards refuse the same quarter by name. This was closed
  immediately after: recording now refuses and names `reopenQuarter`,
  which leaves the reason on the record. It stays written down because
  the window existed, and because reopening a filed quarter is itself a
  thing the gestoría may want to hear about rather than discover.
- **The questions for the gestoría**, in two lines: _does an invoice
  issued outside this system belong in this system's register at all,
  and if so must it be excluded from the quarterly VAT package you are
  already holding the paper for?_ And: _for 53/26 specifically, dated in
  a quarter you may already have closed, do you want it in the package
  or only on the job's file?_
- **What is NOT at stake:** no document is produced, no number is taken,
  the hash chain is untouched, and any record can be removed with
  `removeExternalInvoice` while nothing is hung on it.
  **legally_verified: false.**

## 13. Correcting an issued invoice by withdrawing and re-issuing it (2026-11-05)

- **What was asked.** The client needs to change everything on an invoice —
  concept, amount, rate. The operator's framing: _«until October next year,
  electronic invoicing is not mandatory, so for the momment this can be done»_,
  and then, of the two routes offered, _«ok, go with 1»_: surface the existing
  withdrawal as a correction rather than make an issued invoice editable.
- **What was built.** «Corregir la factura» chains `undoLastInvoice` and
  `issueInvoice`: the number is withdrawn, the generator opens armed with what
  the document said, and the corrected invoice is issued under the same number.
  No field on an issued invoice is editable, and every refusal §11 lists still
  applies — `invoiceCorrectBlock` reads them from `invoiceUndoBlock` and adds
  one of its own, the year boundary.
- **THE ESCALATION WORTH NAMING.** §11 asked the gestoría whether withdrawing
  an invoice that was never sent is acceptable _as a normal correction, or only
  as a one-off for this first mis-numbered document_. That question is still
  open, and this change answers it in the product: it is now a routine,
  operator-facing path with a button on every correctable invoice. If the
  answer comes back «one-off», what has to be removed is this screen, not just
  the engine method.
- **TWO TIMETABLES ARE BEING CONFLATED, and neither was verified here.** The
  client's «October next year» matches neither date this file already holds.
  §1 (verified 2026-07-16) puts Verifactu's software duties at **2027-01-01 for
  IS taxpayers** and 2027-07-01 for the rest; a S.L. is an IS taxpayer, so on
  that reading the window for a withdrawal-and-reissue closes in **under two
  months**, not in eleven. The October date is more likely the B2B mandatory
  e-invoicing calendar (Ley 18/2022 «Crea y Crece»), whose reglamento was still
  unpublished at the last check and which is a different obligation with a
  different clock. No source was read today for either; §1's own sources are
  from 2026-07-16 and this entry adds none.
- **The question for the gestoría**, in one line: _from which date must this
  company's invoicing software stop allowing an issued invoice to be withdrawn
  and re-issued — 2027-01-01 (Verifactu, IS taxpayers), 2027-07-01, or the
  later B2B e-invoicing date the client has in mind?_
- **What is NOT at stake:** nothing sent, collected, rectified or filed can be
  corrected — each is refused by name — and nothing from another financial year.
  The withdrawal and its stated reason stay in the audit log. **legally_verified:
  false.**

## 14. A factura addressed to someone other than the client who signed (2026-11-05)

- **What happens in the business.** A property manager asks for the quote in
  their own name, manages dozens of flats, and at invoicing time hands over the
  owner of the one that was worked on: _«los presupuestos se los hacemos a su
  nombre y luego ellos nos pasan los datos del cliente para la factura»_.
- **What was built.** A client can invoice under another: the quote, the
  contract and the job stay with the manager, and the factura carries the
  owner's name, NIF and address. One scope, so the same work cannot be billed
  to both. An issued factura can be moved to another name by the two routes
  described in §13's sibling logic — withdrawn and re-issued while nobody holds
  it, abono plus replacement once it has gone out.
- **THE QUESTION THIS DOES NOT ANSWER.** Whether the manager contracts **in
  their own name** — in which case the sale is to the manager, and they
  re-invoice the owner — or **as agent for the owner**, in which case the
  factura must name the owner. Art. 6 RD 1619/2012 requires the acquirer's name
  and NIF; it does not tell us who the acquirer is when an administrador de
  fincas signs. What the client describes is the agency pattern and it is
  completely standard practice; the quote being in the manager's name is weak
  evidence of it, and no source was read today either way.
- **AND WHAT IT MOVES, which is not only a name.** §2's reduced 10% on dwelling
  renovation depends on who the recipient is and what the dwelling is used for.
  A factura to an administradora (a company, managing flats it does not live
  in) and the same work to the resident owner are not obviously the same
  transaction for that purpose. The rate is NOT inferred from the recipient
  anywhere in this change: the operator chooses it on the invoice screen, per
  invoice, which is where a human decision belongs — but somebody has to tell
  her what the right answer is.
- **The questions for the gestoría**, in one line each: _when La Roca Golf asks
  for the quote and names the flat owner for the factura, who is the acquirer?_
  And: _does the 10% survive the change of recipient, or does billing the
  manager put it at 21%?_
- **What is NOT at stake:** nothing can be billed twice — one job has one scope
  however many legal persons receive paper for it — and an entity cannot be
  moved underneath a client that already has issued invoices.
  **legally_verified: false.**

## 15. Rewriting an issued factura in place (2026-11-06)

- **The mandate.** _«The whole idea is to make the invoices editable without
  the need for re-invoicing — this, until the Factura Electrónica starts»_, after
  the abono-and-replacement route of §14 was shown and rejected. Implemented:
  an issued factura can be rewritten under its own number — recipient, lines,
  rate, withholding — with no credit note and no second document.
- **What the product now does.** The number, the date and the series never
  move. Every version the document had before an edit is kept on the record
  with its author, date and stated reason. The chained event record (VFU-01) is
  recomputed from the edit forward, so the chain still verifies instead of
  asserting that nothing changed. Three cases refuse the edit by name: the
  quarter has gone to the gestoría (reopen it, or issue a rectificativa), a
  rectificativa already references it, or more money has been collected against
  it than the edit would leave owing.
- **NOT VERIFIED HERE, and this is the entry's point.** No source was read on
  whether rewriting a factura that has already been delivered is permissible at
  all. Art. 15 RD 1619/2012 provides the rectificativa as THE remedy for a
  factura whose content is wrong, and nothing in this change argues that it
  does not apply — the argument made is practical, not legal: that until the
  software is required to keep immutable records, the client prefers one
  correct document over three. The system cannot tell whether a given factura
  reached its customer, so it cannot distinguish the defensible case (nobody
  has it) from the indefensible one (they do).
- **The questions for the gestoría**, in one line each: _may a factura that has
  been sent to the customer be re-issued corrected under the same number, or
  does that always require a rectificativa?_ And: _from which date must this
  company's software stop allowing it — 2027-01-01 (Verifactu for sociedades,
  §1), 2027-07-01, or the later B2B e-invoicing date the client has in mind?_
- **What is NOT at stake:** nothing can be edited inside a quarter already sent
  to the gestoría, nothing that an abono already corrects, and nothing below
  what has been collected against it. The audit log and the per-factura
  revision history keep every version. **legally_verified: false.** The
  standing objection is OBJECTIONS §8.

## 16. Supplier invoices with two VAT rates, and a supplier's prepayment (2026-11-27)

Both found in the client's own T4 folder while preparing the bulk invoice
load. Neither is decided here; both are kept OUT of the load until the gestoría
answers, so the books carry nothing that might be wrong in a way nobody sees.

- **Mixed-rate invoice.** Obramat `036-0010-554647` (27/10/2026) itemises two
  rates on one document: 98,35 € at 21 % (IVA 20,65) and 53,64 € at 10 % (IVA
  5,36, a waste-collection bag service), total 178,00 €. A supplier bill in
  this product holds **one** rate. Filing it with a single rate makes the totals
  right and the per-rate breakdown wrong: 53,64 € would sit in the 21 % line of
  the summary the gestoría files from. The product does not do that silently.
  **Question:** _confirm the 10 % on a waste-management service sold to a
  company is correct; and is it acceptable meanwhile to record this invoice as
  two entries (one per rate) under the same number, or must the product store
  several rates per invoice before it is filed?_
- **Prepayment (anticipo).** BigMat document `ZVA20199766` (16/10/2026, 88,30 €
  - 21 % = 106,84 €) is not a credit note — an earlier assumption that every
    `ZVA` document was one was wrong, and was removed before anything was
    loaded. It is a payment Canei made in advance, later drawn down to settle
    three invoices (`BIG-0008` 29,23 €, `BIG-0009` 42,51 €, `BIG-0015` 19,81 €;
    91,55 € in all). The document itself is missing from the folder. It carries
    VAT, and so do the three invoices that consume it, in full.
    **Question:** _is VAT being counted twice on the 91,55 € consumed, and if so,
    how should the anticipo be recorded — as an invoice, as a payment on account
    with no VAT of its own, or regularised by a rectificativa from BigMat?_
- **The vale is understood, and loaded.** BigMat `VAL 20123799` (−100 €, at 0 %,
  "cheque acción comercial, operación no sujeta a IVA") is a separate credit
  from the 88,09 € return `00003-2026/A2181/00000523`, which was refunded to the
  card. The vale paid 100 € of invoice `00002-2026/A2181/00019704` (157,38 €; the
  card paid 57,38 €). Loaded as Diorca recorded it. **Question, lighter:** _the
  note cites art. 20.1º LIVA (exemptions) for an operation it calls "no
  sujeta" (art. 7) — which applies?_
- **Also for the gestoría, same message.** The three autónomos in the quarter
  (Fernando Bustos Gregorio, Jorge Garcia Garcia, Oleg Belenciuc) invoice 21 %
  with **no** IRPF retention — consistent with an empresarial rather than a
  profesional activity, but theirs to confirm. Anthropic, PBC invoices from an
  Irish EU VAT number with no Spanish VAT (reverse charge): theirs to treat.

- **Update 14/12 (S197).** The product now stores **several rates per invoice**
  (one line per rate, each with its base and printed tax), counts each line
  under its own rate in the quarter's VAT summary, and exports the breakdown.
  So the second half of the first question is answered on the product side:
  neither invoice has to be split into two entries. BigMat `ZCO25941514`
  (61,41 € base, 68,31 €: roughly 54,51 € at 10 % and 6,90 € at 21 %) is the
  second case found. What remains for the gestoría is unchanged: whether the
  10 % lines are correctly charged, and anything about how they are declared.
  Both invoices stay out of the books until the PDF figures are confirmed.

**legally_verified: false.**

## 17. Reading supplier invoices with the user's own Claude (2026-12-12)

`legally_verified: false`.

**Decision, 14/12/2026 — the operator signs off and switches it on in
production** («The connector in production … Please do it»), after the full
pilot on dev passed. This is the operator's business decision, recorded as
such; it is not a lawyer's review, which is why the flag above stays false.
The connector now answers in every environment; `CONNECTOR_DISABLED=1` on the
server turns every connector path off again without a deploy. What the
decision rests on, and what each user must do before connecting:

1. **Turn OFF «Help improve Claude»** (Claude › Settings › Privacy) on every
   account that uses the connector — Diorca's and the operator's. Under the
   current consumer terms a chat may otherwise be used to train models and be
   kept far longer than a deleted chat. This is the condition that matters most.
2. **Delete each chat** once its batch is registered; Claude reminds them.
3. **Sign in with a named ERP user** with write access. Shared-link sessions are
   refused outside dev, so every write is attributable to a person («… · Claude»).
4. Canei, as controller, is told that Anthropic processes these documents.

Still open, for whenever the company wants it verified: whether consumer terms
suffice for company data or a plan with Anthropic's data processing agreement
(Team/Enterprise) is preferable, and the retention of deleted chats.

When a person registers invoices through the ERP connector in Claude, the image
of each invoice and what Claude says about it are **processed on Anthropic's
servers (US)** — the model does not run on the person's device. Supplier
invoices carry personal data (self-employed suppliers' names and tax ids).
Agreed with the operator (12/12): the user deletes each chat once the batch is
registered, and Claude reminds them. Open before production:

- Personal Pro plans run under Anthropic's consumer terms. Confirm the
  «use chats to improve the model» setting is OFF on every account that will
  use the connector, and whether the consumer terms suffice for company data or
  a plan with Anthropic's data processing agreement is needed.
- Deleting a chat removes it from the account at once; Anthropic's own
  retention of deleted chats (≈30 days per its published policy, longer if
  flagged) must be confirmed against the current terms.
- Inform Canei (as controller) that this processor is used, and record it.

The invoices themselves stay in the ERP: the legal retention period (4 years
tax, 6 years Código de Comercio) applies to the ERP's copy, and nothing in this
process deletes it.
