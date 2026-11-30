#!/usr/bin/env python3
"""
Build the BBVA «Movimientos» PDF fixture from the SHAPE of a real export.

Third sibling of make-bbva-pdf-fixture.py («Extracto integral») and
make-bbva-card-pdf-fixture.py (the card listing). This is the account's
movements as BBVA's web exports them today. The client's real export is never
committed — it carries an IBAN, card numbers, a holder and every payment the
company made. Structure reproduced, values invented, per decision 7 in
docs/worklog/PK7-SPEC.md.

What the real export does, and this fixture reproduces, because each one is a
way for a reader to go wrong:

  - The description is CENTRED on the date line, not written under it. With
    two or more lines the first sits ABOVE the date — and «a line after a date
    belongs to that date» files it under the movement before. The real file
    read every balance to the cent and put the wrong words beside almost every
    one of them.
  - Two type sizes: what the movement is in 8 pt, the card line and its
    continuation in 6 pt, with their own spacing (9.6 / 11.4 / 7.2 pt). The
    block is centred as a whole, so the offsets differ with its shape.
  - Six columns: F. CONTABLE, F. VALOR, CÓDIGO, CONCEPTO|BENEF./ORDENANTE,
    IMPORTE, SALDO. Amount and balance are right-aligned and carry « EUR».
  - A card payment's own line: the card number in clear or masked
    («************8765 SHOP»), then the shop. A cash withdrawal's line ends
    with the ATM's id («… 01820000 999»): the card is the FIRST token, not the
    line's last four digits.
  - BBVA trims a trailing zero: «-3,9 EUR», «-1.004,3 EUR».
  - Newest first. Several movements on one day, whose order the balances
    depend on.
  - Three pages. Page 1 carries the holder block; every page repeats the
    title, its number and the column header, none of which is a movement.
  - The accented header, in WinAnsi, as the real file prints it.

No PDF library, the same hand-rolled writer as its siblings.

Run: python3 tests/fixtures/make-bbva-movimientos-pdf-fixture.py
"""
import os

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "bbva-movimientos.pdf")
PAGE_W, PAGE_H = 595, 842
X_DATE, X_VALUE, X_CODE, X_CONCEPT = 30.0, 96.0, 162.8, 204.9
X_AMOUNT_R, X_BALANCE_R = 470.0, 566.0
BIG, SMALL = 8, 6
GAP_BIG, GAP_MIX, GAP_SMALL = 9.6, 11.4, 7.2
BETWEEN = 26.3  # last line of one movement to the first of the next
BOTTOM = 40
OPENING = 1234567  # cents, before the first movement

CARD_BUY = "5529000000008765"
CARD_CASH = "5529000000004321"
MASKED_BUY = "************8765"

