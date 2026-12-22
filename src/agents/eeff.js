// AGENTE EEFF — solo lectura. Estados financieros NIIF con control de integridad para UNA compañía y UN corte:
// lee de Odoo los saldos por cuenta a tres cortes (corte, comparativo e inicio del comparativo) y los débitos y
// créditos de los dos periodos, separa los asientos de traslado de resultados al patrimonio (cierre anual), y con
// la ficha EEFF del cliente arma el paquete (src/lib/eeff.js): base maestra, ESF, ERI, ECP, EFE, notas, controles.
//
//   --empresa=<id>        obligatorio: la compañía en Odoo
//   --corte=AAAA-MM       por omisión, el último mes cerrado
//   --comparativo=AAAA-MM por omisión, el cierre anual anterior (regla de la firma)
import { idDe, sumarPorCuenta, leerCuentas, codigosDeCuentas, ultimaFechaPorCompania, mesAEvaluar, colones } from "../lib/contable.js";
import { prepararPaquete, periodosDe, RUBRO_POR_ID } from "../lib/eeff.js";

// Tramos de antigüedad y tasas de pérdida por defecto de la firma (la ficha las puede cambiar: ecl_tasas).
export const TRAMOS_CXC = [["alDia", "Al día", 0, 0, 0.5], ["d1a30", "1 a 30 días", 1, 30, 1], ["d31a60", "31 a 60 días", 31, 60, 3], ["d61a90", "61 a 90 días", 61, 90, 10], ["d91a180", "91 a 180 días", 91, 180, 25], ["d181a365", "181 a 365 días", 181, 365, 50], ["mas365", "Más de 365 días", 366, Infinity, 100]];
export function antiguedadCxc(docs, corte, tasas = null, ultimaFecha = null) {
  const fin = new Date(`${corte}-01T00:00:00Z`); fin.setUTCMonth(fin.getUTCMonth() + 1); fin.setUTCDate(0);   // último día del corte
  const tasaDe = Object.fromEntries(TRAMOS_CXC.map(([id, , , , def]) => [id, tasas && tasas[id] != null && Number.isFinite(Number(tasas[id])) ? Number(tasas[id]) : def]));
  const tramos = TRAMOS_CXC.map(([id, tramo]) => ({ id, tramo, monto: 0, documentos: 0, tasa: tasaDe[id], perdida: 0 }));
  for (const d of docs) {
    const saldo = Math.abs(Number(d.amount_residual_signed) || 0) * (/refund$/.test(d.move_type) ? -1 : 1);
    const vence = new Date(`${d.invoice_date_due || d.invoice_date}T00:00:00Z`);
    const dias = Math.floor((fin - vence) / 86400000);
    const t = tramos.find(x => { const def = TRAMOS_CXC.find(y => y[0] === x.id); return dias >= def[2] && dias <= def[3]; }) || tramos[0];
    t.monto += saldo; t.documentos++;
  }
  for (const t of tramos) { t.monto = Math.round(t.monto); t.perdida = Math.round(t.monto * t.tasa / 100); }
  const total = tramos.reduce((s, t) => s + t.monto, 0), ecl = { total: tramos.reduce((s, t) => s + t.perdida, 0) };
  const hoy = new Date().toISOString().slice(0, 10);
  const nota = `Antigüedad calculada sobre las facturas con fecha hasta el corte que siguen con saldo pendiente en Odoo al ${hoy}${ultimaFecha && ultimaFecha.slice(0, 7) > corte ? "; como la contabilidad ya tiene movimientos posteriores al corte, los cobros recibidos después del corte no están en esta antigüedad (es una aproximación por defecto; el auxiliar histórico al corte la precisa)" : ""}. Tasas de pérdida por tramo: ${tramos.map(t => `${t.tramo} ${t.tasa} %`).join(", ")}.`;
  return { corte, tramos, total, ecl, nota, tasasPorDefecto: !tasas };
}

export const meta = { id: "eeff", nombre: "EEFF NIIF", puesto: "Prepara estados financieros NIIF con sus controles", modelo: "account.move.line", escribe: false };

