/* =============================================================================
   FACTURAS EMITIDAS ANTES DE LA PLATAFORMA, COMO UNA HOJA SUBIDA.

   Para qué: la puesta al día. Al conciliar el banco aparecen cobros de
   facturas que la empresa emitió con su herramienta anterior, de obras que
   nunca se cargaron —«FACTURA 52/26», «PELAZ 59-2026»—, y registrarlas una a
   una desde el formulario es lento cuando son veinte.

   El mismo camino que la hoja de facturas de proveedor (`erp-bill-import.js`):
   LEER, PLANEAR, APLICAR, y nada se escribe hasta el segundo botón. Cada fila
   acaba en `registerExternalInvoice`, la misma puerta que el formulario y el
   botón del banco, así que las reglas son las mismas por las tres vías: el
   número es el del papel y no se acuña ninguno, el trimestre ya enviado a la
   gestoría no se toca, y la base + IVA − retención tiene que dar el total.

   Y LA MISMA LLAVE: si la empresa ha apagado «Permitir registrar facturas
   emitidas antes de la plataforma», el plan entero sale bloqueado y lo dice.

   EL CLIENTE, POR SU NIF. Si ya está en el fichero se usa ése; si no, se crea
   con el nombre y el NIF de la hoja y nada más —la factura ya existe y no se
   imprime, así que no hace falta su dirección—. Una fila sin NIF no entra:
   es lo único que la gestoría necesita de verdad del cliente.

   LA OBRA, SI LA HAY. Si la columna «Obra» trae el código de una obra que ya
   está en la plataforma, la factura cuelga de ella; si trae otra cosa, se
   guarda como texto —cómo se llamaba aquel trabajo—; y vacía también vale.

   EL IVA, COMPROBADO. El total es lo que el cliente pagó y lo que el banco
   enseña, así que manda: la cuota es total − base + retención. Si la hoja trae
   el tipo, la cuota tiene que salir de él al céntimo; si no lo trae, se busca
   entre los tipos de la empresa el único que la da. Si ninguno la da, la fila
   no entra: inventarse un 11,2 % es peor que preguntar.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === "object" && module.exports)
    module.exports = factory(require("./erp-import.js"), require("./erp-engine.js"));
  else root.ErpPriorInvoiceImport = factory(root.ErpImport, root.ErpEngine);
})(typeof globalThis !== "undefined" ? globalThis : this, function (ErpImport, ErpEngine) {
  "use strict";

  var COLUMNS = [
    { key: "number", lab: "Nº factura" },
    { key: "date", lab: "Fecha" },
    { key: "customerTaxId", lab: "NIF/CIF cliente" },
    { key: "customerName", lab: "Cliente" },
    { key: "project", lab: "Obra" },
    { key: "concept", lab: "Concepto" },
    { key: "base", lab: "Base imponible" },
    { key: "vatRate", lab: "IVA %" },
    { key: "irpf", lab: "Retención" },
    { key: "total", lab: "Total" },
    { key: "dueDate", lab: "Vencimiento" },
  ];
  // Llegan como números de la hoja: pasarlos a texto antes de tiempo es como
  // un flotante de quince decimales acaba leído como euros.
  var RAW = { base: 1, total: 1, vatRate: 1, irpf: 1, date: 1, dueDate: 1 };

  function fold(s) {
    return String(s == null ? "" : s)
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }
  function text(s) {
    return String(s == null ? "" : s)
      .replace(/\s+/g, " ")
      .trim();
  }
  function squash(v) {
    return String(v == null ? "" : v)
      .toUpperCase()
      .replace(/[^0-9A-Z]/g, "");
  }
  /** «21», «21 %» o 0,21 (celda con formato de porcentaje): el mismo 21 %. */
  function toVatBp(v) {
    if (v == null || v === "") return null;
    var n = typeof v === "number" ? v : Number(text(v).replace(/%/g, "").replace(",", "."));
    if (!isFinite(n) || n < 0) return NaN;
    if (n > 0 && n < 1) n = n * 100;
    return Math.round(n * 100);
  }

  /* ---------- leer ---------- */

  function findHeader(raw) {
    for (var i = 0; i < raw.length && i < 50; i++) {
      var row = raw[i] || [];
      var col = {};
      for (var c = 0; c < row.length; c++) {
        var f = fold(row[c]);
        if (!f) continue;
        for (var k = 0; k < COLUMNS.length; k++)
          if (col[COLUMNS[k].key] == null && fold(COLUMNS[k].lab) === f) col[COLUMNS[k].key] = c;
      }
      if (col.number != null && col.base != null && col.total != null && col.customerTaxId != null)
        return { rowIndex: i, col: col };
    }
    return null;
  }

  /** Lee la primera pestaña que tenga los encabezados, sea cual sea. */
  function parse(buffer) {
    var reads = [];
    for (var i = 1; i <= 3; i++) reads.push(ErpImport.parseXlsxRows(buffer, i));
    return Promise.all(reads).then(function (sheets) {
      for (var s = 0; s < sheets.length; s++) {
        var raw = sheets[s];
        var h = findHeader(raw);
        if (!h) continue;
        var rows = [];
        for (var r = h.rowIndex + 1; r < raw.length; r++) {
          var line = raw[r] || [];
          var any = line.some(function (v) {
            return text(v) !== "";
          });
          if (!any) continue;
          var rec = { row: r + 1 };
          COLUMNS.forEach(function (c) {
            var ix = h.col[c.key];
            var v = ix == null ? "" : line[ix];
            rec[c.key] = RAW[c.key] ? (v == null ? "" : v) : text(v);
          });
          rows.push(rec);
        }
        return { rows: rows, headerRowIndex: h.rowIndex };
      }
      throw new Error(
        "No encuentro la fila de encabezados. Descarga la plantilla y usa sus columnas: " +
          COLUMNS.map(function (c) {
            return c.lab;
          }).join(", "),
      );
    });
  }

  /* ---------- lo que el fichero HARÍA ---------- */

  /**
   * Compara la hoja contra el libro y devuelve lo que pasaría: `creates` (con
   * sus avisos), `unchanged` (ya registradas: la segunda pasada no hace nada),
   * `errors` (fila y motivo) y `blocked` cuando la empresa ha cerrado la
   * puerta.
   */
  function plan(erp, rows) {
    var out = { creates: [], unchanged: [], errors: [], blocked: null };
    if (!erp.allowPriorInvoices())
      out.blocked =
        "Registrar facturas emitidas antes de la plataforma está desactivado. Se activa en Configuración › Empresa.";
    var st = erp.state || {};
    var parties = (st.parties || []).filter(function (p) {
      return p.active !== false;
    });
    var projects = st.projects || [];
    var invoices = st.invoices || [];
    var ourTaxId = squash((st.config || {}).taxId);
    var rates = ((ErpEngine.LISTS && ErpEngine.LISTS.vatRates) || [2100, 1000, 500, 0]).slice();
    var sent = (st.packagesSent || []).reduce(function (m, p) {
      m[p.quarter] = !p.reopened; // la última palabra de cada trimestre manda
      return m;
    }, {});
    var seen = {};
    var newByTax = {};

    rows.forEach(function (r) {
      var err = function (msg) {
        out.errors.push({ row: r.row, msg: msg });
      };
      var number = text(r.number);
      if (!number) return err("Falta el número de factura");
      var label = "«" + number + "»";
      if (seen[number])
        return err(
          label + " está dos veces en la hoja (filas " + seen[number] + " y " + r.row + ")",
        );
      seen[number] = r.row;

      /* ── la fecha ── */
      var date = ErpImport.toIsoDate(r.date);
      if (!date) return err(label + ": la fecha «" + text(r.date) + "» no se entiende");
      if (date > st.today) return err(label + ": la fecha es posterior a hoy");
      var q = ErpEngine.quarterOf(date);
      if (sent[q])
        return err(label + ": el trimestre " + q + " ya se envió a la gestoría; reábrelo antes");
      var due = text(r.dueDate) ? ErpImport.toIsoDate(r.dueDate) : null;
      if (text(r.dueDate) && !due)
        return err(label + ": el vencimiento «" + text(r.dueDate) + "» no se entiende");

      /* ── el cliente, por su NIF ── */
      var tax = squash(r.customerTaxId);
      if (!tax) return err(label + ": falta el NIF del cliente");
      if (ourTaxId && tax === ourTaxId)
        return err(label + ": el NIF del cliente es el de la propia empresa");
      if (!ErpEngine.validTaxId(tax))
        return err(label + ": el NIF «" + text(r.customerTaxId) + "» no es válido");
      var party = parties.filter(function (p) {
        return squash(p.taxId) === tax;
      })[0];
      var flags = [];
      var name = text(r.customerName);
      if (!party) {
        if (!name && !newByTax[tax])
          return err(
            label + ": el cliente con NIF " + tax + " no está dado de alta; pon su nombre",
          );
        newByTax[tax] = newByTax[tax] || name;
        flags.push("cliente nuevo");
      }

      /* ── la obra: un código que existe, o su nombre en palabras ── */
      var proj = text(r.project);
      var prj = proj
        ? projects.filter(function (p) {
            return squash(p.code) === squash(proj);
          })[0]
        : null;

      /* ── los importes ── */
      var base = ErpImport.toCents(r.base);
      if (base == null) return err(label + ": falta la base imponible");
      if (!(base > 0)) return err(label + ": la base imponible tiene que ser mayor que cero");
      var total = ErpImport.toCents(r.total);
      if (total == null) return err(label + ": falta el total");
      var irpf = text(r.irpf) === "" ? 0 : ErpImport.toCents(r.irpf);
      if (irpf == null || irpf < 0)
        return err(label + ": la retención «" + text(r.irpf) + "» no es un importe");
      var vat = total - base + irpf;
      if (vat < 0) return err(label + ": el total es menor que la base menos la retención");
      var bp = toVatBp(r.vatRate);
      if (bp !== null && isNaN(bp))
        return err(label + ": el IVA «" + text(r.vatRate) + "» no es un porcentaje");
      if (bp !== null) {
        if (Math.abs(ErpEngine.pctOf(base, bp) - vat) > 1)
          return err(
            label +
              ": con un IVA del " +
              bp / 100 +
              " % el total sería " +
              eur(base + ErpEngine.pctOf(base, bp) - irpf) +
              ", y la hoja dice " +
              eur(total),
          );
      } else {
        var fits = rates.filter(function (b) {
          return Math.abs(ErpEngine.pctOf(base, b) - vat) <= 1;
        });
        if (fits.length !== 1) return err(label + ": no sé qué IVA lleva; pon el IVA %");
        bp = fits[0];
      }

      /* ── ¿ya está? ── */
      var prior = invoices.filter(function (i) {
        return i.number === number;
      })[0];
      if (prior) {
        var same = prior.totalCents === total && (!party || prior.partyId === party.id);
        out.unchanged.push({
          row: r.row,
          number: number,
          differs: same ? "" : "ya hay una factura con ese número y otros datos",
        });
        return;
      }

      out.creates.push({
        row: r.row,
        number: number,
        date: date,
        dueDate: due || date,
        partyId: party ? party.id : null,
        customer: party ? party.name : newByTax[tax],
        customerTaxId: tax,
        projectId: prj ? prj.id : null,
        projectRef: prj ? "" : proj,
        concept: text(r.concept),
        baseCents: base,
        vatBp: bp,
        vatCents: vat,
        irpfCents: irpf,
        totalCents: total,
        flags: flags,
      });
    });
    return out;
  }

  function eur(c) {
    var n = Math.abs(c) / 100;
    var s = n.toFixed(2).replace(".", ",");
    return (c < 0 ? "−" : "") + s.replace(/\B(?=(\d{3})+(?!\d))/g, ".") + " €";
  }

  /* ---------- la plantilla ---------- */

  /**
   * Una pestaña, escrita desde la misma lista que lee el parser. Dos filas de
   * ejemplo, inventadas: una con obra en palabras y una con retención, que es
   * el caso en que el total no es base + IVA.
   */
  function plantilla() {
    return {
      sheets: [
        {
          name: "Facturas anteriores",
          rows: [
            COLUMNS.map(function (c) {
              return c.lab;
            }),
            [
              "52/26",
              "15/09/2026",
              "12345678Z",
              "Cliente de ejemplo",
              "Reforma baño, calle Mayor 1",
              "Reforma del baño",
              "1000,00",
              "10",
              "",
              "1100,00",
              "",
            ],
            [
              "53/26",
              "30/09/2026",
              "B12345674",
              "Ejemplo Gestión, S.L.",
              "",
              "Pintura de escalera",
              "2000,00",
              "21",
              "300,00",
              "2120,00",
              "30/10/2026",
            ],
          ],
        },
      ],
    };
  }

  /* ---------- actuar ---------- */

  /**
   * Registra las altas del plan por `registerExternalInvoice`. Cada fila que
   * el motor refuse entra en `failed` con su motivo y la pasada sigue: veinte
   * facturas no se pierden porque la nueve tenga un número repetido.
   */
  function apply(erp, p, user) {
    if (p.blocked) throw new Error(p.blocked);
    var done = { created: 0, failed: [] };
    p.creates.forEach(function (c) {
      try {
        erp.registerExternalInvoice(
          {
            number: c.number,
            date: c.date,
            dueDate: c.dueDate,
            partyId: c.partyId,
            newCustomer: c.partyId ? null : { name: c.customer, taxId: c.customerTaxId },
            projectId: c.projectId,
            projectRef: c.projectRef,
            baseCents: c.baseCents,
            vatBp: c.vatBp,
            vatCents: c.vatCents,
            irpfCents: c.irpfCents,
            totalCents: c.totalCents,
            lines: c.concept ? [{ concept: c.concept, amountCents: c.baseCents }] : [],
          },
          user,
        );
        done.created++;
      } catch (e) {
        done.failed.push({ row: c.row, number: c.number, msg: e.message });
      }
    });
    return done;
  }

  return {
    COLUMNS: COLUMNS,
    parse: parse,
    plan: plan,
    apply: apply,
    plantilla: plantilla,
    eur: eur,
  };
});
