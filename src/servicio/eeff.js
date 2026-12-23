// Estados financieros NIIF: el servicio. Guarda y consulta la ficha EEFF de cada cliente, arma el libro Excel a
// partir del paquete (todas las cifras salen de la hoja «Base maestra» por fórmula: una sola fuente) y expone lo
// que la pantalla y la API necesitan. El paquete lo arma el agente (src/agents/eeff.js) con src/lib/eeff.js.
import { crearXLSX, hojaRef, ref, col } from "../lib/xlsx.js";
import { RUBROS, RUBRO_POR_ID, fechaDDMMMMYYYY, fechaLarga, prepararPaquete, periodosDe } from "../lib/eeff.js";
import { leerCSV, leerMonto } from "../lib/diferidos.js";
import { filasDeArchivo } from "../lib/archivos.js";

const BASE = "Base maestra";
const B = hojaRef(BASE);
// columnas de la base maestra
const C = { codigo: "A", nombre: "B", tipo: "C", rubro: "D", rubroNombre: "E", seccion: "F", saldoCorte: "G", saldoComparativo: "H", saldoInicio: "I", debitosActual: "J", creditosActual: "K", debitosAnterior: "L", creditosAnterior: "M", montoActual: "N", montoAnterior: "O", montoInicio: "P", trasladoActual: "Q", trasladoAnterior: "R", origen: "S" };
const SUMIF = (rubro, columna) => `SUMIF(${B}!$${C.rubro}:$${C.rubro},"${rubro}",${B}!$${columna}:$${columna})`;
const M = { actual: C.montoActual, anterior: C.montoAnterior, inicio: C.montoInicio };

// --- Ficha EEFF por cliente (lo que no sale de Odoo) ---
const CAMPOS_FICHA = ["nombre_legal", "cedula", "actividad", "domicilio", "moneda", "capital_detalle", "contingencias", "hechos_posteriores", "fecha_autorizacion", "conciliacion_fiscal", "firma", "notas"];
export function guardarFicha({ db, companiaId, datos, quien, companias = [] }) {
  const cia = Number(companiaId);
  if (!cia) return { error: "Falta la compañía." };
  const nombre = companias.find(c => c.id === cia)?.name || datos.compania || String(cia);
  const limpio = {};
  for (const k of CAMPOS_FICHA) if (k in datos) limpio[k] = datos[k] == null || datos[k] === "" ? null : String(datos[k]).slice(0, 4000);
  if ("rubros" in datos) {
    const v = datos.rubros && typeof datos.rubros === "object" ? datos.rubros : parsearRubros(datos.rubros);
    if (v && v.error) return v;
    for (const [k, r] of Object.entries(v || {})) if (!RUBRO_POR_ID.has(r)) return { error: `rubros: «${r}» no es un rubro conocido (${k}). Rubros: ${RUBROS.map(x => x.id).join(", ")}.` };
    limpio.rubros = v && Object.keys(v).length ? v : null;
  }
  if ("vidas_utiles" in datos) limpio.vidas_utiles = datos.vidas_utiles && typeof datos.vidas_utiles === "object" ? datos.vidas_utiles : null;
  // préstamos: lista de { cuenta, acreedor, operacion, tasa, garantia, vencimiento, porcion_corriente, porcion_corriente_anterior, calendario }
  // (JSON, o CSV con encabezados). ecl_tasas: { alDia, d1a30, d31a60, d61a90, d91a180, d181a365, mas365 } en %.
  if ("prestamos" in datos) {
    let v = datos.prestamos;
    if (typeof v === "string" && v.trim()) { try { v = JSON.parse(v); } catch { v = prestamosDeCSV(v); if (v.error) return v; } }
    if (v != null && !Array.isArray(v)) return { error: "prestamos: una lista de préstamos (JSON) o CSV con encabezados cuenta;acreedor;operacion;tasa;garantia;vencimiento;porcion_corriente;porcion_corriente_anterior." };
    limpio.prestamos = v && v.length ? v.map(x => ({ cuenta: String(x.cuenta || "").trim(), acreedor: String(x.acreedor || "").trim(), operacion: String(x.operacion || "").trim(), tasa: String(x.tasa || "").trim(), garantia: String(x.garantia || "").trim(), vencimiento: String(x.vencimiento || "").trim(), porcion_corriente: x.porcion_corriente ?? null, porcion_corriente_anterior: x.porcion_corriente_anterior ?? null, calendario: String(x.calendario || "").trim() })) : null;
  }
  if ("ecl_tasas" in datos) {
    const v = datos.ecl_tasas && typeof datos.ecl_tasas === "object" ? datos.ecl_tasas : null;
    if (v) for (const [k, t] of Object.entries(v)) if (!Number.isFinite(Number(t)) || Number(t) < 0 || Number(t) > 100) return { error: `ecl_tasas: ${k} tiene que ser un porcentaje entre 0 y 100.` };
    limpio.ecl_tasas = v;
  }
  const f = db.guardarFichaEeff(cia, { compania: nombre, ...limpio }, quien);
  return { ok: true, ficha: f };
}
// «1.01.04=otrasCxc; 2.01.05*=provisiones» o una por línea
function parsearRubros(texto) {
  const out = {};
  for (const parte of String(texto || "").split(/[;\n]/)) { const [k, v] = parte.split("=").map(x => String(x || "").trim()); if (!k) continue; if (!v) return { error: `rubros: falta el rubro para «${k}» (código=rubro).` }; out[k] = v; }
  return out;
}
function prestamosDeCSV(texto) {
  const lineas = String(texto).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lineas.length < 2) return { error: "prestamos: CSV con encabezados y al menos un préstamo." };
  const sep = lineas[0].includes(";") ? ";" : lineas[0].includes("\t") ? "\t" : ",";
  const cab = lineas[0].split(sep).map(x => x.trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, "_"));
  if (!cab.includes("cuenta")) return { error: "prestamos: el CSV necesita la columna «cuenta» (código de la cuenta del préstamo en Odoo)." };
  return lineas.slice(1).map(l => { const v = l.split(sep); const o = {}; cab.forEach((k, i) => { o[k] = (v[i] || "").trim(); }); return o; });
}
export const rubrosDisponibles = () => RUBROS.map(r => ({ id: r.id, nombre: r.nombre, estado: r.estado, seccion: r.seccion }));

// --- Carril alterno: balance de comprobación en CSV para clientes que no están en Odoo (QuickBooks, Excel) ---
// Columnas: codigo; nombre; tipo (tipo de cuenta de Odoo o su alias en español); saldo_corte; saldo_comparativo;
// saldo_inicio (saldo deudor +, acreedor −, a cada corte); opcionales debitos; creditos; debitos_anterior; creditos_anterior.
// Las cuentas de resultados vienen como las da el sistema de origen: «por_periodo» (lo normal: el saldo a cada corte es
// el acumulado del año y se cierra al inicio de cada año) o «acumulados» (nunca se cierran, como Odoo).
const TIPOS_ALIAS = [
  [/^(asset_cash|efectivo|caja|bancos?|caja y bancos)$/, "asset_cash"], [/^(asset_receivable|cxc|clientes|cuentas por cobrar|por cobrar)$/, "asset_receivable"],
  [/^(asset_prepayments|anticipos?|pagados? por anticipado|prepagados?)$/, "asset_prepayments"], [/^(asset_current|activo corriente|activo circulante|inventarios?)$/, "asset_current"],
  [/^(asset_fixed|activo fijo|ppe|propiedad,? planta y equipo|depreciaci[oó]n acumulada)$/, "asset_fixed"], [/^(asset_non_current|activo no corriente|otros activos|inversiones|intangibles?)$/, "asset_non_current"],
  [/^(liability_payable|cxp|proveedores|cuentas por pagar|por pagar)$/, "liability_payable"], [/^(liability_credit_card|tarjetas? de cr[eé]dito)$/, "liability_credit_card"],
  [/^(liability_current|pasivo corriente|pasivo circulante|impuestos por pagar|pr[eé]stamos? corto plazo)$/, "liability_current"], [/^(liability_non_current|pasivo no corriente|pasivo largo plazo|largo plazo|pr[eé]stamos? largo plazo)$/, "liability_non_current"],
  [/^(equity_unaffected|resultados acumulados|utilidades acumuladas|utilidades retenidas|p[eé]rdidas acumuladas)$/, "equity_unaffected"], [/^(equity|patrimonio|capital|capital social|reservas?|super[aá]vit)$/, "equity"],
  [/^(income|ingresos?|ventas)$/, "income"], [/^(income_other|otros ingresos|ingresos financieros)$/, "income_other"],
  [/^(expense_direct_cost|costos?|costo de ventas)$/, "expense_direct_cost"], [/^(expense_depreciation|depreciaci[oó]n|depreciaciones|amortizaci[oó]n)$/, "expense_depreciation"], [/^(expense|gastos?|gastos operativos|gastos financieros)$/, "expense"]
];
export const tipoDeAlias = t => { const k = String(t || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); for (const [re, tipo] of TIPOS_ALIAS) if (re.test(k)) return tipo; return null; };

