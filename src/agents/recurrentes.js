// AGENTE RECURRENTES — solo lectura. Fase 3A (ítem 14 de la matriz).
// Por compañía y proveedor, encuentra lo que llega TODOS los meses (luz, agua, teléfono, alquiler,
// honorarios, suscripciones…) y avisa: (a) si en el último mes cerrado faltó la factura, y
// (b) si el monto se salió mucho de lo normal, y (c) si el gasto del mes quedó registrado dos veces:
// una con la factura y otra con el pago o un asiento manual (control 8 de la firma). En IASIMA las facturas entran por el buzón: una que
// falta casi siempre es una que hay que reclamar (Victor), no un asiento que inventar.
//
// Configuración: RECURRENTES_VENTANA (meses que se miran hacia atrás, 6), RECURRENTES_MINIMO
// (en cuántos de esos meses tiene que aparecer, 5), RECURRENTES_DESVIO (% de desvío, 50),
// RECURRENTES_MES (el mes a evaluar, AAAA-MM; por omisión el último mes cerrado).
import { mesDe, sumarMeses, hoyLocal, mediana } from "../lib/meses.js";
import { Clasificador } from "../clasificador.js";
import { idDe, nombreDe, rangoMes, r2, leerCuentas, mesAEvaluar, ultimaFechaPorCompania } from "../lib/contable.js";

export const meta = {
  id: "recurrentes", nombre: "RECURRENTES", puesto: "Vigila los servicios de cada mes",
  modelo: "account.move", escribe: false
};

const SERVICIOS = new Set(["electricidad", "agua", "telecomunicaciones"]);
// Error 78 (log del 30-dic): un comercio donde se compra seguido no es un servicio mensual. No «falta» la factura del
// supermercado: se compró o no se compró. Se distinguen por el nombre o la actividad del proveedor y por cuántos
// documentos emiten al mes (un servicio factura una o dos veces; al comercio se le compra muchas).
const RE_COMERCIO = /supermercado|super ?mercado|hipermercado|minisuper|mini super|abastecedor|pulperia|restaurante|\bsoda\b|cafeteria|\bcafe\b|coffee|panaderia|reposteria|pizzeria|pizza|comidas? rapidas?|marisqueria|\bbar\b|licorera|carniceria|verduleria|ferreteria|deposito de materiales|libreria|farmacia|gasolinera|estacion de servicio|servicentro|bomba|tienda|bazar|almacen|parqueo|peaje/;
const sinTilde = t => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
export function claseDeRecurrente({ proveedor, actividad, servicioPublico, documentosPorMes }) {
  if (servicioPublico) return "servicio";
  if (RE_COMERCIO.test(sinTilde(`${proveedor} ${actividad || ""}`))) return "compra-frecuente";
  return documentosPorMes >= 3 ? "compra-frecuente" : "servicio";
}