# Oldest first, as the ledger reads it; printed newest first.
# (accounting date, value date, code, [8 pt lines], [6 pt lines], cents)
MOVES = [
    ("01/10/2026", "01/10/2026", "00317", ["PAGO DE NOMINAS"], ["NOMINA SEPTIEMBRE"], -450000),
    ("01/10/2026", "01/10/2026", "00919", ["PAGO CON TARJETA EN HOGAR, BRICOLAJE,", "JARDINERIA Y MASCOTA"], [CARD_BUY + " ALMACEN CONSTR.-PRUEBA", "ES"], -2342),
    ("02/10/2026", "02/10/2026", "00104", ["TRANSFERENCIA RECIBIDA"], ["CLIENTE INVENTADO SL"], 933882),
    ("03/10/2026", "03/10/2026", "00007", ["TRANSFERENCIA REALIZADA"], ["FACTURA 005"], -100430),
    ("03/10/2026", "03/10/2026", "00929", ["COMISION POR RETIRADA DE EFECTIVO EN", "CAJERO"], [CARD_CASH + " BANCO DE PRUEBA"], -390),
    ("03/10/2026", "03/10/2026", "00200", ["RETIRADA DE EFECTIVO EN CAJERO", "CON TARJETA"], [CARD_CASH + " 01820000 999"], -100000),
    ("05/10/2026", "06/10/2026", "00148", ["ADEUDO DOMICILIACION"], ["SUMINISTROS DE AGUA DE PRUEBA"], -8257),
    ("06/10/2026", "06/10/2026", "00916", ["PAGO CON TARJETA EN GASOLINERA"], [CARD_BUY + " ESTACION DE SERVICIO", "DESES"], -3000),
    ("07/10/2026", "07/10/2026", "00941", ["ADEUDO MENSUAL DE TARJETA"], [], -94901),
    ("08/10/2026", "08/10/2026", "00919", ["PAGO CON TARJETA EN HOGAR, BRICOLAJE,", "JARDINERIA Y MASCOTA"], [MASKED_BUY + " LA PLATAFORMA", "SANT JUST DESVERN ES"], -3208),
    ("09/10/2026", "09/10/2026", "00941", ["PAGO CON TARJETA EN BARES"], [MASKED_BUY + " BAR DE LA ESQUINA"], -178),
    ("12/10/2026", "12/10/2026", "00104", ["TRANSFERENCIA RECIBIDA"], ["OTRO CLIENTE INVENTADO"], 465850),
    ("14/10/2026", "14/10/2026", "00007", ["TRANSFERENCIA REALIZADA"], ["PROVEEDOR DE PRUEBA SL"], -36300),
    ("15/10/2026", "15/10/2026", "00523", ["CARGO POR PAGO DE IMPUESTOS"], [], -157845),
    ("15/10/2026", "15/10/2026", "00919", ["PAGO CON TARJETA EN HOGAR, BRICOLAJE,", "JARDINERIA Y MASCOTA"], [CARD_BUY + " FERRETERIA DEL BARRIO"], -4012),
] + [
    ("%02d/10/2026" % (16 + i // 2), "%02d/10/2026" % (16 + i // 2), "00941",
     ["PAGO CON TARJETA EN BARES"], [MASKED_BUY + " CAFETERIA %d" % (i + 1)], -(150 + 10 * i))
    for i in range(16)
] + [
    ("02/11/2026", "02/11/2026", "00317", ["PAGO DE NOMINAS"], ["NOMINA OCTUBRE"], -450000),
    ("03/11/2026", "03/11/2026", "00941", ["ADEUDO MENSUAL DE TARJETA"], [], -85046),
    ("05/11/2026", "05/11/2026", "00104", ["TRANSFERENCIA RECIBIDA"], ["CLIENTE INVENTADO SL"], 311922),
    ("26/11/2026", "26/11/2026", "00919", ["PAGO CON TARJETA EN HOGAR, BRICOLAJE,", "JARDINERIA Y MASCOTA"], [CARD_BUY + " ALMACEN CONSTR.-PRUEBA"], -28706),
    ("27/11/2026", "27/11/2026", "00007", ["TRANSFERENCIA REALIZADA"], ["FACTURA 006"], -86568),
]

def money(c):
    v = abs(c) / 100
    s = f"{v:,.2f}".replace(",", "_").replace(".", ",").replace("_", ".")
    # BBVA trims a trailing zero: «-3,9 EUR», «-1.004,3 EUR».
    if s.endswith("0") and c in (-390, -100430):
        s = s[:-1]
    return ("-" if c < 0 else "") + s + " EUR"

balances, b = [], OPENING
for m in MOVES:
    b += m[5]
    balances.append(b)
PRINTED = list(zip(MOVES, balances))[::-1]

def esc(s):
    return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

def tj(x, y, text, size=BIG):
    return f"BT /F1 {size} Tf 1 0 0 1 {x:.1f} {y:.1f} Tm ({esc(text)}) Tj ET\n"

def right(x_end, text, size=BIG):
    # Helvetica digits are 0.556 em; close enough to right-align a column.
    return x_end - len(text) * size * 0.556

def offsets(n_big, n_small):
    """Each line's offset from the block's top line, as the real file spaces them."""
    out, y, prev = [], 0.0, None
    for size in [BIG] * n_big + [SMALL] * n_small:
        if prev is not None:
            y -= GAP_BIG if (prev, size) == (BIG, BIG) else GAP_SMALL if (prev, size) == (SMALL, SMALL) else GAP_MIX
        out.append((y, size))
        prev = size
    return out

pages = []

def new_page(n):
    ops = [tj(26.3, 752.0, "Movimientos", 20)]
    head_y = 727.8
    if n == 1:
        y = 712.7
        for (l1, v1, l2, v2) in [
            ("Titular", "EMPRESA DE PRUEBA S.L.", "Fecha", "27/11/2026 a las 10:00"),
            ("Cuenta", "ES0000000000000000000000", "Periodo", "01/10/2026-27/11/2026"),
            ("Divisa", "EUR", "Importe", "Todos"),
            ("Alias", "CUENTA DE PRUEBA", "Mostrar", "Todos"),
        ]:
            ops += [tj(26.3, y, l1), tj(88.4, y, v1), tj(298.4, y, l2), tj(360.6, y, v2)]
            y -= 18.6
        head_y = 610.2
    for x, lab in [(X_DATE, "F. CONTABLE"), (X_VALUE, "F. VALOR"), (X_CODE, "CÓDIGO"),
                   (X_CONCEPT, "CONCEPTO|BENEF./ORDENANTE"), (440.1, "IMPORTE"), (542.7, "SALDO")]:
        ops.append(tj(x, head_y, lab, 7))
    return ops, head_y - 26.3

page_no = 1
ops, top = new_page(page_no)
for (d, vd, code, big, small, cents), bal in PRINTED:
    lines = offsets(len(big), len(small))
    span = -lines[-1][0]
    if top - span < BOTTOM:
        pages.append(ops)
        page_no += 1
        ops, top = new_page(page_no)
    date_y = top - (span / 2 - 0.3)
    ops += [tj(X_DATE, date_y, d), tj(X_VALUE, date_y, vd), tj(X_CODE, date_y, code)]
    for (off, size), text in zip(lines, big + small):
        ops.append(tj(X_CONCEPT, top + off, text, size))
    amt, bl = money(cents), money(bal)
    ops += [tj(right(X_AMOUNT_R, amt), date_y, amt), tj(right(X_BALANCE_R, bl), date_y, bl)]
    top = top - span - BETWEEN
pages.append(ops)

n_pages = len(pages)
for i, p in enumerate(pages, start=1):
    p.append(tj(554.7, 807.9, f"{i} / {n_pages}"))

objs = [None] * (3 + n_pages * 2)
objs[0] = "<< /Type /Catalog /Pages 2 0 R >>"
kids = " ".join(f"{4 + 2*i} 0 R" for i in range(n_pages))
objs[1] = f"<< /Type /Pages /Kids [{kids}] /Count {n_pages} /MediaBox [0 0 {PAGE_W} {PAGE_H}] >>"
# WinAnsi, so «Ó» prints as the real export prints it.
objs[2] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
for i, p in enumerate(pages):
    objs[3 + 2 * i] = f"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 3 0 R >> >> /Contents {5 + 2*i} 0 R >>"
    objs[4 + 2 * i] = ("STREAM", "".join(p).encode("cp1252"))

out = bytearray(b"%PDF-1.4\n")
offs = [0] * (len(objs) + 1)
for i, o in enumerate(objs, start=1):
    offs[i] = len(out)
    if isinstance(o, tuple):
        out += f"{i} 0 obj\n<< /Length {len(o[1])} >>\nstream\n".encode("latin-1") + o[1] + b"\nendstream\nendobj\n"
    else:
        out += f"{i} 0 obj\n{o}\nendobj\n".encode("latin-1")
xref = len(out)
out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("latin-1")
for i in range(1, len(objs) + 1):
    out += f"{offs[i]:010d} 00000 n \n".encode("latin-1")
out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode("latin-1")
with open(OUT, "wb") as f:
    f.write(bytes(out))
print("wrote", OUT, f"({n_pages} pages, {len(MOVES)} movements, "
      f"opening {OPENING / 100:.2f}, closing {balances[-1] / 100:.2f})")