// Filas de un archivo (xlsx o csv en base64) a objetos por encabezado, como los da leerCSV.
function filasDeLibro(archivo) {
  const { filas } = filasDeArchivo(archivo);
  const limpia = v => String(v ?? "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const i0 = filas.findIndex(f => (f || []).some(c => /^(codigo|cuenta|code)$/.test(limpia(c))));
  if (i0 < 0) throw new Error("No encontré la fila de encabezados (necesita al menos «codigo» o «cuenta»).");
  const enc = filas[i0].map(limpia);
  return filas.slice(i0 + 1).map((f, i) => { const o = { _fila: i0 + i + 2 }; enc.forEach((k, j) => { if (k) o[k] = f[j] ?? ""; }); return o; }).filter(o => Object.keys(o).length > 1);
}

export function importarBalance({ db, texto, archivo = null, compania, corte, comparativo = null, resultados = "por_periodo", quien, probar = false }) {
  let filas;
  try { filas = archivo && archivo.base64 ? filasDeLibro(archivo) : leerCSV(texto); } catch (e) { return { error: e.message }; }
  if (!filas.length) return { error: "El archivo está vacío o no tiene encabezados." };
  const nombre = String(compania || "").trim();
  if (!nombre) return { error: "Falta el nombre de la compañía." };
  let periodos; try { periodos = periodosDe(corte, comparativo); } catch (e) { return { error: e.message }; }
  const errores = [], cuentas = [], saldos = { corte: new Map(), comparativo: new Map(), inicioComparativo: new Map() }, movimientos = { actual: new Map(), anterior: new Map() };
  const num = (v, def = 0) => { if (v == null || String(v).trim() === "") return def; const n = leerMonto(v); return Number.isFinite(n) ? n : NaN; };
  filas.forEach((f, i) => {
    const codigo = String(f.codigo || f.cuenta || "").trim(), nom = String(f.nombre || f.descripcion || "").trim();
    const tipo = tipoDeAlias(f.tipo || f.tipo_de_cuenta || f.account_type);
    if (!codigo && !nom) return;
    if (!tipo) { errores.push(`Fila ${f._fila}: tipo «${f.tipo || ""}» no reconocido (use el tipo de Odoo o un alias: efectivo, clientes, inventarios, activo fijo, proveedores, pasivo corriente, largo plazo, patrimonio, resultados acumulados, ingresos, costo, gasto, depreciación…).`); return; }
    const sC = num(f.saldo_corte ?? f.saldo), sB = num(f.saldo_comparativo), sI = num(f.saldo_inicio);
    if ([sC, sB, sI].some(Number.isNaN)) { errores.push(`Fila ${f._fila}: saldo no numérico.`); return; }
    const id = i + 1;
    cuentas.push({ id, codigo, nombre: nom || codigo, tipo });
    saldos.corte.set(id, sC); saldos.comparativo.set(id, sB); saldos.inicioComparativo.set(id, sI);
    const esRes = /^(income|expense)/.test(tipo);
    const mov = (deb, cred, sIni, sFin) => {
      // cierre implícito al inicio del año (cuentas de resultados «por periodo»): la cuenta vuelve a cero antes de moverse
      const cierreDeb = esRes && resultados !== "acumulados" && sIni < 0 ? -sIni : 0, cierreCred = esRes && resultados !== "acumulados" && sIni > 0 ? sIni : 0;
      let d = num(deb, NaN), c = num(cred, NaN);
      if (Number.isNaN(d) || Number.isNaN(c)) { const neto = sFin - sIni; d = Math.max(neto, 0); c = Math.max(-neto, 0); }   // la variación del saldo ya trae el cierre
      else { d += cierreDeb; c += cierreCred; }                                                                              // movimientos del periodo + el cierre
      return { debit: d, credit: c, trasladoDebit: cierreDeb, trasladoCredit: cierreCred };
    };
    movimientos.actual.set(id, mov(f.debitos, f.creditos, sB, sC));
    movimientos.anterior.set(id, mov(f.debitos_anterior, f.creditos_anterior, sI, sB));
  });
  if (!cuentas.length) return { error: "Ninguna fila válida.", errores };
  if (probar) return { ok: true, probar: true, cuentas: cuentas.length, errores, periodos, sumaCorte: Math.round(cuentas.reduce((t, c) => t + saldos.corte.get(c.id), 0)), sumaComparativo: Math.round(cuentas.reduce((t, c) => t + saldos.comparativo.get(c.id), 0)), vista: cuentas.slice(0, 50).map(c => ({ ...c, saldoCorte: saldos.corte.get(c.id), saldoComparativo: saldos.comparativo.get(c.id) })) };
  const companiaId = db.clienteExternoEeff(nombre, quien);
  const ficha = db.fichaEeff(companiaId);
  const paquete = prepararPaquete({ compania: nombre, companiaId, corte: periodos.corte, comparativo: periodos.comparativo, cuentas, saldos, movimientos, ficha: ficha ? { ...ficha.datos, compania: ficha.compania } : null });
  paquete.fuente = "balance";
  const id = db.guardarEeff({ corridaId: null, paquete, quien });
  return { ok: true, id, companiaId, cuentas: cuentas.length, errores, eeff: resumen(db.eeff(id)) };
}

// --- Resumen para la lista ---
export function resumen(p) {
  return { id: p.id, compania: p.compania, companiaId: p.compania_id, corte: p.corte, comparativo: p.comparativo, estado: p.estado, corridaId: p.corrida_id, creadoEn: p.creado_en, quien: p.quien, revisadoPor: p.revisado_por, revisadoEn: p.revisado_en, nota: p.nota,
    checklist: p.paquete?.controles?.checklist || [], definitivo: Boolean(p.paquete?.controles?.definitivo), completo: Boolean(p.paquete?.controles?.completo), pendientes: p.paquete?.controles?.pendientes || [],
    resumen: p.paquete?.resumen || null, observaciones: (p.paquete?.base?.observaciones || []).length, criticas: (p.paquete?.base?.observaciones || []).filter(o => o.nivel === "critico").length, cuentas: (p.paquete?.base?.filas || []).length };
}

// --- El libro Excel ---------------------------------------------------------------------------------------
export function armarLibro(paq) {
  const { estados, base, notas, controles, periodos, ficha } = paq;
  const { esf, eri, ecp, efe } = estados;
  const f = ficha || {};
  const entidad = f.nombre_legal || paq.compania;
  const colA = periodos.corte, colB = periodos.comparativo;
  const R = {};   // referencias con nombre: clave → 'Hoja'!$C$12
  const nombra = (hoja, clave, fila, columna) => { R[clave] = `${hojaRef(hoja)}!$${col(columna)}$${fila}`; return R[clave]; };
  const n0 = v => Math.round(Number(v) || 0);

  // Base maestra
  const filaDe = new Map();
  const baseFilas = [["Código", "Cuenta", "Tipo Odoo", "Rubro (id)", "Rubro", "Sección", `Saldo ${colA}`, `Saldo ${colB}`, `Saldo ${periodos.inicioComparativo}`, "Débitos periodo", "Créditos periodo", "Débitos periodo anterior", "Créditos periodo anterior", `Presentación ${colA}`, `Presentación ${colB}`, `Presentación ${periodos.inicioComparativo}`, "Traslado periodo", "Traslado anterior", "Clasificada por"].map(v => ({ v, estilo: "encabezado" }))];
  base.filas.forEach((x, i) => {
    filaDe.set(x.virtual ? "virtual" : x.id, i + 2);
    baseFilas.push([x.codigo, x.nombre, x.tipo, x.rubro || "", x.rubroNombre, x.seccion || "", ...["saldoCorte", "saldoComparativo", "saldoInicio", "debitosActual", "creditosActual", "debitosAnterior", "creditosAnterior", "montoActual", "montoAnterior", "montoInicio", "trasladoActual", "trasladoAnterior"].map(k => ({ v: n0(x[k]), estilo: "monto" })), x.virtual ? "derivada (NIC 1)" : x.porFicha ? "ficha" : "tipo de cuenta"]);
  });
  const ultimaBase = baseFilas.length;
  baseFilas.push([{ v: "Control: la base suma cero en cada corte →", estilo: "sub" }, "", "", "", "", "", ...["G", "H", "I"].map(c => ({ f: `SUM(${c}2:${c}${ultimaBase})`, v: 0, estilo: "montoNegrita" }))]);
  const hojaBase = { nombre: BASE, columnas: [12, 46, 18, 20, 34, 16, 15, 15, 15, 14, 14, 14, 14, 15, 15, 15, 13, 13, 16], filas: baseFilas, congelar: 2 };

  // ERI
  const eriF = [[{ v: entidad, estilo: "titulo" }], [{ v: "Estado del resultado integral", estilo: "negrita" }], [{ v: `Por los períodos: ${periodos.actual.etiqueta} y ${periodos.anterior.etiqueta} (en colones)`, estilo: "sub" }], [],
    [{ v: "", estilo: "encabezado" }, { v: "Nota", estilo: "encabezado" }, { v: periodos.actual.etiqueta, estilo: "encabezado" }, { v: periodos.anterior.etiqueta, estilo: "encabezado" }]];
  const eriCeldas = {};
  const seccionERI = (id, titulo, signoTotal = 1) => {
    const s = eri.secciones.find(x => x.id === id); eriF.push([{ v: titulo, estilo: "negrita" }]);
    const ini = eriF.length + 1;
    for (const l of s.lineas) eriF.push([l.nombre, l.nota || "", { f: SUMIF(l.rubro, M.actual), v: l.actual, estilo: "monto" }, { f: SUMIF(l.rubro, M.anterior), v: l.anterior, estilo: "monto" }]);
    const fin = eriF.length;
    eriF.push([{ v: `Total ${titulo.toLowerCase()}`, estilo: "negrita" }, "", { f: fin >= ini ? `SUM(C${ini}:C${fin})` : "0", v: s.actual, estilo: "total" }, { f: fin >= ini ? `SUM(D${ini}:D${fin})` : "0", v: s.anterior, estilo: "total" }]);
    eriCeldas[id] = eriF.length; return eriF.length;
  };
  seccionERI("ingresos", "Ingresos"); seccionERI("costos", "Costo de ventas");
  eriF.push([{ v: "Utilidad bruta", estilo: "negrita" }, "", { f: `C${eriCeldas.ingresos}-C${eriCeldas.costos}`, v: eri.actual.utilidadBruta, estilo: "montoNegrita" }, { f: `D${eriCeldas.ingresos}-D${eriCeldas.costos}`, v: eri.anterior.utilidadBruta, estilo: "montoNegrita" }]); eriCeldas.bruta = eriF.length;
  seccionERI("gastosOperativos", "Gastos operativos"); seccionERI("otrosResultados", "Otros ingresos y gastos");
  eriF.push([{ v: "Resultado operativo", estilo: "negrita" }, "", { f: `C${eriCeldas.bruta}-C${eriCeldas.gastosOperativos}+C${eriCeldas.otrosResultados}`, v: eri.actual.resultadoOperativo, estilo: "montoNegrita" }, { f: `D${eriCeldas.bruta}-D${eriCeldas.gastosOperativos}+D${eriCeldas.otrosResultados}`, v: eri.anterior.resultadoOperativo, estilo: "montoNegrita" }]); eriCeldas.operativo = eriF.length;
  seccionERI("resultadoFinanciero", "Resultado financiero");
  eriF.push([{ v: "Utilidad antes de impuesto", estilo: "negrita" }, "", { f: `C${eriCeldas.operativo}+C${eriCeldas.resultadoFinanciero}`, v: eri.actual.utilidadAntesDeImpuesto, estilo: "montoNegrita" }, { f: `D${eriCeldas.operativo}+D${eriCeldas.resultadoFinanciero}`, v: eri.anterior.utilidadAntesDeImpuesto, estilo: "montoNegrita" }]); eriCeldas.antes = eriF.length;
  seccionERI("impuesto", "Impuesto a las ganancias");
  eriF.push([{ v: "Utilidad neta del período", estilo: "negrita" }, "", { f: `C${eriCeldas.antes}-C${eriCeldas.impuesto}`, v: eri.actual.utilidadNeta, estilo: "total" }, { f: `D${eriCeldas.antes}-D${eriCeldas.impuesto}`, v: eri.anterior.utilidadNeta, estilo: "total" }]);
  nombra("ERI", "utilidadActual", eriF.length, 3); nombra("ERI", "utilidadAnterior", eriF.length, 4); const filaUtil = eriF.length;
  eriF.push([]); eriF.push([{ v: "Otro resultado integral", estilo: "negrita" }]);
  eriF.push(["Superávit por revaluación de propiedad, planta y equipo (NIC 16)", "", { f: `${SUMIF("superavit", M.actual)}-${SUMIF("superavit", M.anterior)}`, v: eri.actual.ori, estilo: "monto" }, { f: `${SUMIF("superavit", M.anterior)}-${SUMIF("superavit", M.inicio)}`, v: eri.anterior.ori, estilo: "monto" }]);
  eriF.push([{ v: "Resultado integral total del período", estilo: "negrita" }, "", { f: `C${filaUtil}+C${eriF.length}`, v: eri.actual.resultadoIntegral, estilo: "total" }, { f: `D${filaUtil}+D${eriF.length}`, v: eri.anterior.resultadoIntegral, estilo: "total" }]);
  const hojaERI = { nombre: "ERI", columnas: [52, 7, 18, 18], filas: eriF, congelar: 6 };

  // ESF
  const esfF = [[{ v: entidad, estilo: "titulo" }], [{ v: "Estado de situación financiera", estilo: "negrita" }], [{ v: `Al ${fechaDDMMMMYYYY(colA)} y al ${fechaDDMMMMYYYY(colB)} (en colones)`, estilo: "sub" }], [],
    [{ v: "", estilo: "encabezado" }, { v: "Nota", estilo: "encabezado" }, { v: fechaDDMMMMYYYY(colA), estilo: "encabezado" }, { v: fechaDDMMMMYYYY(colB), estilo: "encabezado" }]];
  const esfCeldas = {};
  const seccionESF = (id, titulo) => {
    const s = esf.secciones.find(x => x.id === id); esfF.push([{ v: titulo, estilo: "negrita" }]);
    const ini = esfF.length + 1;
    for (const l of s.lineas) {
      if (l.rubro === "resultadoDelPeriodo") esfF.push([l.nombre, l.nota || "", { f: R.utilidadActual, v: l.actual, estilo: "monto" }, { f: R.utilidadAnterior, v: l.anterior, estilo: "monto" }]);
      else esfF.push([l.nombre, l.nota || "", { f: SUMIF(l.rubro, M.actual), v: l.actual, estilo: "monto" }, { f: SUMIF(l.rubro, M.anterior), v: l.anterior, estilo: "monto" }]);
    }
    const fin = esfF.length;
    esfF.push([{ v: `Total ${titulo.toLowerCase()}`, estilo: "negrita" }, "", { f: fin >= ini ? `SUM(C${ini}:C${fin})` : "0", v: s.actual, estilo: "total" }, { f: fin >= ini ? `SUM(D${ini}:D${fin})` : "0", v: s.anterior, estilo: "total" }]);
    esfCeldas[id] = esfF.length;
  };
  esfF.push([{ v: "ACTIVOS", estilo: "negrita" }]); seccionESF("activoCorriente", "Activos corrientes"); seccionESF("activoNoCorriente", "Activos no corrientes");
  esfF.push([{ v: "TOTAL ACTIVOS", estilo: "negrita" }, "", { f: `C${esfCeldas.activoCorriente}+C${esfCeldas.activoNoCorriente}`, v: esf.actual.activo, estilo: "total" }, { f: `D${esfCeldas.activoCorriente}+D${esfCeldas.activoNoCorriente}`, v: esf.anterior.activo, estilo: "total" }]);
  nombra("ESF", "activoActual", esfF.length, 3); nombra("ESF", "activoAnterior", esfF.length, 4); esfCeldas.activo = esfF.length;
  esfF.push([]); esfF.push([{ v: "PASIVOS Y PATRIMONIO", estilo: "negrita" }]); seccionESF("pasivoCorriente", "Pasivos corrientes"); seccionESF("pasivoNoCorriente", "Pasivos no corrientes");
  esfF.push([{ v: "Total pasivos", estilo: "negrita" }, "", { f: `C${esfCeldas.pasivoCorriente}+C${esfCeldas.pasivoNoCorriente}`, v: esf.actual.pasivo, estilo: "montoNegrita" }, { f: `D${esfCeldas.pasivoCorriente}+D${esfCeldas.pasivoNoCorriente}`, v: esf.anterior.pasivo, estilo: "montoNegrita" }]); esfCeldas.pasivo = esfF.length;
  nombra("ESF", "pasivoActual", esfF.length, 3); nombra("ESF", "pasivoAnterior", esfF.length, 4);
  seccionESF("patrimonio", "Patrimonio"); nombra("ESF", "patrimonioActual", esfCeldas.patrimonio, 3); nombra("ESF", "patrimonioAnterior", esfCeldas.patrimonio, 4);
  esfF.push([{ v: "TOTAL PASIVOS Y PATRIMONIO", estilo: "negrita" }, "", { f: `C${esfCeldas.pasivo}+C${esfCeldas.patrimonio}`, v: esf.actual.pasivoYPatrimonio, estilo: "total" }, { f: `D${esfCeldas.pasivo}+D${esfCeldas.patrimonio}`, v: esf.anterior.pasivoYPatrimonio, estilo: "total" }]);
  nombra("ESF", "pypActual", esfF.length, 3); nombra("ESF", "pypAnterior", esfF.length, 4);
  esfF.push([]); esfF.push([{ v: "Control 1 — Activos − (Pasivos + Patrimonio)", estilo: "sub" }, "", { f: `C${esfCeldas.activo}-C${esfF.length}`, v: esf.actual.diferencia, estilo: "monto" }, { f: `D${esfCeldas.activo}-D${esfF.length}`, v: esf.anterior.diferencia, estilo: "monto" }]);
  nombra("ESF", "difActual", esfF.length, 3); nombra("ESF", "difAnterior", esfF.length, 4);
  // la línea de efectivo (para el control 3)
  const filaEfectivo = esfF.findIndex(r => r[0] === "Efectivo y equivalentes de efectivo") + 1;
  if (filaEfectivo > 0) { nombra("ESF", "efectivoActual", filaEfectivo, 3); nombra("ESF", "efectivoAnterior", filaEfectivo, 4); }
  const hojaESF = { nombre: "ESF", columnas: [52, 7, 18, 18], filas: esfF, congelar: 6 };

  // ECP
  const ecpF = [[{ v: entidad, estilo: "titulo" }], [{ v: "Estado de cambios en el patrimonio", estilo: "negrita" }], [{ v: `${periodos.anterior.etiqueta} y ${periodos.actual.etiqueta} (en colones)`, estilo: "sub" }]];
  const ecpCeldas = {};
  for (const p of ecp.periodos) {
    ecpF.push([]); ecpF.push([{ v: p.etiqueta, estilo: "negrita" }]);
    ecpF.push(["Componente", "Saldo inicial", "Traslado del resultado anterior", "Aportes, dividendos y otros", "Resultado del período", "Saldo final"].map(v => ({ v, estilo: "encabezado" })));
    const ini = ecpF.length + 1, cIni = p.id === "actual" ? M.anterior : M.inicio, cFin = p.id === "actual" ? M.actual : M.anterior;
    const utilPrev = p.id === "actual" ? R.utilidadAnterior : null, utilRef = p.id === "actual" ? R.utilidadActual : R.utilidadAnterior;
    for (const fl of p.filas) {
      const r = ecpF.length + 1;
      if (fl.componente === "resultadoDelPeriodo") ecpF.push([fl.nombre, { f: utilPrev || "0", v: fl.inicial, estilo: "monto" }, { f: utilPrev ? `-${utilPrev}` : "0", v: fl.traslado, estilo: "monto" }, { v: 0, estilo: "monto" }, { f: utilRef, v: fl.resultado, estilo: "monto" }, { f: `B${r}+C${r}+D${r}+E${r}`, v: fl.final, estilo: "monto" }]);
      else ecpF.push([fl.nombre, { f: SUMIF(fl.componente, cIni), v: fl.inicial, estilo: "monto" }, { f: fl.componente === "resultadosAcumulados" && utilPrev ? utilPrev : "0", v: fl.traslado, estilo: "monto" }, { f: `${SUMIF(fl.componente, cFin)}-B${r}-C${r}`, v: fl.otros, estilo: "monto" }, { v: 0, estilo: "monto" }, { f: `B${r}+C${r}+D${r}+E${r}`, v: fl.final, estilo: "monto" }]);
    }
    const fin = ecpF.length;
    ecpF.push([{ v: "Total patrimonio", estilo: "negrita" }, ...["B", "C", "D", "E", "F"].map((c, i) => ({ f: `SUM(${c}${ini}:${c}${fin})`, v: [p.total.inicial, p.total.traslado, p.total.otros, p.total.resultado, p.total.final][i], estilo: "total" }))]);
    ecpCeldas[p.id] = ecpF.length;
    nombra("ECP", `ecpInicial_${p.id}`, ecpF.length, 2); nombra("ECP", `ecpTraslado_${p.id}`, ecpF.length, 3); nombra("ECP", `ecpResultado_${p.id}`, ecpF.length, 5); nombra("ECP", `ecpFinal_${p.id}`, ecpF.length, 6);
  }
  const hojaECP = { nombre: "ECP", columnas: [44, 16, 18, 18, 16, 16], filas: ecpF };

  // EFE
  const efeF = [[{ v: entidad, estilo: "titulo" }], [{ v: "Estado de flujos de efectivo (método indirecto, NIC 7)", estilo: "negrita" }], [{ v: `${periodos.actual.etiqueta} y ${periodos.anterior.etiqueta} (en colones)`, estilo: "sub" }], [],
    [{ v: "", estilo: "encabezado" }, { v: periodos.actual.etiqueta, estilo: "encabezado" }, { v: periodos.anterior.etiqueta, estilo: "encabezado" }]];
  const pA = efe.periodos[1], pB = efe.periodos[0];
  const delta = (rubro, k) => k === "actual" ? `(${SUMIF(rubro, M.actual)}-${SUMIF(rubro, M.anterior)})` : `(${SUMIF(rubro, M.anterior)}-${SUMIF(rubro, M.inicio)})`;
  const dosCol = (nombre, fA, vA, fB, vB, estilo = "monto") => { efeF.push([nombre, { f: fA, v: vA, estilo }, { f: fB, v: vB, estilo }]); return efeF.length; };
  efeF.push([{ v: "Actividades de operación", estilo: "negrita" }]);
  const fUtil = dosCol("Utilidad neta del período", R.utilidadActual, pA.utilidadNeta, R.utilidadAnterior, pB.utilidadNeta);
  dosCol("Más: gasto por impuesto a las ganancias", SUMIF("impuestoRenta", M.actual), pA.impuestoGasto, SUMIF("impuestoRenta", M.anterior), pB.impuestoGasto);
  dosCol("Más: gastos por intereses", `-${SUMIF("intereses", M.actual)}`, pA.interesesGasto, `-${SUMIF("intereses", M.anterior)}`, pB.interesesGasto);
  dosCol("Más: depreciación y amortización", SUMIF("depreciacion", M.actual), pA.depreciacion, SUMIF("depreciacion", M.anterior), pB.depreciacion);
  const ctRubros = RUBROS.filter(r => r.estado === "esf" && r.efe === "ct");
  for (const r of ctRubros) { const lA = pA.capitalTrabajo.find(l => l.rubro === r.id), lB = pB.capitalTrabajo.find(l => l.rubro === r.id); if (!lA && !lB) continue; const sg = r.seccion.startsWith("activo") ? "-" : ""; dosCol(`${r.seccion.startsWith("activo") ? "(Aumento) disminución" : "Aumento (disminución)"} en ${r.nombre.toLowerCase()}`, `${sg}${delta(r.id, "actual")}`, lA?.monto || 0, `${sg}${delta(r.id, "anterior")}`, lB?.monto || 0); }
  const fOpFin = efeF.length;
  const fGen = dosCol("Efectivo generado por las operaciones", `SUM(B${fUtil}:B${fOpFin})`, pA.generadoPorOperaciones, `SUM(C${fUtil}:C${fOpFin})`, pB.generadoPorOperaciones, "montoNegrita");
  dosCol("Intereses pagados (NIC 7 §31–33)", `-(-${SUMIF("intereses", M.actual)}-${delta("interesesPorPagar", "actual")})`, -pA.interesesPagados, `-(-${SUMIF("intereses", M.anterior)}-${delta("interesesPorPagar", "anterior")})`, -pB.interesesPagados);
  dosCol("Impuesto a las ganancias pagado (NIC 7 §35)", `-(${SUMIF("impuestoRenta", M.actual)}-${delta("impuestoRentaPorPagar", "actual")})`, -pA.impuestoPagado, `-(${SUMIF("impuestoRenta", M.anterior)}-${delta("impuestoRentaPorPagar", "anterior")})`, -pB.impuestoPagado);
  const fOp = dosCol("Efectivo neto de actividades de operación", `SUM(B${fGen}:B${efeF.length})`, pA.operacion, `SUM(C${fGen}:C${efeF.length})`, pB.operacion, "total");
  efeF.push([{ v: "Actividades de inversión", estilo: "negrita" }]);
  const fInvIni = efeF.length + 1;
  for (const r of RUBROS.filter(x => x.estado === "esf" && x.efe === "inv")) { const lA = pA.inversion.find(l => l.rubro === r.id), lB = pB.inversion.find(l => l.rubro === r.id); if (!lA && !lB) continue; dosCol(`Variación en ${r.nombre.toLowerCase()}`, `-${delta(r.id, "actual")}`, lA?.monto || 0, `-${delta(r.id, "anterior")}`, lB?.monto || 0); }
  if (pA.inversion.some(l => l.rubro === "depreciacionAcumulada") || pB.inversion.some(l => l.rubro === "depreciacionAcumulada")) dosCol("Depreciación acumulada dada de baja (neta)", `${delta("depreciacionAcumulada", "actual")}+${SUMIF("depreciacion", M.actual)}`, pA.inversion.find(l => l.rubro === "depreciacionAcumulada")?.monto || 0, `${delta("depreciacionAcumulada", "anterior")}+${SUMIF("depreciacion", M.anterior)}`, pB.inversion.find(l => l.rubro === "depreciacionAcumulada")?.monto || 0);
  if (pA.inversion.some(l => l.rubro === "superavit") || pB.inversion.some(l => l.rubro === "superavit")) dosCol("Revaluación reconocida en ORI (no monetaria)", delta("superavit", "actual"), pA.inversion.find(l => l.rubro === "superavit")?.monto || 0, delta("superavit", "anterior"), pB.inversion.find(l => l.rubro === "superavit")?.monto || 0);
  const fInvFin = efeF.length;
  const fInv = dosCol("Efectivo neto de actividades de inversión", fInvFin >= fInvIni ? `SUM(B${fInvIni}:B${fInvFin})` : "0", pA.totalInversion, fInvFin >= fInvIni ? `SUM(C${fInvIni}:C${fInvFin})` : "0", pB.totalInversion, "total");
  efeF.push([{ v: "Actividades de financiamiento", estilo: "negrita" }]);
  const fFinIni = efeF.length + 1;
  for (const r of RUBROS.filter(x => x.estado === "esf" && x.efe === "fin")) { const lA = pA.financiamiento.find(l => l.rubro === r.id), lB = pB.financiamiento.find(l => l.rubro === r.id); if (!lA && !lB) continue; const sg = r.seccion.startsWith("activo") ? "-" : ""; dosCol(`Variación en ${r.nombre.toLowerCase()}`, `${sg}${delta(r.id, "actual")}`, lA?.monto || 0, `${sg}${delta(r.id, "anterior")}`, lB?.monto || 0); }
  if (pA.financiamiento.some(l => l.rubro === "resultadosAcumulados") || pB.financiamiento.some(l => l.rubro === "resultadosAcumulados")) dosCol("Dividendos, retiros y otros movimientos de resultados acumulados", `${delta("resultadosAcumulados", "actual")}-${R.utilidadAnterior}`, pA.financiamiento.find(l => l.rubro === "resultadosAcumulados")?.monto || 0, delta("resultadosAcumulados", "anterior"), pB.financiamiento.find(l => l.rubro === "resultadosAcumulados")?.monto || 0);
  if (pA.financiamiento.some(l => l.rubro === "reservas") || pB.financiamiento.some(l => l.rubro === "reservas")) dosCol("Variación en reservas", delta("reservas", "actual"), pA.financiamiento.find(l => l.rubro === "reservas")?.monto || 0, delta("reservas", "anterior"), pB.financiamiento.find(l => l.rubro === "reservas")?.monto || 0);
  const fFinFin = efeF.length;
  const fFin = dosCol("Efectivo neto de actividades de financiamiento", fFinFin >= fFinIni ? `SUM(B${fFinIni}:B${fFinFin})` : "0", pA.totalFinanciamiento, fFinFin >= fFinIni ? `SUM(C${fFinIni}:C${fFinFin})` : "0", pB.totalFinanciamiento, "total");
  efeF.push([]);
  const fVar = dosCol("Variación neta del efectivo", `B${fOp}+B${fInv}+B${fFin}`, pA.variacionNeta - pA.otrasPartidas, `C${fOp}+C${fInv}+C${fFin}`, pB.variacionNeta - pB.otrasPartidas, "montoNegrita");
  const fIni = dosCol("Efectivo y equivalentes al inicio del período", SUMIF("efectivo", M.anterior), pA.efectivoInicial, SUMIF("efectivo", M.inicio), pB.efectivoInicial);
  const fFinal = dosCol("Efectivo y equivalentes al final del período", `B${fVar}+B${fIni}`, pA.efectivoFinal, `C${fVar}+C${fIni}`, pB.efectivoFinal, "total");
  nombra("EFE", "efeFinalActual", fFinal, 2); nombra("EFE", "efeFinalAnterior", fFinal, 3);
  efeF.push([]);
  dosCol("Control 3 — efectivo final del flujo − efectivo del ESF", `B${fFinal}-${SUMIF("efectivo", M.actual)}`, 0, `C${fFinal}-${SUMIF("efectivo", M.anterior)}`, 0);
  nombra("EFE", "efeDifActual", efeF.length, 2); nombra("EFE", "efeDifAnterior", efeF.length, 3);
  const hojaEFE = { nombre: "EFE", columnas: [60, 18, 18], filas: efeF, congelar: 6 };

  // Notas (una sola hoja)
  const notF = [[{ v: entidad, estilo: "titulo" }], [{ v: "Notas a los estados financieros", estilo: "negrita" }], [{ v: `Al ${fechaDDMMMMYYYY(colA)} (comparativo al ${fechaDDMMMMYYYY(colB)}; cifras en colones)`, estilo: "sub" }]];
  const notaTotal = {};
  for (const nt of notas.notas) {
    notF.push([]); notF.push([{ v: `Nota ${nt.numero} — ${nt.titulo}`, estilo: "negrita" }]);
    for (const t of nt.texto) notF.push([{ v: t, estilo: "texto" }]);
    if (nt.tabla) {
      notF.push(["Código", "Cuenta", nt.columnas?.[0] || colA, nt.columnas?.[1] || colB].map(v => ({ v, estilo: "encabezado" })));
      const ini = notF.length + 1;
      for (const x of nt.tabla) { const fr = filaDe.get(x.codigo === "—" ? "virtual" : base.filas.find(b => b.codigo === x.codigo && b.nombre === x.nombre)?.id); notF.push([x.codigo, x.nombre, { f: fr ? `${B}!${C.montoActual}${fr}` : "0", v: x.actual, estilo: "monto" }, { f: fr ? `${B}!${C.montoAnterior}${fr}` : "0", v: x.anterior, estilo: "monto" }]); }
      const fin = notF.length;
      notF.push(["", { v: "Total", estilo: "negrita" }, { f: fin >= ini ? `SUM(C${ini}:C${fin})` : "0", v: nt.tabla.reduce((t, x) => t + x.actual, 0), estilo: "total" }, { f: fin >= ini ? `SUM(D${ini}:D${fin})` : "0", v: nt.tabla.reduce((t, x) => t + x.anterior, 0), estilo: "total" }]);
      notaTotal[nt.numero] = { actual: `Notas!$C$${notF.length}`, anterior: `Notas!$D$${notF.length}` };
    }
    if (nt.tablaExtra) {
      notF.push([{ v: nt.tablaExtra.titulo, estilo: "sub" }]);
      for (const x of nt.tablaExtra.filas) { const fr = filaDe.get(base.filas.find(b => b.codigo === x.codigo && b.nombre === x.nombre)?.id); notF.push([x.codigo, x.nombre, { f: fr ? `${B}!${C.montoActual}${fr}` : "0", v: x.actual, estilo: "monto" }, { f: fr ? `${B}!${C.montoAnterior}${fr}` : "0", v: x.anterior, estilo: "monto" }]); }
    }
    if (nt.movimientos && nt.movimientos.periodos && nt.titulo.startsWith("Propiedad")) {
      notF.push([{ v: "Movimiento del período (al costo, neto de depreciación)", estilo: "sub" }]);
      notF.push(["", "Concepto", periodos.actual.etiqueta, periodos.anterior.etiqueta].map(v => ({ v, estilo: "encabezado" })));
      const [pb, pa] = nt.movimientos.periodos;
      for (const [k, nombre] of [["inicial", "Saldo inicial"], ["adiciones", "Adiciones"], ["revaluaciones", "Revaluaciones"], ["bajas", "Bajas"], ["depreciacion", "Depreciación del período"], ["final", "Saldo final"]]) notF.push(["", nombre, { v: pa[k], estilo: k === "final" ? "total" : "monto" }, { v: pb[k], estilo: k === "final" ? "total" : "monto" }]);
    }
    if (nt.antiguedad) {
      notF.push([{ v: "Antigüedad de saldos y pérdida crediticia esperada (matriz de provisión)", estilo: "sub" }]);
      notF.push(["", "Tramo", "Saldo", "Documentos", "Tasa de pérdida", "Pérdida esperada"].map(v => ({ v, estilo: "encabezado" })));
      const ini = notF.length + 1;
      for (const t of nt.antiguedad.tramos) { const r = notF.length + 1; notF.push(["", t.tramo, { v: t.monto, estilo: "monto" }, { v: t.documentos, estilo: "monto" }, { v: t.tasa / 100, estilo: "pct" }, { f: `ROUND(C${r}*E${r},0)`, v: t.perdida, estilo: "monto" }]); }
      const fin = notF.length;
      notF.push(["", { v: "Total", estilo: "negrita" }, { f: `SUM(C${ini}:C${fin})`, v: nt.antiguedad.total, estilo: "total" }, { f: `SUM(D${ini}:D${fin})`, v: nt.antiguedad.tramos.reduce((s, t) => s + t.documentos, 0), estilo: "total" }, "", { f: `SUM(F${ini}:F${fin})`, v: nt.antiguedad.ecl.total, estilo: "total" }]);
      notF.push([{ v: nt.antiguedad.nota, estilo: "texto" }]);
    }
    if (nt.prestamos) {
      notF.push([{ v: "Detalle de las obligaciones (ficha del cliente)", estilo: "sub" }]);
      notF.push(["Cuenta", "Acreedor / operación", "Tasa", "Garantía", "Vencimiento", "Porción corriente", "Calendario de pagos"].map(v => ({ v, estilo: "encabezado" })));
      for (const pr of nt.prestamos) notF.push([pr.cuenta, `${pr.acreedor}${pr.operacion ? " · " + pr.operacion : ""}`, pr.tasa, pr.garantia, pr.vencimiento, { v: pr.porcionCorriente, estilo: "monto" }, pr.calendario]);
    }
  }
  const hojaNotas = { nombre: "Notas", columnas: [12, 70, 18, 18, 16, 18, 30], filas: notF };

  // Conciliaciones (PPE, préstamos, patrimonio, efectivo), con fórmulas donde la base lo permite
  const conF = [[{ v: entidad, estilo: "titulo" }], [{ v: "Conciliaciones", estilo: "negrita" }], []];
  const rangoB = (c) => `${B}!$${c}$2:$${c}$${ultimaBase}`;
  const sumRubroCond = (rubro, colVal, extra = "") => `SUMPRODUCT((${rangoB(C.rubro)}="${rubro}")${extra}*${rangoB(colVal)})`;
  if (paq.ppe) {
    conF.push([{ v: "Propiedad, planta y equipo (Control 7)", estilo: "negrita" }]);
    conF.push(["Concepto", periodos.actual.etiqueta, periodos.anterior.etiqueta].map(v => ({ v, estilo: "encabezado" })));
    const [pb, pa] = paq.ppe.periodos; const r0 = conF.length + 1;
    const noRev = `*(ISNUMBER(SEARCH("revalu",${rangoB(C.nombre)}))=FALSE)`, siRev = `*ISNUMBER(SEARCH("revalu",${rangoB(C.nombre)}))`;
    conF.push(["Saldo inicial (neto)", { f: `${SUMIF("ppe", M.anterior)}+${SUMIF("depreciacionAcumulada", M.anterior)}`, v: pa.inicial, estilo: "monto" }, { f: `${SUMIF("ppe", M.inicio)}+${SUMIF("depreciacionAcumulada", M.inicio)}`, v: pb.inicial, estilo: "monto" }]);
    conF.push(["Adiciones", { f: sumRubroCond("ppe", C.debitosActual, noRev), v: pa.adiciones, estilo: "monto" }, { f: sumRubroCond("ppe", C.debitosAnterior, noRev), v: pb.adiciones, estilo: "monto" }]);
    conF.push(["Revaluaciones", { f: sumRubroCond("ppe", C.debitosActual, siRev), v: pa.revaluaciones, estilo: "monto" }, { f: sumRubroCond("ppe", C.debitosAnterior, siRev), v: pb.revaluaciones, estilo: "monto" }]);
    conF.push(["Bajas (neto de depreciación dada de baja)", { f: `${SUMIF("ppe", C.creditosActual)}-${SUMIF("depreciacionAcumulada", C.debitosActual)}`, v: pa.bajas, estilo: "monto" }, { f: `${SUMIF("ppe", C.creditosAnterior)}-${SUMIF("depreciacionAcumulada", C.debitosAnterior)}`, v: pb.bajas, estilo: "monto" }]);
    conF.push(["Depreciación del período", { f: SUMIF("depreciacionAcumulada", C.creditosActual), v: pa.depreciacion, estilo: "monto" }, { f: SUMIF("depreciacionAcumulada", C.creditosAnterior), v: pb.depreciacion, estilo: "monto" }]);
    conF.push([{ v: "Saldo final calculado", estilo: "negrita" }, { f: `B${r0}+B${r0 + 1}+B${r0 + 2}-B${r0 + 3}-B${r0 + 4}`, v: pa.final, estilo: "montoNegrita" }, { f: `C${r0}+C${r0 + 1}+C${r0 + 2}-C${r0 + 3}-C${r0 + 4}`, v: pb.final, estilo: "montoNegrita" }]);
    conF.push([{ v: "Saldo final según ESF (PPE + depreciación acumulada)", estilo: "negrita" }, { f: `${SUMIF("ppe", M.actual)}+${SUMIF("depreciacionAcumulada", M.actual)}`, v: pa.final, estilo: "montoNegrita" }, { f: `${SUMIF("ppe", M.anterior)}+${SUMIF("depreciacionAcumulada", M.anterior)}`, v: pb.final, estilo: "montoNegrita" }]);
    conF.push([{ v: "Diferencia", estilo: "sub" }, { f: `B${conF.length - 1}-B${conF.length}`, v: 0, estilo: "monto" }, { f: `C${conF.length - 1}-C${conF.length}`, v: 0, estilo: "monto" }]);
    nombra("Conciliaciones", "ppeDifActual", conF.length, 2); nombra("Conciliaciones", "ppeDifAnterior", conF.length, 3); conF.push([]);
  }
  if (paq.prestamos) {
    conF.push([{ v: "Obligaciones financieras y arrendamientos (Control 8)", estilo: "negrita" }]);
    conF.push(["Concepto", periodos.actual.etiqueta, periodos.anterior.etiqueta].map(v => ({ v, estilo: "encabezado" })));
    const [pb, pa] = paq.prestamos.periodos; const r0 = conF.length + 1;
    const rub = ["obligacionesCorrientes", "obligacionesNoCorrientes", "arrendamientosCorrientes", "arrendamientosNoCorrientes"];
    const suma = colV => rub.map(r => SUMIF(r, colV)).join("+");
    conF.push(["Saldo inicial", { f: suma(M.anterior), v: pa.inicial, estilo: "monto" }, { f: suma(M.inicio), v: pb.inicial, estilo: "monto" }]);
    conF.push(["Nuevos préstamos y desembolsos (créditos)", { f: suma(C.creditosActual), v: pa.nuevos, estilo: "monto" }, { f: suma(C.creditosAnterior), v: pb.nuevos, estilo: "monto" }]);
    conF.push(["Pagos de principal (débitos)", { f: suma(C.debitosActual), v: pa.pagos, estilo: "monto" }, { f: suma(C.debitosAnterior), v: pb.pagos, estilo: "monto" }]);
    conF.push([{ v: "Saldo final calculado", estilo: "negrita" }, { f: `B${r0}+B${r0 + 1}-B${r0 + 2}`, v: pa.final, estilo: "montoNegrita" }, { f: `C${r0}+C${r0 + 1}-C${r0 + 2}`, v: pb.final, estilo: "montoNegrita" }]);
    conF.push([{ v: "Saldo final según ESF", estilo: "negrita" }, { f: suma(M.actual), v: pa.final, estilo: "montoNegrita" }, { f: suma(M.anterior), v: pb.final, estilo: "montoNegrita" }]);
    conF.push([{ v: "Diferencia", estilo: "sub" }, { f: `B${conF.length - 1}-B${conF.length}`, v: 0, estilo: "monto" }, { f: `C${conF.length - 1}-C${conF.length}`, v: 0, estilo: "monto" }]);
    nombra("Conciliaciones", "prDifActual", conF.length, 2); nombra("Conciliaciones", "prDifAnterior", conF.length, 3); conF.push([]);
    conF.push([{ v: "Detalle por cuenta (período actual)", estilo: "sub" }]); conF.push(["Cuenta", "Saldo inicial", "Nuevos", "Pagos", "Saldo final"].map(v => ({ v, estilo: "encabezado" })));
    for (const d of pa.detalle) conF.push([`${d.codigo} ${d.nombre}`, { v: d.inicial, estilo: "monto" }, { v: d.nuevos, estilo: "monto" }, { v: d.pagos, estilo: "monto" }, { v: d.final, estilo: "monto" }]);
    conF.push([]);
  }
  conF.push([{ v: "Patrimonio (Control 6)", estilo: "negrita" }]);
  for (const p of ecp.periodos) conF.push([`Inicial + traslado + otros + resultado − final (${p.etiqueta})`, { f: `${R[`ecpInicial_${p.id}`]}+${R[`ecpTraslado_${p.id}`]}+${hojaRef("ECP")}!$D$${ecpCeldas[p.id]}+${R[`ecpResultado_${p.id}`]}-${R[`ecpFinal_${p.id}`]}`, v: 0, estilo: "monto" }]);
  conF.push([`Patrimonio final del ECP − patrimonio del ESF (${colA})`, { f: `${R.ecpFinal_actual}-${R.patrimonioActual}`, v: 0, estilo: "monto" }]); nombra("Conciliaciones", "patDifActual", conF.length, 2);
  conF.push([`Patrimonio final del ECP − patrimonio del ESF (${colB})`, { f: `${R.ecpFinal_anterior}-${R.patrimonioAnterior}`, v: 0, estilo: "monto" }]); nombra("Conciliaciones", "patDifAnterior", conF.length, 2);
  const hojaCon = { nombre: "Conciliaciones", columnas: [62, 18, 18, 16, 16], filas: conF };

  // Validaciones: los diez controles, prueba por prueba (fórmula cuando la cifra vive en el libro; si no, el valor calculado)
  const valF = [[{ v: entidad, estilo: "titulo" }], [{ v: "Validaciones de integridad financiera", estilo: "negrita" }], [{ v: "Diferencia permitida: ₡0 en todos los controles. OK = diferencia cero.", estilo: "sub" }], []];
  const formulaDe = (numero, prueba) => {
    const k = /\(actual\)/.test(prueba) ? "Actual" : /\(anterior\)/.test(prueba) ? "Anterior" : null;
    if (numero === 1 && /Activo = pasivo/.test(prueba)) return R[`dif${k}`];
    if (numero === 1 && /suma cero al corte/.test(prueba)) return `SUM(${rangoB(C.saldoCorte)})`;
    if (numero === 1 && /suma cero al comparativo/.test(prueba)) return `SUM(${rangoB(C.saldoComparativo)})`;
    if (numero === 2 && /ERI vs ESF/.test(prueba)) return `${R[`utilidad${k}`]}-${hojaRef("ESF")}!$${k === "Actual" ? "C" : "D"}$${esfF.findIndex(r => r[0] === "Resultado del período") + 1}`;
    if (numero === 2 && /ERI vs ECP/.test(prueba)) return `${R[`utilidad${k}`]}-${R[`ecpResultado_${k.toLowerCase()}`]}`;
    if (numero === 3 && /Efectivo final del flujo = ESF/.test(prueba)) return R[`efeDif${k}`];
    if (numero === 6 && /Final del ECP = patrimonio/.test(prueba)) return R[`patDif${k}`];
    if (numero === 7 && R.ppeDifActual) return R[`ppeDif${k}`];
    if (numero === 8 && R.prDifActual) return R[`prDif${k}`];
    return null;
  };
  const filaControl = {};
  for (const c of controles.controles) {
    valF.push([{ v: `Control ${c.numero} — ${c.nombre}`, estilo: "negrita" }, "", { v: c.estado, estilo: "negrita" }]);
    const ini = valF.length + 1;
    for (const p of c.pruebas) {
      const fx = formulaDe(c.numero, p.prueba);
      // notas vs estados: la fórmula compara la línea del estado con el total de la nota
      let f2 = fx;
      if (!f2 && (c.numero === 4 || c.numero === 5)) { const m = p.prueba.match(/^(.*) \((actual|anterior)\) vs nota (\d+)$/); if (m && notaTotal[m[3]]) { const hoja = c.numero === 4 ? "ESF" : "ERI", filas = c.numero === 4 ? esfF : eriF, fr = filas.findIndex(r => r[0] === m[1]) + 1; if (fr > 0) f2 = `${hojaRef(hoja)}!$${m[2] === "actual" ? "C" : "D"}$${fr}-${notaTotal[m[3]][m[2]]}`; } }
      const r = valF.length + 1;
      valF.push([p.prueba, f2 ? { f: f2, v: p.diferencia, estilo: "monto" } : { v: p.diferencia, estilo: "monto" }, { f: `IF(ROUND(B${r},0)=0,"OK","ERROR")`, v: p.diferencia === 0 ? "OK" : "ERROR" }, p.nota || ""]);
    }
    filaControl[c.numero] = [ini, valF.length];
    valF.push([]);
  }
  valF.push([{ v: "Control de redondeo", estilo: "negrita" }, "", { v: controles.redondeo.estado, estilo: "negrita" }]);
  if (!controles.redondeo.ajustes.length) valF.push(["Sin residuos de redondeo: todas las cifras fuente eran enteras.", "", ""]);
  for (const a of controles.redondeo.ajustes) valF.push([`Residuo de ₡${a.residuo} al ${a.corte} llevado a la cuenta de menor materialidad ${a.cuenta}`, { v: a.residuo, estilo: "monto" }, "OK"]);
  valF.push([]); valF.push([{ v: "Fase 2 — Validación de los datos fuente (observaciones antes de preparar)", estilo: "negrita" }]);
  if (!base.observaciones.length) valF.push(["Sin observaciones."]);
  for (const o of base.observaciones) valF.push([{ v: o.texto, estilo: "texto" }, "", o.nivel === "critico" ? "ERROR" : o.nivel === "alto" ? "REVISAR" : "INFO"]);
  valF.push([]); valF.push([{ v: "Revelaciones por completar por la administración", estilo: "negrita" }]);
  if (!controles.pendientes.length) valF.push(["Ninguna: todas las revelaciones tienen texto."]);
  for (const p of controles.pendientes) valF.push([p, "", "PENDIENTE"]);
  const hojaVal = { nombre: "Validaciones", columnas: [78, 16, 10, 30], filas: valF, congelar: 5 };

  // Checklist (fórmulas sobre Validaciones)
  const chkF = [[{ v: entidad, estilo: "titulo" }], [{ v: "Lista de verificación de control", estilo: "negrita" }], [{ v: "Si existe cualquier ERROR no se emite versión definitiva: identificar la causa, corregir y volver a correr todos los controles.", estilo: "sub" }], [], ["Control", "Estado"].map(v => ({ v, estilo: "encabezado" }))];
  const estadoCtl = nums => `IF(${nums.map(n => `COUNTIF(Validaciones!$C$${filaControl[n][0]}:$C$${filaControl[n][1]},"ERROR")`).join("+")}=0,"OK","ERROR")`;
  const mapa = { "Ecuación contable": [1], "Estado de Resultados vs Patrimonio": [2], "Flujo de efectivo": [3], "Notas vs Estados": [4, 5], "Referencias cruzadas": [9], "PPE": [7], "Préstamos": [8] };
  for (const c of controles.checklist) chkF.push([c.control, mapa[c.control] ? { f: estadoCtl(mapa[c.control]), v: c.estado, estilo: "negrita" } : { v: c.estado, estilo: "negrita" }]);
  chkF.push([]); chkF.push([{ v: "Resultado", estilo: "negrita" }, { f: `IF(COUNTIF(B6:B${5 + controles.checklist.length},"ERROR")=0,IF(COUNTIF(B6:B${5 + controles.checklist.length},"PENDIENTE")=0,"DEFINITIVO","BORRADOR: faltan revelaciones de la administración"),"NO EMITIR: hay controles en ERROR")`, v: controles.completo ? "DEFINITIVO" : controles.definitivo ? "BORRADOR: faltan revelaciones de la administración" : "NO EMITIR: hay controles en ERROR", estilo: "negrita" }]);
  nombra("Checklist", "resultado", chkF.length, 2);
  const hojaChk = { nombre: "Checklist", columnas: [40, 46], filas: chkF };

  // Resumen ejecutivo
  const rs = paq.resumen;
  const resF = [[{ v: entidad, estilo: "titulo" }], [{ v: `Cédula jurídica ${f.cedula || "[por completar]"} · ${f.actividad || "[actividad por completar]"}`, estilo: "sub" }], [{ v: `Estados financieros NIIF al ${fechaLarga(colA)}, comparativos al ${fechaLarga(colB)} · cifras en colones`, estilo: "sub" }],
    [{ v: "Estado de la emisión", estilo: "negrita" }, { f: R.resultado, v: controles.completo ? "DEFINITIVO" : controles.definitivo ? "BORRADOR: faltan revelaciones de la administración" : "NO EMITIR: hay controles en ERROR", estilo: "negrita" }], [],
    ["Cifras clave", fechaDDMMMMYYYY(colA), fechaDDMMMMYYYY(colB)].map(v => ({ v, estilo: "encabezado" })),
    ["Total activos", { f: R.activoActual, v: esf.actual.activo, estilo: "monto" }, { f: R.activoAnterior, v: esf.anterior.activo, estilo: "monto" }],
    ["Total pasivos", { f: R.pasivoActual, v: esf.actual.pasivo, estilo: "monto" }, { f: R.pasivoAnterior, v: esf.anterior.pasivo, estilo: "monto" }],
    ["Patrimonio", { f: R.patrimonioActual, v: esf.actual.patrimonio, estilo: "monto" }, { f: R.patrimonioAnterior, v: esf.anterior.patrimonio, estilo: "monto" }],
    [`Ingresos (${periodos.actual.etiqueta} / ${periodos.anterior.etiqueta})`, { f: `${hojaRef("ERI")}!$C$${eriCeldas.ingresos}`, v: eri.actual.ingresos, estilo: "monto" }, { f: `${hojaRef("ERI")}!$D$${eriCeldas.ingresos}`, v: eri.anterior.ingresos, estilo: "monto" }],
    ["Utilidad neta", { f: R.utilidadActual, v: eri.actual.utilidadNeta, estilo: "monto" }, { f: R.utilidadAnterior, v: eri.anterior.utilidadNeta, estilo: "monto" }],
    ["Efectivo al cierre", { f: R.efeFinalActual, v: pA.efectivoFinal, estilo: "monto" }, { f: R.efeFinalAnterior, v: pB.efectivoFinal, estilo: "monto" }],
    ["Flujo de operación", { f: `${hojaRef("EFE")}!$B$${fOp}`, v: pA.operacion, estilo: "monto" }, { f: `${hojaRef("EFE")}!$C$${fOp}`, v: pB.operacion, estilo: "monto" }],
    ["Razón corriente", { f: `IFERROR(${hojaRef("ESF")}!$C$${esfCeldas.activoCorriente}/${hojaRef("ESF")}!$C$${esfCeldas.pasivoCorriente},0)`, v: rs.razonCorriente || 0 }, { f: `IFERROR(${hojaRef("ESF")}!$D$${esfCeldas.activoCorriente}/${hojaRef("ESF")}!$D$${esfCeldas.pasivoCorriente},0)`, v: 0 }],
    ["Pasivo / patrimonio", { f: `IFERROR(${R.pasivoActual}/${R.patrimonioActual},0)`, v: rs.endeudamiento || 0 }, { f: `IFERROR(${R.pasivoAnterior}/${R.patrimonioAnterior},0)`, v: 0 }],
    ["Margen neto", { f: `IFERROR(${R.utilidadActual}/${hojaRef("ERI")}!$C$${eriCeldas.ingresos},0)`, v: (rs.margenNeto || 0) / 100, estilo: "pct" }, { f: `IFERROR(${R.utilidadAnterior}/${hojaRef("ERI")}!$D$${eriCeldas.ingresos},0)`, v: 0, estilo: "pct" }],
    [], [{ v: "Lista de verificación", estilo: "encabezado" }, { v: "Estado", estilo: "encabezado" }],
    ...controles.checklist.map((c, i) => [c.control, { f: `Checklist!$B$${6 + i}`, v: c.estado }]),
    [], [{ v: "Metodología", estilo: "negrita" }], [{ v: "Base maestra única (hoja «Base maestra», saldos y movimientos por cuenta desde la contabilidad en Odoo); estados y notas alimentados solo por fórmula desde esa hoja; controles 1–10 con diferencia permitida ₡0; redondeo a colones enteros con el residuo en la cuenta de menor materialidad. Preparado por la Oficina (TheOffice).", estilo: "texto" }]];
  const hojaRes = { nombre: "Resumen Ejecutivo", columnas: [48, 24, 24], filas: resF };

  // Portada (regla de la firma desde el 26/10/2026: Grupo SIMA). Sin imagen por ahora: el escritor no incrusta logos.
  const portada = { nombre: "Portada", sinCuadricula: true, columnas: [6, 70], filas: [[], [], [], ["", { v: entidad, estilo: "titulo" }], ["", { v: f.cedula ? `Cédula jurídica ${f.cedula}` : "", estilo: "sub" }], [],
    ["", { v: "Estados financieros bajo Normas Internacionales de Información Financiera", estilo: "negrita" }], ["", `Al ${fechaLarga(colA)}`], ["", `(con cifras comparativas al ${fechaLarga(colB)})`], ["", "Expresados en colones costarricenses"], [], [], [],
    ["", { v: f.firma || "Grupo SIMA", estilo: "negrita" }], ["", "Tel. 4001-8640 · info@sima.uno · www.sima.uno"], ["", { v: `Preparado con la Oficina (TheOffice) el ${fechaLarga(new Date().toISOString().slice(0, 7))}`, estilo: "sub" }]] };
  return crearXLSX([portada, hojaRes, hojaESF, hojaERI, hojaECP, hojaEFE, hojaNotas, hojaCon, hojaChk, hojaVal, hojaBase], { titulo: `Estados financieros NIIF ${entidad} ${colA}` });
}
export const nombreArchivo = p => `EEFF_NIIF_${String(p.compania || "").replace(/[^\p{L}\p{N}]+/gu, "_").slice(0, 40)}_${p.corte}.xlsx`;