export async function ejecutar({ odoo, cfg, log, db = null, args = [] }) {
  const t0 = Date.now();
  const arg = n => { const a = (args || []).find(x => String(x).startsWith(`--${n}=`)); return a ? String(a).slice(n.length + 3) : null; };
  const cia = Number(arg("empresa"));
  if (!cia) throw new Error("Hace falta --empresa=<id de la compañía en Odoo>: los estados NIIF se preparan por compañía.");
  await odoo.conectar();
  const compania = (await odoo.leer("res.company", "search_read", [[["id", "=", cia]], ["name", "vat"]], {}))[0];
  if (!compania) throw new Error(`No existe la compañía ${cia} en Odoo.`);
  const ultimas = await ultimaFechaPorCompania(odoo);
  const corte = arg("corte") || mesAEvaluar(cfg, cfg.EEFF_CORTE, ultimas);
  const periodos = periodosDe(corte, arg("comparativo"));
  log(`Estados NIIF de ${compania.name}: corte ${periodos.corte}, comparativo ${periodos.comparativo} (desde ${periodos.inicioComparativo})`);

  const dom = extra => [["company_id", "=", cia], ...extra];
  const porCuenta = mapa => new Map([...mapa.values()].map(x => [x.cuentaId, x]));
  const saldoHasta = async hasta => new Map([...porCuenta(await sumarPorCuenta(odoo, dom([["date", "<", hasta]]), { campos: ["balance:sum"] }))].map(([k, v]) => [k, v.balance]));
  const saldos = { corte: await saldoHasta(periodos.actual.hasta), comparativo: await saldoHasta(periodos.anterior.hasta), inicioComparativo: await saldoHasta(periodos.anterior.desde) };
  const movEntre = async (desde, hasta) => porCuenta(await sumarPorCuenta(odoo, dom([["date", ">=", desde], ["date", "<", hasta]])));
  const movA = await movEntre(periodos.actual.desde, periodos.actual.hasta), movB = await movEntre(periodos.anterior.desde, periodos.anterior.hasta);
  log(`${saldos.corte.size} cuentas con saldo al corte; ${movA.size} con movimiento en el periodo`);

  // cuentas: nombre y tipo (lote) y código (por compañía, como pide Odoo 18)
  const ids = [...new Set([...saldos.corte.keys(), ...saldos.comparativo.keys(), ...saldos.inicioComparativo.keys(), ...movA.keys(), ...movB.keys()])];
  const info = await leerCuentas(odoo, ids);
  let codigos = new Map();
  try { codigos = await codigosDeCuentas(odoo, { companias: [cia], log }); } catch (e) { log(`Sin códigos de cuenta: ${e.message}`); }
  const cuentas = ids.map(id => ({ id, codigo: codigos.get(id) || "", nombre: info.get(id)?.nombre || `cuenta ${id}`, tipo: info.get(id)?.tipo || "" }));

  // asientos de traslado de resultados (cierre anual): tocan a la vez cuentas de patrimonio y de resultados
  const patrimonio = cuentas.filter(c => /^equity/.test(c.tipo)).map(c => c.id), resultados = new Set(cuentas.filter(c => /^(income|expense)/.test(c.tipo)).map(c => c.id));
  const traslados = async (desde, hasta, mov) => {
    if (!patrimonio.length || !resultados.size) return;
    const lineasPat = await odoo.leerTodo("account.move.line", dom([["parent_state", "=", "posted"], ["date", ">=", desde], ["date", "<", hasta], ["account_id", "in", patrimonio]]), ["move_id"]);
    const movesIds = [...new Set(lineasPat.map(l => idDe(l.move_id)).filter(Boolean))];
    if (!movesIds.length) return;
    let n = 0;
    for (let i = 0; i < movesIds.length; i += 500) {
      const lineas = await odoo.leerTodo("account.move.line", dom([["parent_state", "=", "posted"], ["move_id", "in", movesIds.slice(i, i + 500)]]), ["move_id", "account_id", "debit", "credit"]);
      const conResultado = new Set(lineas.filter(l => resultados.has(idDe(l.account_id))).map(l => idDe(l.move_id)));
      for (const l of lineas) {
        if (!conResultado.has(idDe(l.move_id)) || !resultados.has(idDe(l.account_id))) continue;
        const m = mov.get(idDe(l.account_id)) || { debit: 0, credit: 0, balance: 0 };
        m.trasladoDebit = (m.trasladoDebit || 0) + (Number(l.debit) || 0); m.trasladoCredit = (m.trasladoCredit || 0) + (Number(l.credit) || 0);
        mov.set(idDe(l.account_id), m); n++;
      }
    }
    if (n) log(`${n} líneas de traslado de resultados al patrimonio (cierre anual) entre ${desde} y ${hasta}: no cuentan como resultado del periodo`);
  };
  await traslados(periodos.actual.desde, periodos.actual.hasta, movA);
  await traslados(periodos.anterior.desde, periodos.anterior.hasta, movB);

  const ficha = db && db.fichaEeff ? db.fichaEeff(cia) : null;
  // Antigüedad de cuentas por cobrar y pérdida crediticia esperada (NIIF 9, enfoque simplificado). Odoo guarda el
  // saldo pendiente de hoy, no el del corte: la antigüedad se calcula sobre las facturas con fecha hasta el corte que
  // siguen con saldo, y se dice así en la nota.
  let antiguedad = null;
  try {
    const finCorte = periodos.actual.hasta;
    const docs = await odoo.leerTodo("account.move", dom([["state", "=", "posted"], ["move_type", "in", ["out_invoice", "out_refund"]], ["payment_state", "in", ["not_paid", "partial"]], ["invoice_date", "<", finCorte]]),
      ["move_type", "invoice_date", "invoice_date_due", "amount_residual_signed"]);
    antiguedad = antiguedadCxc(docs, periodos.corte, ficha?.datos?.ecl_tasas || null, ultimas.get(cia)?.ultima || null);
    log(`${docs.length} facturas de venta con saldo pendiente hasta el corte; pérdida esperada ₡${colones(antiguedad.ecl.total)}`);
  } catch (e) { log(`Sin antigüedad de cuentas por cobrar: ${e.message}`); }
  const paquete = prepararPaquete({ compania: compania.name, companiaId: cia, corte: periodos.corte, comparativo: periodos.comparativo, cuentas, saldos, movimientos: { actual: movA, anterior: movB }, ficha: ficha ? { ...ficha.datos, compania: ficha.compania } : null, extras: { antiguedad } });
  paquete.odoo = { cedula: compania.vat || null, ultimaFecha: ultimas.get(cia)?.ultima || null };

  const ck = paquete.controles;
  const alertas = [];
  const errores = ck.checklist.filter(c => c.estado === "ERROR"), pendientes = ck.checklist.filter(c => c.estado === "PENDIENTE");
  if (errores.length) alertas.push({ nivel: "alto", texto: `${errores.length} controles en ERROR: no se emite versión definitiva (${errores.map(c => c.control).join(", ")}).`, detalle: ck.controles.filter(c => c.estado === "ERROR").flatMap(c => c.pruebas.filter(p => p.diferencia).slice(0, 3).map(p => `Control ${c.numero}: ${p.prueba}: diferencia ₡${colones(p.diferencia)}`)) });
  const criticas = paquete.base.observaciones.filter(o => o.nivel === "critico"), altas = paquete.base.observaciones.filter(o => o.nivel === "alto");
  if (criticas.length) alertas.push({ nivel: "alto", texto: `${criticas.length} problemas en los datos fuente.`, detalle: criticas.slice(0, 8).map(o => o.texto) });
  if (altas.length) alertas.push({ nivel: "info", texto: `${altas.length} saldos o clasificaciones por revisar antes de entregar.`, detalle: altas.slice(0, 8).map(o => o.texto) });
  if (pendientes.length || ck.pendientes.length) alertas.push({ nivel: "info", texto: `Revelaciones por completar por la administración: ${ck.pendientes.join("; ") || pendientes.map(c => c.control).join(", ")}. Se cargan en la ficha EEFF del cliente.`, detalle: [] });
  if (!ficha) alertas.push({ nivel: "info", texto: "La compañía no tiene ficha EEFF: la Nota 1 y las revelaciones de la administración quedan por completar, y las cuentas se clasificaron solo por su tipo en Odoo.", detalle: [] });
  if (!alertas.length) alertas.push({ nivel: "ok", texto: `Estados NIIF de ${compania.name} al ${periodos.corte} con los diez controles en ₡0 y todas las revelaciones completas.`, detalle: [] });
  const r = paquete.resumen;
  const totales = { compania: compania.name, companiaId: cia, corte: periodos.corte, comparativo: periodos.comparativo, cuentas: cuentas.length, activo: r.activo, pasivo: r.pasivo, patrimonio: r.patrimonio, ingresos: r.ingresos, utilidadNeta: r.utilidadNeta,
    controlesOk: ck.controles.filter(c => c.estado === "OK").length, controlesError: ck.controles.filter(c => c.estado === "ERROR").length, definitivo: ck.definitivo, completo: ck.completo, observaciones: paquete.base.observaciones.length, rubrosDudosos: paquete.base.filas.filter(f => f.dudosa && (f.montoActual || f.montoAnterior)).length };
  return { agente: meta.nombre, titulo: `Estados financieros NIIF · ${compania.name} · ${periodos.corte}`, corrida: new Date().toISOString(), segundos: Math.round((Date.now() - t0) / 100) / 10, llamadasOdoo: odoo.llamadas,
    mes: periodos.corte, totales, alertas, paquete, rubros: [...RUBRO_POR_ID.keys()] };
}