export async function ejecutar({ odoo, cfg, log, db = null }) {
  const t0 = Date.now();
  await odoo.conectar();
  const ventana = Number(cfg.RECURRENTES_VENTANA || 6), minimo = Number(cfg.RECURRENTES_MINIMO || Math.max(2, ventana - 1));
  const umbral = Number(cfg.RECURRENTES_DESVIO || 50) / 100;
  const campos = ["company_id", "partner_id", "invoice_date", "amount_total", "amount_total_signed", "state", "currency_id"];
  const dominio = [["move_type", "=", "in_invoice"], ["state", "in", ["draft", "posted"]], ["invoice_date", "!=", false]];
  let facturas;
  try { facturas = await odoo.leerTodo("account.move", dominio, [...campos, "economic_activity_purchase_id"]); }
  catch { facturas = await odoo.leerTodo("account.move", dominio, campos); }
  log(`${facturas.length} facturas de proveedor con fecha`);

  // Mes a evaluar: el último cerrado respecto de hoy, o del documento más reciente si la base está
  // congelada (ALERTA_REFERENCIA=ultimo-correo).
  const ultimo = facturas.reduce((m, f) => (f.invoice_date > m ? f.invoice_date : m), "");
  const referencia = cfg.ALERTA_REFERENCIA === "ultimo-correo" && ultimo ? ultimo : hoyLocal();
  // Error 61 (log del 27-dic): en Cierre de mes la columna «Recurr.» salía en «?» para todas las compañías porque, con la
  // base congelada, este agente tomaba el mes anterior a la factura MÁS NUEVA y los demás (Cierre, Estados, Controles…)
  // el anterior al mes en que la compañía típica dejó de registrar (mediana): evaluaban meses distintos. Ahora usa la
  // misma referencia que ellos; si no se puede leer (sin apuntes), queda la de antes.
  let mes = cfg.RECURRENTES_MES || null;
  if (!mes && cfg.ALERTA_REFERENCIA === "ultimo-correo") { try { mes = mesAEvaluar(cfg, null, await ultimaFechaPorCompania(odoo)); } catch { mes = null; } }
  if (!mes) mes = sumarMeses(mesDe(referencia), -1);
  const meses = Array.from({ length: ventana }, (_, i) => sumarMeses(mes, i - ventana));   // los N anteriores
  log(`Mes evaluado ${mes}; se miran ${meses[0]} a ${meses[meses.length - 1]}`);

  const clas = new Clasificador({});
  const grupos = new Map();
  for (const f of facturas) {
    if (!f.partner_id || !f.company_id) continue;
    const m = mesDe(f.invoice_date);
    if (m !== mes && !meses.includes(m)) continue;
    const k = `${f.company_id[0]}|${f.partner_id[0]}`;
    const g = grupos.get(k) || { companiaId: f.company_id[0], compania: f.company_id[1], proveedorId: f.partner_id[0], proveedor: f.partner_id[1],
      actividad: null, porMes: new Map(), docs: new Map() };
    if (Array.isArray(f.economic_activity_purchase_id)) g.actividad = f.economic_activity_purchase_id[1];
    // En colones siempre (amount_total_signed): un proveedor que factura en dólares un mes y en colones otro no
    // se compara en monedas distintas. Sin el campo (simulado viejo), el total del documento.
    const monto = f.amount_total_signed != null && f.amount_total_signed !== false ? Math.abs(Number(f.amount_total_signed) || 0) : (Number(f.amount_total) || 0);
    g.porMes.set(m, (g.porMes.get(m) || 0) + monto);
    g.docs.set(m, (g.docs.get(m) || 0) + 1);
    grupos.set(k, g);
  }

  // Lo que una persona marcó como «no recurrente» (compañía y proveedor) no se vigila más.
  const marcados = new Set((db && db.noRecurrentes ? db.noRecurrentes() : []).map(x => `${x.compania_id}|${x.proveedor_id}`));
  const recurrentes = [], faltantes = [], desvios = [], frecuentes = [];
  let descartados = 0;
  for (const g of grupos.values()) {
    const presentes = meses.filter(m => g.porMes.has(m));
    // recurrente: en casi todos los meses de la ventana y en los dos últimos (no algo que ya se dejó de comprar)
    if (presentes.length < minimo || !g.porMes.has(meses[meses.length - 1]) || !g.porMes.has(meses[meses.length - 2])) continue;
    const tipo = clas.tipoDeProveedor(g.actividad);
    const tipico = mediana(presentes.map(m => g.porMes.get(m)));
    const r = { compania: g.compania, companiaId: g.companiaId, proveedor: g.proveedor, proveedorId: g.proveedorId,
      tipo: tipo?.id || null, servicioPublico: SERVICIOS.has(tipo?.id), mesesConFactura: presentes.length,
      montoTipico: Math.round(tipico * 100) / 100, ultimoMes: [...meses].reverse().find(m => g.porMes.has(m)) };
    if (marcados.has(`${g.companiaId}|${g.proveedorId}`)) { descartados++; continue; }
    r.documentosPorMes = mediana(presentes.map(m => g.docs.get(m) || 0));
    r.clase = claseDeRecurrente({ proveedor: g.proveedor, actividad: g.actividad, servicioPublico: r.servicioPublico, documentosPorMes: r.documentosPorMes });
    if (r.clase === "compra-frecuente") { frecuentes.push(r); continue; }      // se informa aparte; no se le reclama nada
    recurrentes.push(r);
    if (!g.porMes.has(mes)) { faltantes.push(r); continue; }
    const monto = g.porMes.get(mes);
    const dif = monto - tipico;
    if (tipico > 0 && Math.abs(dif) / tipico > umbral && Math.abs(dif) >= 5000)
      desvios.push({ ...r, monto: Math.round(monto * 100) / 100, desvioPct: Math.round((dif / tipico) * 100) });
  }
  // (c) Gasto registrado dos veces: en el mes evaluado, por compañía y proveedor recurrente, lo que fue a
  // cuentas de gasto desde facturas contra lo que fue a gasto desde otros asientos (pagos, manuales).
  const duplicados = [];
  if (recurrentes.length) {
    try {
      const [dM, hM] = rangoMes(mes);
      const provs = [...new Set(recurrentes.map(r => r.proveedorId))];
      const ls = await odoo.leerTodo("account.move.line", [["parent_state", "=", "posted"], ["date", ">=", dM], ["date", "<", hM], ["partner_id", "in", provs],
        ["account_id.account_type", "in", ["expense", "expense_direct_cost"]]], ["company_id", "partner_id", "move_id", "account_id", "balance", "date"]);
      const movIds = [...new Set(ls.map(l => idDe(l.move_id)))], tipoMov = new Map();
      for (let i = 0; i < movIds.length; i += 500)
        for (const m of await odoo.leer("account.move", "search_read", [[["id", "in", movIds.slice(i, i + 500)]], ["move_type", "name"]], {})) tipoMov.set(m.id, m);
      const ctas = await leerCuentas(odoo, [...new Set(ls.map(l => idDe(l.account_id)))]);
      // Error 77 (log del 30-dic): el ajuste por diferencial cambiario de la factura no es el gasto registrado otra vez.
      // No cuentan las cuentas de diferencial (las configuradas en la compañía y las que se llaman así), y solo se avisa
      // si el asiento se parece en monto a una factura del proveedor (±5 %): unos pocos colones no son un duplicado.
      const deCambio = new Set();
      try { for (const c of await odoo.leer("res.company", "search_read", [[], ["income_currency_exchange_account_id", "expense_currency_exchange_account_id"]], {})) for (const k of ["income_currency_exchange_account_id", "expense_currency_exchange_account_id"]) if (idDe(c[k])) deCambio.add(idDe(c[k])); } catch { /* sin esos campos: por nombre */ }
      const esDeCambio = l => deCambio.has(idDe(l.account_id)) || /diferencial? cambiari|diferencias? de cambio|tipo de cambio|exchange/i.test(ctas.get(idDe(l.account_id))?.nombre || "");
      const porPar = new Map();
      for (const l of ls) {
        if (esDeCambio(l)) continue;
        const m = tipoMov.get(idDe(l.move_id)), esFactura = ["in_invoice", "in_refund"].includes(m?.move_type);
        const k = `${idDe(l.company_id)}|${idDe(l.partner_id)}`;
        const g = porPar.get(k) || { companiaId: idDe(l.company_id), proveedorId: idDe(l.partner_id), enFacturas: 0, enAsientos: 0, facturas: new Set(), asientos: new Set(), cuentas: new Set(), porFactura: new Map(), porAsiento: new Map() };
        const monto = Number(l.balance) || 0;
        const doc = m?.name || nombreDe(l.move_id);
        if (esFactura) { g.enFacturas += monto; g.facturas.add(doc); g.porFactura.set(doc, (g.porFactura.get(doc) || 0) + monto); }
        else { g.enAsientos += monto; g.asientos.add(doc); g.porAsiento.set(doc, (g.porAsiento.get(doc) || 0) + monto); }
        g.cuentas.add(ctas.get(idDe(l.account_id))?.nombre || String(idDe(l.account_id)));
        porPar.set(k, g);
      }
      for (const g of porPar.values()) {
        if (!(g.enFacturas > 1 && g.enAsientos > 1)) continue;
        // montos parecidos: cada asiento que calza (±5 %) con una factura del proveedor, o con el total facturado
        const facts = [...g.porFactura.values()].filter(v => v > 0), parecido = (a, b) => Math.abs(a - b) <= Math.max(0.05 * b, 1);
        const repetidos = [...g.porAsiento].filter(([, v]) => v > 0 && (facts.some(f => parecido(v, f)) || parecido(v, g.enFacturas)));
        if (!repetidos.length) continue;
        g.asientos = new Set(repetidos.map(([doc]) => doc)); g.enAsientos = repetidos.reduce((t, [, v]) => t + v, 0);
        const r = recurrentes.find(x => x.companiaId === g.companiaId && x.proveedorId === g.proveedorId);
        if (!r) continue;
        duplicados.push({ compania: r.compania, companiaId: g.companiaId, proveedor: r.proveedor, proveedorId: g.proveedorId, servicioPublico: r.servicioPublico, mes,
          enFacturas: r2(g.enFacturas), enAsientos: r2(g.enAsientos), duplicado: r2(Math.min(g.enFacturas, g.enAsientos)), facturas: [...g.facturas].slice(0, 5), asientos: [...g.asientos].slice(0, 5), cuentas: [...g.cuentas].slice(0, 3) });
      }
      duplicados.sort((a, b) => (b.servicioPublico - a.servicioPublico) || b.duplicado - a.duplicado);
    } catch (e) { log(`Sin revisar gastos registrados dos veces: ${e.message}`); }
  }

  const orden = (a, b) => (b.servicioPublico - a.servicioPublico) || a.compania.localeCompare(b.compania);
  faltantes.sort(orden); desvios.sort((a, b) => Math.abs(b.desvioPct) - Math.abs(a.desvioPct));
  const ciasAfectadas = new Set(faltantes.map(f => f.compania));

  const alertas = [];
  if (faltantes.length) alertas.push({ nivel: "alto",
    texto: `${faltantes.length} servicios recurrentes sin factura en ${mes} (${ciasAfectadas.size} compañías). Hay que reclamarlas al proveedor o confirmar que se dieron de baja.`,
    detalle: faltantes.slice(0, 10).map(f => `${f.compania} — ${f.proveedor}${f.servicioPublico ? " (servicio público)" : ""}: ~₡${Math.round(f.montoTipico).toLocaleString("es-CR")} por mes, última en ${f.ultimoMes}`) });
  if (desvios.length) alertas.push({ nivel: "alto",
    texto: `${desvios.length} servicios recurrentes con un monto fuera de lo normal en ${mes}.`,
    detalle: desvios.slice(0, 10).map(d => `${d.compania} — ${d.proveedor}: ₡${Math.round(d.monto).toLocaleString("es-CR")} contra ~₡${Math.round(d.montoTipico).toLocaleString("es-CR")} (${d.desvioPct > 0 ? "+" : ""}${d.desvioPct} %)`) });
  if (duplicados.length) alertas.push({ nivel: "alto",
    texto: `${duplicados.length} servicios recurrentes con el gasto de ${mes} registrado dos veces: una con la factura y otra con el pago o un asiento manual (₡${Math.round(duplicados.reduce((t, d) => t + d.duplicado, 0)).toLocaleString("es-CR")} de más en gasto).`,
    detalle: duplicados.slice(0, 10).map(d => `${d.compania} — ${d.proveedor}${d.servicioPublico ? " (servicio público)" : ""}: ${Math.round(d.enFacturas).toLocaleString("es-CR")} en ${d.facturas.join(", ")} y ${Math.round(d.enAsientos).toLocaleString("es-CR")} en ${d.asientos.join(", ")}`) });
  if (!alertas.length) alertas.push({ nivel: "ok", texto: `Todos los servicios recurrentes llegaron en ${mes} con montos normales y sin registros duplicados.`, detalle: [] });

  return {
    agente: meta.nombre, titulo: `Servicios recurrentes de ${mes}`, corrida: new Date().toISOString(),
    segundos: Math.round((Date.now() - t0) / 100) / 10, llamadasOdoo: odoo.llamadas,
    mes, ventana: meses, totales: { recurrentes: recurrentes.length, faltantes: faltantes.length, desvios: desvios.length, duplicados: duplicados.length, companias: ciasAfectadas.size, comprasFrecuentes: frecuentes.length, noRecurrentes: descartados },
    cuantos: { faltantes: faltantes.length, desvios: desvios.length, duplicados: duplicados.length, recurrentes: recurrentes.length, frecuentes: frecuentes.length },
    frecuentes: frecuentes.sort((a, b) => a.compania.localeCompare(b.compania)).slice(0, 300),
    faltantes: faltantes.slice(0, 300), desvios: desvios.slice(0, 200), duplicados: duplicados.slice(0, 200), recurrentes: recurrentes.slice(0, 800), alertas
  };
}
