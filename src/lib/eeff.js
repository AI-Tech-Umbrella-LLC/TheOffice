// Estados financieros NIIF con control de integridad (metodología de la firma, dic-2026): lógica pura y
// determinista. Nada aquí lee Odoo ni escribe archivos: recibe saldos y movimientos por cuenta y devuelve
// el paquete completo (base maestra, los cuatro estados, las notas, los diez controles y el checklist).
//
//   Fase 1  Base maestra: cada saldo existe una sola vez; estados, notas y controles salen de ahí.
//   Fase 2  Validación de los datos fuente: balance cuadrado, saldos anormales, clasificación, faltantes.
//   Fase 3  ESF clasificado, ERI, ECP y EFE (método indirecto, NIC 7), todos comparativos.
//   Fase 4  Notas: generales, bases, políticas (con la norma citada) y una por rubro, con revelaciones especiales.
//   Fase 5  Controles 1–10 con diferencia permitida ₡0, control de redondeo y checklist final.
//
// Redondeo: todo se calcula con cifras completas; la base maestra se presenta en colones enteros y el residuo
// de redondeo de cada corte se lleva a la cuenta de menor materialidad (queda anotado). Como los estados suman
// la base maestra entera, los controles cierran en ₡0 por construcción, y cualquier diferencia que quede es real.
import { r2 } from "./contable.js";
import { sumarMeses } from "./meses.js";

// --- Rubros NIIF: cada uno con su estado, su sección, su signo de presentación y su papel en el flujo ---
//   efe: ct = capital de trabajo (operación), int = intereses por pagar e imp = impuesto a las ganancias por pagar (se
//   presentan como intereses e impuesto pagados, NIC 7 §31–35), inv = inversión, fin = financiamiento, efe = efectivo, res = resultado
export const RUBROS = [
  { id: "efectivo", nombre: "Efectivo y equivalentes de efectivo", estado: "esf", seccion: "activoCorriente", efe: "efe", norma: "NIC 7" },
  { id: "cxcComerciales", nombre: "Cuentas por cobrar comerciales", estado: "esf", seccion: "activoCorriente", efe: "ct", norma: "NIIF 9, NIIF 7" },
  { id: "estimacionIncobrables", nombre: "Estimación por pérdidas crediticias esperadas", estado: "esf", seccion: "activoCorriente", efe: "ct", norma: "NIIF 9", dentroDe: "cxcComerciales" },
  { id: "cxcRelacionadas", nombre: "Cuentas por cobrar a partes relacionadas", estado: "esf", seccion: "activoCorriente", efe: "ct", norma: "NIC 24, NIIF 9" },
  { id: "otrasCxc", nombre: "Otras cuentas por cobrar", estado: "esf", seccion: "activoCorriente", efe: "ct", norma: "NIIF 9" },
  { id: "inventarios", nombre: "Inventarios", estado: "esf", seccion: "activoCorriente", efe: "ct", norma: "NIC 2" },
  { id: "impuestosPorCobrar", nombre: "Activos por impuestos corrientes", estado: "esf", seccion: "activoCorriente", efe: "ct", norma: "NIC 12" },
  { id: "pagadosPorAnticipado", nombre: "Gastos pagados por anticipado", estado: "esf", seccion: "activoCorriente", efe: "ct", norma: "NIC 1" },
  { id: "otrosActivosCorrientes", nombre: "Otros activos corrientes", estado: "esf", seccion: "activoCorriente", efe: "ct", norma: "NIC 1" },
  { id: "ppe", nombre: "Propiedad, planta y equipo", estado: "esf", seccion: "activoNoCorriente", efe: "inv", norma: "NIC 16" },
  { id: "depreciacionAcumulada", nombre: "Depreciación acumulada", estado: "esf", seccion: "activoNoCorriente", efe: "dep", norma: "NIC 16", dentroDe: "ppe" },
  { id: "intangibles", nombre: "Activos intangibles", estado: "esf", seccion: "activoNoCorriente", efe: "inv", norma: "NIC 38" },
  { id: "inversiones", nombre: "Inversiones", estado: "esf", seccion: "activoNoCorriente", efe: "inv", norma: "NIIF 9" },
  { id: "activoPorDerechoDeUso", nombre: "Activos por derecho de uso", estado: "esf", seccion: "activoNoCorriente", efe: "inv", norma: "NIIF 16" },
  { id: "otrosActivosNoCorrientes", nombre: "Otros activos no corrientes", estado: "esf", seccion: "activoNoCorriente", efe: "inv", norma: "NIC 1" },
  { id: "cxpComerciales", nombre: "Cuentas por pagar comerciales", estado: "esf", seccion: "pasivoCorriente", efe: "ct", norma: "NIIF 9" },
  { id: "cxpRelacionadas", nombre: "Cuentas por pagar a partes relacionadas", estado: "esf", seccion: "pasivoCorriente", efe: "ct", norma: "NIC 24" },
  { id: "obligacionesCorrientes", nombre: "Obligaciones financieras corrientes", estado: "esf", seccion: "pasivoCorriente", efe: "fin", norma: "NIIF 9, NIIF 7" },
  { id: "porcionCorrienteLP", nombre: "Porción corriente de obligaciones a largo plazo", estado: "esf", seccion: "pasivoCorriente", efe: "fin", norma: "NIC 1, NIIF 7", derivado: true },
  { id: "arrendamientosCorrientes", nombre: "Pasivos por arrendamiento corrientes", estado: "esf", seccion: "pasivoCorriente", efe: "fin", norma: "NIIF 16" },
  { id: "interesesPorPagar", nombre: "Intereses por pagar", estado: "esf", seccion: "pasivoCorriente", efe: "int", norma: "NIIF 9, NIC 7" },
  { id: "impuestoRentaPorPagar", nombre: "Impuesto a las ganancias por pagar", estado: "esf", seccion: "pasivoCorriente", efe: "imp", norma: "NIC 12, NIC 7" },
  { id: "impuestosPorPagar", nombre: "Otros impuestos por pagar", estado: "esf", seccion: "pasivoCorriente", efe: "ct", norma: "NIC 1" },
  { id: "beneficiosEmpleados", nombre: "Beneficios a empleados por pagar", estado: "esf", seccion: "pasivoCorriente", efe: "ct", norma: "NIC 19" },
  { id: "provisiones", nombre: "Provisiones", estado: "esf", seccion: "pasivoCorriente", efe: "ct", norma: "NIC 37" },
  { id: "otrasCxp", nombre: "Otras cuentas por pagar", estado: "esf", seccion: "pasivoCorriente", efe: "ct", norma: "NIC 1" },
  { id: "obligacionesNoCorrientes", nombre: "Obligaciones financieras no corrientes", estado: "esf", seccion: "pasivoNoCorriente", efe: "fin", norma: "NIIF 9, NIIF 7" },
  { id: "arrendamientosNoCorrientes", nombre: "Pasivos por arrendamiento no corrientes", estado: "esf", seccion: "pasivoNoCorriente", efe: "fin", norma: "NIIF 16" },
  { id: "cxpRelacionadasLP", nombre: "Cuentas por pagar a partes relacionadas a largo plazo", estado: "esf", seccion: "pasivoNoCorriente", efe: "fin", norma: "NIC 24" },
  { id: "impuestoDiferido", nombre: "Pasivo por impuesto diferido", estado: "esf", seccion: "pasivoNoCorriente", efe: "ct", norma: "NIC 12" },
  { id: "provisionesLP", nombre: "Provisiones y beneficios a empleados a largo plazo", estado: "esf", seccion: "pasivoNoCorriente", efe: "ct", norma: "NIC 19, NIC 37" },
  { id: "otrosPasivosNoCorrientes", nombre: "Otros pasivos no corrientes", estado: "esf", seccion: "pasivoNoCorriente", efe: "fin", norma: "NIC 1" },
  { id: "capital", nombre: "Capital social", estado: "esf", seccion: "patrimonio", efe: "fin", norma: "NIC 1" },
  { id: "aportes", nombre: "Aportes adicionales de capital", estado: "esf", seccion: "patrimonio", efe: "fin", norma: "NIC 1" },
  { id: "reservas", nombre: "Reserva legal y otras reservas", estado: "esf", seccion: "patrimonio", efe: "pat", norma: "NIC 1" },
  { id: "superavit", nombre: "Superávit por revaluación", estado: "esf", seccion: "patrimonio", efe: "ori", norma: "NIC 16" },
  { id: "resultadosAcumulados", nombre: "Resultados acumulados", estado: "esf", seccion: "patrimonio", efe: "pat", norma: "NIC 1" },
  { id: "resultadoDelPeriodo", nombre: "Resultado del período", estado: "esf", seccion: "patrimonio", efe: "res", norma: "NIC 1", calculado: true },
  { id: "ingresos", nombre: "Ingresos de actividades ordinarias", estado: "eri", seccion: "ingresos", norma: "NIIF 15" },
  { id: "costoVentas", nombre: "Costo de ventas", estado: "eri", seccion: "costos", norma: "NIC 2" },
  { id: "gastosAdministracion", nombre: "Gastos de administración", estado: "eri", seccion: "gastosOperativos", norma: "NIC 1" },
  { id: "gastosVentas", nombre: "Gastos de ventas", estado: "eri", seccion: "gastosOperativos", norma: "NIC 1" },
  { id: "depreciacion", nombre: "Depreciación y amortización", estado: "eri", seccion: "gastosOperativos", norma: "NIC 16, NIC 38" },
  { id: "otrosIngresos", nombre: "Otros ingresos", estado: "eri", seccion: "otrosResultados", norma: "NIC 1" },
  { id: "otrosGastos", nombre: "Otros gastos", estado: "eri", seccion: "otrosResultados", norma: "NIC 1" },
  { id: "ingresosFinancieros", nombre: "Ingresos financieros", estado: "eri", seccion: "resultadoFinanciero", norma: "NIIF 9" },
  { id: "intereses", nombre: "Gastos por intereses", estado: "eri", seccion: "resultadoFinanciero", norma: "NIIF 9, NIC 23, NIC 7" },
  { id: "gastosFinancieros", nombre: "Otros gastos financieros", estado: "eri", seccion: "resultadoFinanciero", norma: "NIIF 9" },
  { id: "diferencialCambiario", nombre: "Diferencial cambiario, neto", estado: "eri", seccion: "resultadoFinanciero", norma: "NIC 21" },
  { id: "impuestoRenta", nombre: "Gasto por impuesto a las ganancias", estado: "eri", seccion: "impuesto", norma: "NIC 12" }
];
export const RUBRO_POR_ID = new Map(RUBROS.map(r => [r.id, r]));
const SECCIONES = {
  activoCorriente: "Activos corrientes", activoNoCorriente: "Activos no corrientes", pasivoCorriente: "Pasivos corrientes", pasivoNoCorriente: "Pasivos no corrientes", patrimonio: "Patrimonio",
  ingresos: "Ingresos", costos: "Costo de ventas", gastosOperativos: "Gastos operativos", otrosResultados: "Otros resultados", resultadoFinanciero: "Resultado financiero", impuesto: "Impuesto a las ganancias"
};
// Signo con el que un saldo de Odoo (deudor +, acreedor −) se presenta en cada sección: los activos y los gastos
// como vienen; pasivos, patrimonio e ingresos invertidos. Así todo rubro se lee en positivo cuando es normal.
const SIGNO = { activoCorriente: 1, activoNoCorriente: 1, pasivoCorriente: -1, pasivoNoCorriente: -1, patrimonio: -1, ingresos: -1, costos: 1, gastosOperativos: 1, otrosResultados: -1, resultadoFinanciero: -1, impuesto: 1 };
const ES_RESULTADO = t => /^(income|expense)/.test(String(t));
const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// Vidas útiles por defecto (política de la firma); la ficha puede cambiarlas.
export const VIDAS_UTILES = { muebles: 10, computo: 5, vehiculos: 10, inmuebles: 50, equipoEstacion: 10 };

// --- Clasificación de una cuenta de Odoo a un rubro NIIF. Primero la ficha del cliente (código exacto o prefijo),
//     después el tipo de cuenta de Odoo afinado por el nombre. Devuelve { rubro, porFicha, dudosa }.
export function clasificarCuenta({ codigo = "", nombre = "", tipo = "" }, ficha = null) {
  const reglas = ficha?.rubros && typeof ficha.rubros === "object" ? ficha.rubros : {};
  const cod = String(codigo || "");
  let mejor = null;
  for (const [patron, rubro] of Object.entries(reglas)) {
    if (!RUBRO_POR_ID.has(rubro)) continue;
    if (cod === patron || (patron.endsWith("*") && cod.startsWith(patron.slice(0, -1))) || (!patron.endsWith("*") && cod.startsWith(patron + ".")) || (!/\d/.test(patron) && norm(nombre).includes(norm(patron)))) {
      if (!mejor || patron.length > mejor.patron.length) mejor = { patron, rubro };
    }
  }
  if (mejor) return { rubro: mejor.rubro, porFicha: true, dudosa: false };
  const n = norm(nombre);
  const h = re => re.test(n);
  switch (tipo) {
    case "asset_cash": return { rubro: h(/inversi|certificad|cdp\b/) ? "inversiones" : "efectivo", porFicha: false, dudosa: false };
    case "asset_receivable": return { rubro: h(/incobrabl|estimaci|deterioro|dudoso|perdida crediticia|provision/) ? "estimacionIncobrables" : h(/relacionad|socio|accionist|afiliad|grupo/) ? "cxcRelacionadas" : h(/emplead|funcionari|prestamo|anticipo|otras|otros|deudor|diverso/) ? "otrasCxc" : "cxcComerciales", porFicha: false, dudosa: false };
    case "asset_current": {
      if (h(/incobrabl|estimaci.*cobr|deterioro.*cobr|dudoso|perdida crediticia/)) return { rubro: "estimacionIncobrables", porFicha: false, dudosa: false };
      if (h(/inventario|mercader|existenci|materia prima|producto/)) return { rubro: "inventarios", porFicha: false, dudosa: false };
      if (h(/iva|impuesto|renta|tribut|retenci|credito fiscal|pago.*a cuenta|parcial/)) return { rubro: "impuestosPorCobrar", porFicha: false, dudosa: false };
      if (h(/anticip|adelant|pagad.*anticipad|prepag/)) return { rubro: "pagadosPorAnticipado", porFicha: false, dudosa: false };
      if (h(/relacionad|socio|accionist/)) return { rubro: "cxcRelacionadas", porFicha: false, dudosa: false };
      if (h(/cobrar|deudor|emplead|prestamo/)) return { rubro: "otrasCxc", porFicha: false, dudosa: false };
      if (h(/inversi|certificad/)) return { rubro: "inversiones", porFicha: false, dudosa: false };
      return { rubro: "otrosActivosCorrientes", porFicha: false, dudosa: true };
    }
    case "asset_prepayments": return { rubro: "pagadosPorAnticipado", porFicha: false, dudosa: false };
    case "asset_fixed": {
      if (h(/deprec|amortiz/)) return { rubro: "depreciacionAcumulada", porFicha: false, dudosa: false };
      if (h(/intangib|software|licenci|marca|patente|plusval|derecho de llave/)) return { rubro: "intangibles", porFicha: false, dudosa: false };
      if (h(/derecho de uso|arrendamiento financ|leasing/)) return { rubro: "activoPorDerechoDeUso", porFicha: false, dudosa: false };
      return { rubro: "ppe", porFicha: false, dudosa: false };
    }
    case "asset_non_current": {
      if (h(/deprec|amortiz/)) return { rubro: "depreciacionAcumulada", porFicha: false, dudosa: false };
      if (h(/intangib|software|licenci|marca|patente|plusval/)) return { rubro: "intangibles", porFicha: false, dudosa: false };
      if (h(/inversi|accion|participaci|certificad|bono/)) return { rubro: "inversiones", porFicha: false, dudosa: false };
      if (h(/derecho de uso|leasing/)) return { rubro: "activoPorDerechoDeUso", porFicha: false, dudosa: false };
      if (h(/terreno|edificio|vehicul|mobiliario|maquinaria|equipo|construccion/)) return { rubro: "ppe", porFicha: false, dudosa: false };
      if (h(/relacionad|socio|accionist/)) return { rubro: "cxcRelacionadas", porFicha: false, dudosa: true };
      return { rubro: "otrosActivosNoCorrientes", porFicha: false, dudosa: true };
    }
    case "liability_payable": return { rubro: h(/relacionad|socio|accionist|afiliad|grupo/) ? "cxpRelacionadas" : "cxpComerciales", porFicha: false, dudosa: false };
    case "liability_credit_card": return { rubro: "obligacionesCorrientes", porFicha: false, dudosa: false };
    case "liability_current": {
      if (h(/arrend|leasing/)) return { rubro: "arrendamientosCorrientes", porFicha: false, dudosa: false };
      if (h(/interes/)) return { rubro: "interesesPorPagar", porFicha: false, dudosa: false };
      if (h(/prestamo|banco|financ|hipotec|credito|bonos|sobregiro|tarjeta/)) return { rubro: "obligacionesCorrientes", porFicha: false, dudosa: false };
      if (h(/retenci|iva|ventas|municipal|patente|timbre/)) return { rubro: "impuestosPorPagar", porFicha: false, dudosa: false };
      if (h(/impuesto.*(renta|ganancia|utilidad)|renta por pagar|\brenta\b/)) return { rubro: "impuestoRentaPorPagar", porFicha: false, dudosa: false };
      if (h(/impuesto|tribut|hacienda/)) return { rubro: "impuestosPorPagar", porFicha: false, dudosa: false };
      if (h(/ccss|caja costarricense|salari|sueldo|planilla|aguinaldo|vacacion|cesant|preaviso|emplead|laboral|ins\b|riesgos del trabajo|asociacion solidar|pension/)) return { rubro: "beneficiosEmpleados", porFicha: false, dudosa: false };
      if (h(/provisi|litigio|garantia/)) return { rubro: "provisiones", porFicha: false, dudosa: false };
      if (h(/relacionad|socio|accionist|dividend/)) return { rubro: "cxpRelacionadas", porFicha: false, dudosa: false };
      return { rubro: "otrasCxp", porFicha: false, dudosa: false };
    }
    case "liability_non_current": {
      if (h(/arrend|leasing/)) return { rubro: "arrendamientosNoCorrientes", porFicha: false, dudosa: false };
      if (h(/diferid/)) return { rubro: "impuestoDiferido", porFicha: false, dudosa: false };
      if (h(/provisi|prestacion|cesant|pension|beneficio/)) return { rubro: "provisionesLP", porFicha: false, dudosa: false };
      if (h(/relacionad|socio|accionist/)) return { rubro: "cxpRelacionadasLP", porFicha: false, dudosa: false };
      if (h(/prestamo|banco|financ|hipotec|credito|bonos|pagar/)) return { rubro: "obligacionesNoCorrientes", porFicha: false, dudosa: false };
      return { rubro: "otrosPasivosNoCorrientes", porFicha: false, dudosa: true };
    }
    case "equity": {
      if (h(/superavit|revalu|otro resultado integral|\bori\b/)) return { rubro: "superavit", porFicha: false, dudosa: false };
      if (h(/reserva/)) return { rubro: "reservas", porFicha: false, dudosa: false };
      if (h(/aporte|adicional|prima/)) return { rubro: "aportes", porFicha: false, dudosa: false };
      if (h(/resultad|utilidad|perdida|excedente|acumulad|ejercicio/)) return { rubro: "resultadosAcumulados", porFicha: false, dudosa: false };
      return { rubro: "capital", porFicha: false, dudosa: !h(/capital/) };
    }
    case "equity_unaffected": return { rubro: "resultadosAcumulados", porFicha: false, dudosa: false };
    case "income": return { rubro: h(/financ|interes|rendimiento/) ? "ingresosFinancieros" : h(/diferencial|cambiari|ganancia.*cambio/) ? "diferencialCambiario" : "ingresos", porFicha: false, dudosa: false };
    case "income_other": return { rubro: h(/financ|interes|rendimiento/) ? "ingresosFinancieros" : h(/diferencial|cambiari|ganancia.*cambio/) ? "diferencialCambiario" : "otrosIngresos", porFicha: false, dudosa: false };
    case "expense_direct_cost": return { rubro: "costoVentas", porFicha: false, dudosa: false };
    case "expense_depreciation": return { rubro: "depreciacion", porFicha: false, dudosa: false };
    case "expense": {
      if (h(/impuesto sobre la renta|impuesto de renta|impuesto a las ganancias|impuesto renta|^renta\b/)) return { rubro: "impuestoRenta", porFicha: false, dudosa: false };
      if (h(/diferencial|cambiari|perdida.*cambio/)) return { rubro: "diferencialCambiario", porFicha: false, dudosa: false };
      if (h(/interes/)) return { rubro: "intereses", porFicha: false, dudosa: false };
      if (h(/financier|comision bancaria|comisiones bancarias|gasto.*banc/)) return { rubro: "gastosFinancieros", porFicha: false, dudosa: false };
      if (h(/deprec|amortiz/)) return { rubro: "depreciacion", porFicha: false, dudosa: false };
      if (h(/venta|mercadeo|comercial|publicidad|distribuci/)) return { rubro: "gastosVentas", porFicha: false, dudosa: false };
      if (h(/otros gastos|no deducible|multa|donaci|perdida/)) return { rubro: "otrosGastos", porFicha: false, dudosa: false };
      return { rubro: "gastosAdministracion", porFicha: false, dudosa: false };
    }
    default: return { rubro: null, porFicha: false, dudosa: true };   // off_balance y tipos desconocidos: fuera de los estados
  }
}

// --- Periodos: el corte (AAAA-MM), el comparativo y el inicio del comparativo. Regla de la firma: los intermedios
//     contra el cierre anual anterior; los anuales contra el año anterior.
export function periodosDe(corte, comparativo = null) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(corte || ""))) throw new Error(`corte: AAAA-MM (vino «${corte}»).`);
  const anio = Number(corte.slice(0, 4)), mes = Number(corte.slice(5, 7));
  const comp = comparativo || `${anio - 1}-12`;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(comp)) throw new Error(`comparativo: AAAA-MM (vino «${comparativo}»).`);
  if (comp >= corte) throw new Error("El comparativo tiene que ser anterior al corte.");
  const mesesComp = Number(comp.slice(5, 7)), anioComp = Number(comp.slice(0, 4));
  // el periodo comparativo cubre desde el cierre anual anterior a él (si es diciembre, el año completo)
  const inicioComp = mesesComp === 12 ? `${anioComp - 1}-12` : `${anioComp - 1}-12`;
  const fin = m => `${sumarMeses(m, 1)}-01`;   // exclusivo
  const inicio = m => `${sumarMeses(m, 1)}-01`;
  return {
    corte, comparativo: comp, inicioComparativo: inicioComp,
    actual: { desde: inicio(comp), hasta: fin(corte), etiqueta: etiquetaPeriodo(comp, corte) },
    anterior: { desde: inicio(inicioComp), hasta: fin(comp), etiqueta: etiquetaPeriodo(inicioComp, comp) },
    intermedio: mes !== 12, anio
  };
}
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"];
export const fechaLarga = mes => { const [a, m] = mes.split("-").map(Number); const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate(); return `${ultimo} de ${MESES[m - 1]} de ${a}`; };
export const fechaDDMMMMYYYY = mes => { const [a, m] = mes.split("-").map(Number); const ultimo = new Date(Date.UTC(a, m, 0)).getUTCDate(); return `${String(ultimo).padStart(2, "0")} ${MESES[m - 1]} ${a}`; };
function etiquetaPeriodo(desdeExcl, hasta) {
  const d = sumarMeses(desdeExcl, 1);
  if (d.slice(5) === "01" && hasta.slice(5) === "12") return `Año ${hasta.slice(0, 4)}`;
  if (d.slice(5) === "01") return `Del 1 de enero al ${fechaLarga(hasta)}`;
  return `Del ${d} al ${hasta}`;
}

// --- Redondeo a colones enteros con el residuo en la cuenta de menor materialidad ---
function redondearCuadrando(filas, campo, objetivo = 0) {
  let suma = 0;
  for (const f of filas) { f[campo] = Math.round(f[campo] || 0); suma += f[campo]; }
  const residuo = Math.round(objetivo - suma);
  if (!residuo || Math.abs(residuo) > 2) return null;   // más de ₡2 no es redondeo: es un descuadre real y se reporta aparte
  const candidatas = filas.filter(f => f[campo] !== 0 && f.rubro);
  const menor = (candidatas.length ? candidatas : filas).reduce((a, b) => (Math.abs(b[campo]) < Math.abs(a[campo]) ? b : a), (candidatas.length ? candidatas : filas)[0]);
  if (!menor) return null;
  menor[campo] += residuo;
  return { residuo, cuenta: menor.codigo || menor.nombre, campo };
}

// --- Fase 1: base maestra ---------------------------------------------------------------------------------
// cuentas: [{ id, codigo, nombre, tipo }]; saldos: { corte, comparativo, inicioComparativo }: Map id → balance (Odoo);
// movimientos: { actual, anterior }: Map id → { debit, credit }.
export function baseMaestra({ cuentas, saldos, movimientos, ficha = null }) {
  const ajustes = [], observaciones = [];
  const filas = cuentas.map(c => {
    const { rubro, porFicha, dudosa } = clasificarCuenta(c, ficha);
    const def = rubro ? RUBRO_POR_ID.get(rubro) : null;
    const mA = movimientos.actual.get(c.id) || {}, mB = movimientos.anterior.get(c.id) || {};
    return { id: c.id, codigo: c.codigo || "", nombre: c.nombre, tipo: c.tipo, rubro, rubroNombre: def?.nombre || "(fuera de los estados)", seccion: def?.seccion || null, porFicha, dudosa,
      saldoCorte: saldos.corte.get(c.id) || 0, saldoComparativo: saldos.comparativo.get(c.id) || 0, saldoInicio: saldos.inicioComparativo.get(c.id) || 0,
      debitosActual: mA.debit || 0, creditosActual: mA.credit || 0, debitosAnterior: mB.debit || 0, creditosAnterior: mB.credit || 0,
      // asientos de traslado de resultados al patrimonio (cierre anual): mueven las cuentas de resultados sin ser resultado del periodo
      trasladoActual: (mA.trasladoDebit || 0) - (mA.trasladoCredit || 0), trasladoAnterior: (mB.trasladoDebit || 0) - (mB.trasladoCredit || 0) };
  }).filter(f => f.rubro || Math.abs(f.saldoCorte) > 0.005 || Math.abs(f.saldoComparativo) > 0.005)
    .sort((a, b) => String(a.codigo).localeCompare(String(b.codigo), undefined, { numeric: true }) || a.nombre.localeCompare(b.nombre));
  // Fase 2 (parte): el balance de comprobación de cada corte tiene que sumar cero antes de redondear
  for (const [k, etiqueta] of [["saldoCorte", "corte"], ["saldoComparativo", "comparativo"], ["saldoInicio", "inicio del comparativo"]]) {
    const total = r2(filas.reduce((t, f) => t + f[k], 0));
    if (Math.abs(total) > 0.5) observaciones.push({ nivel: "critico", control: "integridad", texto: `El balance de comprobación al ${etiqueta} no suma cero: diferencia ₡${total.toLocaleString("es-CR")} (débitos ≠ créditos o cuentas fuera del balance).` });
    const aj = redondearCuadrando(filas, k, 0);
    if (aj) ajustes.push({ ...aj, corte: etiqueta });
  }
  // movimientos del periodo: inicial + débitos − créditos = final, cuenta por cuenta (el residuo de redondeo va al menor de los dos)
  for (const f of filas) {
    for (const [ini, fin, deb, cred] of [["saldoComparativo", "saldoCorte", "debitosActual", "creditosActual"], ["saldoInicio", "saldoComparativo", "debitosAnterior", "creditosAnterior"]]) {
      f[deb] = Math.round(f[deb]); f[cred] = Math.round(f[cred]);
      const residuo = f[fin] - (f[ini] + f[deb] - f[cred]);
      if (residuo) { if (Math.abs(residuo) <= 2) { if (f[deb] >= f[cred] && f[deb] + residuo >= 0) f[deb] += residuo; else f[cred] -= residuo; } else observaciones.push({ nivel: "critico", control: "integridad", texto: `${f.codigo} ${f.nombre}: saldo inicial + débitos − créditos no da el saldo final (diferencia ₡${residuo.toLocaleString("es-CR")}): faltan movimientos en el rango leído.` }); }
    }
    const signo = f.seccion ? SIGNO[f.seccion] : 0;
    // presentación: saldos en las cuentas de balance; en las de resultados, el movimiento del periodo sin los traslados
    const esRes = ES_RESULTADO(f.tipo);
    f.trasladoActual = Math.round(f.trasladoActual); f.trasladoAnterior = Math.round(f.trasladoAnterior);
    f.montoActual = esRes ? signo * (f.debitosActual - f.creditosActual - f.trasladoActual) : signo * f.saldoCorte;
    f.montoAnterior = esRes ? signo * (f.debitosAnterior - f.creditosAnterior - f.trasladoAnterior) : signo * f.saldoComparativo;
    f.montoInicio = esRes ? 0 : signo * f.saldoInicio;
  }
  // Fase 2 (parte): saldos anormales y cuentas dudosas
  for (const f of filas) {
    if (!f.rubro) { if (Math.abs(f.saldoCorte) > 0.5) observaciones.push({ nivel: "alto", control: "clasificacion", texto: `${f.codigo} ${f.nombre} (tipo ${f.tipo || "sin tipo"}) tiene saldo y no entra en ningún rubro: clasifíquela en la ficha (rubros).` }); continue; }
    if (f.dudosa && (Math.abs(f.saldoCorte) > 0.5 || Math.abs(f.montoActual) > 0.5)) observaciones.push({ nivel: "info", control: "clasificacion", texto: `${f.codigo} ${f.nombre}: quedó en «${f.rubroNombre}» por su tipo de cuenta; confirme el rubro en la ficha.` });
    if (f.rubro === "estimacionIncobrables" && f.montoActual > 0.5) observaciones.push({ nivel: "alto", control: "saldos", texto: `${f.codigo} ${f.nombre}: la estimación por incobrables tiene saldo deudor.` });
    if (!f.porFicha && ["efectivo", "cxcComerciales", "inventarios", "ppe"].includes(f.rubro) && f.montoActual < -0.5) observaciones.push({ nivel: "alto", control: "saldos", texto: `${f.codigo} ${f.nombre}: saldo acreedor (₡${Math.round(f.montoActual).toLocaleString("es-CR")}) en una cuenta de ${f.rubroNombre}: revisar reclasificación o error de registro.` });
    if (!f.porFicha && ["cxpComerciales", "obligacionesCorrientes", "obligacionesNoCorrientes", "impuestosPorPagar", "beneficiosEmpleados"].includes(f.rubro) && f.montoActual < -0.5) observaciones.push({ nivel: "alto", control: "saldos", texto: `${f.codigo} ${f.nombre}: saldo deudor (₡${Math.round(-f.montoActual).toLocaleString("es-CR")}) en una cuenta de ${f.rubroNombre}: pagos sin su factura, anticipos sin aplicar o error de registro.` });
    if (f.rubro === "depreciacionAcumulada" && f.montoActual > 0.5) observaciones.push({ nivel: "alto", control: "saldos", texto: `${f.codigo} ${f.nombre}: la depreciación acumulada tiene saldo deudor.` });
  }
  for (const f of filas) for (const k of ["montoActual", "montoAnterior", "montoInicio"]) f[k] = Math.round(f[k]);
  // Resultados de ejercicios anteriores que siguen en cuentas de resultados (cierre anual pendiente en Odoo), netos del
  // resultado del periodo que se presenta aparte: van a Resultados acumulados (NIC 1). Es una fila derivada de la base,
  // nunca una cifra digitada: −Σ saldo acumulado de las cuentas de resultados al corte − resultado del periodo.
  const pyg = filas.filter(f => ES_RESULTADO(f.tipo) && f.rubro);
  const util = k => pyg.reduce((t, f) => t + (SIGNO[f.seccion] === -1 ? f[k] : -f[k]), 0);   // ingresos (+) menos costos y gastos
  const utilidadActual = util("montoActual"), utilidadAnterior = util("montoAnterior");
  const resAntActual = -pyg.reduce((t, f) => t + f.saldoCorte, 0) - utilidadActual;
  const resAntAnterior = -pyg.reduce((t, f) => t + f.saldoComparativo, 0) - utilidadAnterior;
  const resAntInicio = -pyg.reduce((t, f) => t + f.saldoInicio, 0);
  filas.push({ id: 0, codigo: "—", nombre: "Resultados de ejercicios anteriores en cuentas de resultados (pendientes de traslado al patrimonio en Odoo)", tipo: "equity_unaffected", rubro: "resultadosAcumulados", rubroNombre: "Resultados acumulados", seccion: "patrimonio", porFicha: false, dudosa: false, virtual: true,
    saldoCorte: 0, saldoComparativo: 0, saldoInicio: 0, debitosActual: 0, creditosActual: 0, debitosAnterior: 0, creditosAnterior: 0, trasladoActual: 0, trasladoAnterior: 0, montoActual: resAntActual, montoAnterior: resAntAnterior, montoInicio: resAntInicio });
  if (Math.abs(resAntActual) > 0.5) observaciones.push({ nivel: "info", control: "integridad", texto: `Hay resultados de ejercicios anteriores sin trasladar al patrimonio en Odoo (₡${Math.round(resAntActual).toLocaleString("es-CR")} al corte): se presentan dentro de Resultados acumulados, como pide la NIC 1.` });
  // Porción corriente de los préstamos a largo plazo (NIC 1 §69): la ficha trae, por préstamo, lo que vence en los 12
  // meses siguientes a cada corte (porcion_corriente, porcion_corriente_anterior). Se reclasifica con un par de filas
  // derivadas (sale del no corriente, entra al corriente); el total del pasivo no cambia.
  const prestamos = Array.isArray(ficha?.prestamos) ? ficha.prestamos : [];
  for (const pr of prestamos) {
    const pcA = Math.round(Number(String(pr.porcion_corriente ?? 0).replace(/[^\d.-]/g, "")) || 0), pcB = Math.round(Number(String(pr.porcion_corriente_anterior ?? 0).replace(/[^\d.-]/g, "")) || 0);
    if (!pcA && !pcB) continue;
    const cuenta = filas.find(f => f.rubro === "obligacionesNoCorrientes" && pr.cuenta && (f.codigo === String(pr.cuenta) || f.nombre === String(pr.cuenta)));
    const etiqueta = `${pr.acreedor || "préstamo"}${pr.operacion ? ` ${pr.operacion}` : ""}`;
    if (!cuenta) { observaciones.push({ nivel: "alto", control: "clasificacion", texto: `Ficha, préstamo «${etiqueta}»: la cuenta «${pr.cuenta || ""}» no está entre las obligaciones no corrientes; la porción corriente no se reclasificó.` }); continue; }
    if (pcA > cuenta.montoActual || pcB > cuenta.montoAnterior) observaciones.push({ nivel: "alto", control: "saldos", texto: `Ficha, préstamo «${etiqueta}»: la porción corriente (₡${pcA.toLocaleString("es-CR")}) es mayor que el saldo de la cuenta ${cuenta.codigo} (₡${cuenta.montoActual.toLocaleString("es-CR")}).` });
    const base = { id: 0, tipo: "liability_non_current", porFicha: true, dudosa: false, virtual: true, saldoCorte: 0, saldoComparativo: 0, saldoInicio: 0, debitosActual: 0, creditosActual: 0, debitosAnterior: 0, creditosAnterior: 0, trasladoActual: 0, trasladoAnterior: 0, montoInicio: 0, prestamo: pr };
    filas.push({ ...base, codigo: cuenta.codigo, nombre: `Porción corriente ${etiqueta} (vence en 12 meses, según ficha)`, rubro: "porcionCorrienteLP", rubroNombre: "Porción corriente de obligaciones a largo plazo", seccion: "pasivoCorriente", montoActual: pcA, montoAnterior: pcB });
    filas.push({ ...base, codigo: cuenta.codigo, nombre: `(−) Porción corriente ${etiqueta} reclasificada al pasivo corriente`, rubro: "obligacionesNoCorrientes", rubroNombre: "Obligaciones financieras no corrientes", seccion: "pasivoNoCorriente", montoActual: -pcA, montoAnterior: -pcB });
  }
  return { filas, ajustesRedondeo: ajustes, observaciones, utilidad: { actual: utilidadActual, anterior: utilidadAnterior } };
}

// --- Fase 3: los estados -----------------------------------------------------------------------------------
const sumaRubro = (filas, rubro, campo) => filas.filter(f => f.rubro === rubro).reduce((t, f) => t + (f[campo] || 0), 0);
const sumaSeccion = (filas, seccion, campo) => filas.filter(f => f.seccion === seccion).reduce((t, f) => t + (f[campo] || 0), 0);

export function estadosFinancieros(base, periodos) {
  const { filas } = base;
  const lineaRubro = (r, campoA, campoB) => ({ rubro: r.id, nombre: r.nombre, actual: sumaRubro(filas, r.id, campoA), anterior: sumaRubro(filas, r.id, campoB), nota: null });
  // ERI primero: su resultado alimenta el ESF (resultado del período) y el EFE
  const eriRubros = RUBROS.filter(r => r.estado === "eri");
  const eri = { secciones: [] };
  for (const s of ["ingresos", "costos", "gastosOperativos", "otrosResultados", "resultadoFinanciero", "impuesto"]) {
    const lineas = eriRubros.filter(r => r.seccion === s).map(r => lineaRubro(r, "montoActual", "montoAnterior")).filter(l => l.actual || l.anterior);
    eri.secciones.push({ id: s, nombre: SECCIONES[s], lineas, actual: lineas.reduce((t, l) => t + l.actual, 0), anterior: lineas.reduce((t, l) => t + l.anterior, 0) });
  }
  const sec = id => eri.secciones.find(s => s.id === id) || { actual: 0, anterior: 0 };
  const calc = k => ({
    ingresos: sec("ingresos")[k], costos: sec("costos")[k], utilidadBruta: sec("ingresos")[k] - sec("costos")[k], gastosOperativos: sec("gastosOperativos")[k],
    otrosResultados: sec("otrosResultados")[k], resultadoOperativo: sec("ingresos")[k] - sec("costos")[k] - sec("gastosOperativos")[k] + sec("otrosResultados")[k],
    resultadoFinanciero: sec("resultadoFinanciero")[k], utilidadAntesDeImpuesto: sec("ingresos")[k] - sec("costos")[k] - sec("gastosOperativos")[k] + sec("otrosResultados")[k] + sec("resultadoFinanciero")[k],
    impuesto: sec("impuesto")[k] });
  eri.actual = calc("actual"); eri.anterior = calc("anterior");
  eri.actual.utilidadNeta = eri.actual.utilidadAntesDeImpuesto - eri.actual.impuesto; eri.anterior.utilidadNeta = eri.anterior.utilidadAntesDeImpuesto - eri.anterior.impuesto;
  // otro resultado integral: el movimiento del superávit por revaluación en el periodo
  eri.actual.ori = sumaRubro(filas, "superavit", "montoActual") - sumaRubro(filas, "superavit", "montoAnterior");
  eri.anterior.ori = sumaRubro(filas, "superavit", "montoAnterior") - sumaRubro(filas, "superavit", "montoInicio");
  eri.actual.resultadoIntegral = eri.actual.utilidadNeta + eri.actual.ori; eri.anterior.resultadoIntegral = eri.anterior.utilidadNeta + eri.anterior.ori;

  // ESF
  const esf = { secciones: [] };
  for (const s of ["activoCorriente", "activoNoCorriente", "pasivoCorriente", "pasivoNoCorriente", "patrimonio"]) {
    const lineas = RUBROS.filter(r => r.estado === "esf" && r.seccion === s && !r.calculado).map(r => lineaRubro(r, "montoActual", "montoAnterior")).filter(l => l.actual || l.anterior);
    if (s === "patrimonio") lineas.push({ rubro: "resultadoDelPeriodo", nombre: "Resultado del período", actual: eri.actual.utilidadNeta, anterior: eri.anterior.utilidadNeta, nota: null });
    esf.secciones.push({ id: s, nombre: SECCIONES[s], lineas, actual: lineas.reduce((t, l) => t + l.actual, 0), anterior: lineas.reduce((t, l) => t + l.anterior, 0) });
  }
  const se = id => esf.secciones.find(s => s.id === id);
  for (const k of ["actual", "anterior"]) {
    esf[k] = { activoCorriente: se("activoCorriente")[k], activoNoCorriente: se("activoNoCorriente")[k], pasivoCorriente: se("pasivoCorriente")[k], pasivoNoCorriente: se("pasivoNoCorriente")[k], patrimonio: se("patrimonio")[k] };
    esf[k].activo = esf[k].activoCorriente + esf[k].activoNoCorriente; esf[k].pasivo = esf[k].pasivoCorriente + esf[k].pasivoNoCorriente;
    esf[k].pasivoYPatrimonio = esf[k].pasivo + esf[k].patrimonio; esf[k].diferencia = esf[k].activo - esf[k].pasivoYPatrimonio;
  }
  // Resultado del período: en el ESF del comparativo (cierre anual anterior) el resultado de ese año ya puede estar
  // en resultados acumulados si Odoo lo cerró; aquí el "resultado del período anterior" sale del movimiento y la
  // diferencia la absorbe resultados acumulados, porque las cuentas de resultados cerradas no tienen saldo.
  // ECP: por componente del patrimonio: saldo inicial, traslado del resultado anterior, otros movimientos (aportes,
  // dividendos, reservas), resultado del período y saldo final; una tabla por periodo.
  const componentes = ["capital", "aportes", "reservas", "superavit", "resultadosAcumulados"];
  const ecp = { periodos: [] };
  for (const [k, ini, fin, resultado, resultadoPrevio, etiqueta] of [["anterior", "montoInicio", "montoAnterior", eri.anterior.utilidadNeta, 0, periodos.anterior.etiqueta], ["actual", "montoAnterior", "montoActual", eri.actual.utilidadNeta, eri.anterior.utilidadNeta, periodos.actual.etiqueta]]) {
    const filasP = componentes.map(id => {
      const inicial = sumaRubro(filas, id, ini), final = sumaRubro(filas, id, fin), traslado = id === "resultadosAcumulados" ? resultadoPrevio : 0;
      return { componente: id, nombre: RUBRO_POR_ID.get(id).nombre, inicial, traslado, otros: final - inicial - traslado, resultado: 0, final };
    });
    filasP.push({ componente: "resultadoDelPeriodo", nombre: "Resultado del período", inicial: resultadoPrevio, traslado: -resultadoPrevio, otros: 0, resultado, final: resultado });
    const total = {};
    for (const c of ["inicial", "traslado", "otros", "resultado", "final"]) total[c] = filasP.reduce((t, f) => t + f[c], 0);
    ecp.periodos.push({ id: k, etiqueta, filas: filasP, total });
  }
  // EFE (indirecto): desde la utilidad neta, con los movimientos de capital de trabajo por rubro y las variaciones de inversión y financiamiento.
  const efe = { periodos: [] };
  for (const [k, ini, fin, res] of [["anterior", "montoInicio", "montoAnterior", eri.anterior], ["actual", "montoAnterior", "montoActual", eri.actual]]) {
    const delta = id => sumaRubro(filas, id, fin) - sumaRubro(filas, id, ini);
    const dep = sumaRubro(filas, "depreciacion", k === "actual" ? "montoActual" : "montoAnterior");
    const ct = RUBROS.filter(r => r.estado === "esf" && r.efe === "ct").map(r => ({ rubro: r.id, nombre: r.nombre, monto: (r.seccion.startsWith("activo") ? -1 : 1) * delta(r.id) })).filter(l => l.monto);
    // depreciación acumulada: su variación es la depreciación del periodo (no monetaria) salvo bajas; lo que no explica el gasto se lleva a inversión (bajas netas)
    const varDepAcum = delta("depreciacionAcumulada");   // negativa cuando crece (se presenta en negativo dentro del activo)
    const inv = RUBROS.filter(r => r.estado === "esf" && r.efe === "inv").map(r => ({ rubro: r.id, nombre: `Variación en ${r.nombre.toLowerCase()}`, monto: -delta(r.id) })).filter(l => l.monto);
    const ajusteDep = -varDepAcum - dep;   // ≠ 0 cuando hubo bajas con depreciación acumulada o la depreciación no se registró como gasto
    if (ajusteDep) inv.push({ rubro: "depreciacionAcumulada", nombre: "Depreciación acumulada dada de baja (neta)", monto: -ajusteDep });
    const ori = res.ori;
    if (ori) inv.push({ rubro: "superavit", nombre: "Revaluación reconocida en ORI (no monetaria)", monto: ori });
    const fin_ = RUBROS.filter(r => r.estado === "esf" && r.efe === "fin").map(r => ({ rubro: r.id, nombre: `Variación en ${r.nombre.toLowerCase()}`, monto: (r.seccion.startsWith("activo") ? -1 : 1) * delta(r.id) })).filter(l => l.monto);
    const varReservas = delta("reservas"), varAcum = delta("resultadosAcumulados") - (k === "actual" ? eri.anterior.utilidadNeta : 0);
    // resultados acumulados: su variación menos el traslado del resultado anterior son dividendos/retiros (−) o ajustes (+)
    if (varAcum) fin_.push({ rubro: "resultadosAcumulados", nombre: varAcum < 0 ? "Dividendos, retiros y otros débitos a resultados acumulados" : "Otros créditos a resultados acumulados", monto: varAcum });
    if (varReservas) fin_.push({ rubro: "reservas", nombre: "Variación en reservas", monto: varReservas });
    // NIC 7 §31–35: intereses e impuesto a las ganancias pagados, por separado. Pagado = gasto del periodo − lo que
    // quedó acumulado por pagar (variación del pasivo). El gasto se suma de vuelta a la utilidad y el pago se resta.
    // (el resultado financiero se presenta con signo de ingreso: el gasto por intereses sale negativo y aquí se voltea)
    const interesesGasto = -sumaRubro(filas, "intereses", k === "actual" ? "montoActual" : "montoAnterior"), impuestoGasto = sumaRubro(filas, "impuestoRenta", k === "actual" ? "montoActual" : "montoAnterior");
    const interesesPagados = interesesGasto - delta("interesesPorPagar"), impuestoPagado = impuestoGasto - delta("impuestoRentaPorPagar");
    const generadoPorOperaciones = res.utilidadNeta + impuestoGasto + interesesGasto + dep + ct.reduce((t, l) => t + l.monto, 0);
    const operacion = generadoPorOperaciones - interesesPagados - impuestoPagado;
    const inversion = inv.reduce((t, l) => t + l.monto, 0), financiamiento = fin_.reduce((t, l) => t + l.monto, 0);
    const efectivoInicial = sumaRubro(filas, "efectivo", ini), efectivoFinal = sumaRubro(filas, "efectivo", fin);
    const variacion = operacion + inversion + financiamiento;
    const otras = efectivoFinal - efectivoInicial - variacion;   // ₡0 si todos los rubros están en alguna categoría
    efe.periodos.push({ id: k, utilidadNeta: res.utilidadNeta, impuestoGasto, interesesGasto, depreciacion: dep, capitalTrabajo: ct, generadoPorOperaciones, interesesPagados, impuestoPagado, operacion, inversion: inv, totalInversion: inversion, financiamiento: fin_, totalFinanciamiento: financiamiento,
      otrasPartidas: otras, variacionNeta: variacion + otras, efectivoInicial, efectivoFinal });
  }
  return { eri, esf, ecp, efe };
}

// --- Fase 4: notas -----------------------------------------------------------------------------------------
const POLITICAS = [
  ["Reconocimiento de ingresos (NIIF 15)", "Los ingresos de actividades ordinarias se reconocen cuando (o a medida que) la entidad transfiere el control de los bienes o servicios comprometidos al cliente, por el importe de la contraprestación a la que espera tener derecho, siguiendo el modelo de cinco pasos: identificación del contrato, de las obligaciones de desempeño, determinación y asignación del precio de la transacción y reconocimiento al satisfacer cada obligación."],
  ["Inventarios (NIC 2)", "Los inventarios se miden al menor entre el costo y el valor neto realizable. El costo incluye los desembolsos de adquisición y los necesarios para darles su condición y ubicación actuales; se asigna por el método de costo promedio ponderado. Cuando el valor neto realizable es menor que el costo se reconoce un deterioro en resultados."],
  ["Propiedad, planta y equipo (NIC 16)", "Se registra al costo menos la depreciación acumulada y las pérdidas por deterioro. La depreciación se calcula por el método de línea recta sobre la vida útil estimada de cada clase de activo: muebles y equipo 10 años, equipo de cómputo 5 años, vehículos 10 años, bienes inmuebles 50 años y equipo de estación de servicio 10 años; las revaluaciones se deprecian en la vida útil restante del activo asociado. Los terrenos no se deprecian. Los desembolsos posteriores se capitalizan solo cuando aumentan los beneficios económicos futuros."],
  ["Arrendamientos (NIIF 16)", "La entidad reconoce un activo por derecho de uso y un pasivo por arrendamiento al inicio de cada contrato, salvo los de corto plazo (12 meses o menos) y los de activos de bajo valor, que se reconocen como gasto lineal. El pasivo se mide al valor presente de los pagos pendientes descontados a la tasa incremental de endeudamiento; el activo se deprecia en el plazo del contrato."],
  ["Instrumentos financieros (NIIF 9 y NIIF 7)", "Los activos financieros (efectivo, cuentas por cobrar) se clasifican al costo amortizado porque se mantienen para cobrar flujos contractuales que son solo principal e intereses. Las pérdidas crediticias esperadas de las cuentas por cobrar comerciales se estiman con el enfoque simplificado (matriz de provisión por antigüedad). Los pasivos financieros (proveedores, préstamos) se miden al costo amortizado con el método de la tasa de interés efectiva."],
  ["Impuesto a las ganancias (NIC 12)", "El gasto por impuesto comprende el impuesto corriente, calculado sobre la renta imponible del período con la tarifa vigente de la Ley del Impuesto sobre la Renta (Ley 7092 y reformas), y el impuesto diferido, reconocido por las diferencias temporarias entre la base fiscal y el valor en libros de activos y pasivos, con las tarifas que se espera aplicar al revertirse."],
  ["Beneficios a los empleados (NIC 19)", "Los beneficios de corto plazo (salarios, cargas sociales, vacaciones y aguinaldo) se reconocen como gasto conforme se devengan. El auxilio de cesantía se reconoce cuando la entidad tiene la obligación de pagarlo conforme al Código de Trabajo; los aportes a la Asociación Solidarista o al Fondo de Capitalización Laboral se reconocen como gasto del período en que se devengan."],
  ["Provisiones y contingencias (NIC 37)", "Se reconoce una provisión cuando existe una obligación presente, legal o implícita, producto de un suceso pasado, es probable una salida de recursos y el importe puede estimarse con fiabilidad. Los pasivos contingentes no se reconocen; se revelan salvo que la salida de recursos sea remota."],
  ["Moneda extranjera (NIC 21)", "La moneda funcional y de presentación es el colón costarricense. Las transacciones en moneda extranjera se registran al tipo de cambio de la fecha de la transacción; los saldos monetarios se convierten al tipo de cambio de cierre del Banco Central de Costa Rica y las diferencias se reconocen en resultados como diferencial cambiario."],
  ["Deterioro del valor de los activos no financieros (NIC 36)", "En cada fecha de reporte la entidad evalúa si existen indicios de deterioro de sus activos no financieros; de haberlos, estima el importe recuperable (el mayor entre el valor razonable menos costos de disposición y el valor en uso) y reconoce la pérdida cuando el valor en libros lo excede."],
  ["Estado de flujos de efectivo (NIC 7)", "Se prepara por el método indirecto: el resultado del período se ajusta por las partidas que no representan movimientos de efectivo y por las variaciones del capital de trabajo. El efectivo y equivalentes comprende caja, bancos e inversiones de alta liquidez con vencimiento original de tres meses o menos. Los intereses pagados y el impuesto a las ganancias pagado se presentan por separado dentro de las actividades de operación (NIC 7 §31–35): el gasto del período se suma de vuelta al resultado y el pago se muestra como el gasto menos lo que quedó acumulado por pagar al cierre."],
  ["Hechos posteriores (NIC 10)", "Los hechos ocurridos entre la fecha de cierre y la de autorización de los estados financieros que proporcionan evidencia de condiciones existentes al cierre se ajustan; los que indican condiciones surgidas después se revelan cuando son materiales."]
];

export function notasFinancieras({ base, estados, ficha, periodos, extras = {} }) {
  const { filas } = base; const { esf, eri, efe } = estados;
  const colA = periodos.corte, colB = periodos.comparativo;
  const notas = [];
  const f = ficha || {};
  const falta = v => !v || !String(v).trim();
  const pendiente = [];
  const txt = (clave, valor) => { if (falta(valor)) { pendiente.push(clave); return `[por completar: ${clave}]`; } return String(valor); };
  notas.push({ numero: 1, titulo: "Información general", texto: [
    `${txt("nombre legal", f.nombre_legal)}, cédula jurídica ${txt("cédula jurídica", f.cedula)}, es una entidad constituida en Costa Rica, con domicilio en ${txt("domicilio", f.domicilio)}. Su actividad económica principal es ${txt("actividad económica", f.actividad)}.`,
    `Los presentes estados financieros cubren el período ${periodos.actual.etiqueta.toLowerCase()} (corte al ${fechaLarga(colA)}) y se presentan en forma comparativa con ${periodos.anterior.etiqueta.toLowerCase()} (corte al ${fechaLarga(colB)}). La moneda funcional y de presentación es ${f.moneda || "el colón costarricense (₡)"}; las cifras se presentan en colones enteros.` ] });
  notas.push({ numero: 2, titulo: "Bases de preparación", texto: [
    "Los estados financieros han sido preparados de conformidad con las Normas Internacionales de Información Financiera (NIIF completas) emitidas por el IASB, sobre la base del costo histórico, salvo donde una política indique otra base de medición.",
    "Se preparan sobre la base de acumulación o devengo y bajo el supuesto de negocio en marcha: la administración no tiene conocimiento de incertidumbres materiales que pongan en duda la capacidad de la entidad para continuar operando.",
    `La moneda funcional y de presentación es ${f.moneda || "el colón costarricense"}. ${periodos.intermedio ? "Al tratarse de un corte intermedio, el período comparativo del estado de situación financiera es el cierre anual anterior y el de los estados de resultados, cambios en el patrimonio y flujos de efectivo es el año anterior completo." : "Los períodos comparativos corresponden al año anterior."}`,
    "La preparación requiere que la administración realice juicios, estimaciones y supuestos (vidas útiles, pérdidas crediticias esperadas, provisiones, impuesto diferido) que afectan los importes reportados; los resultados reales pueden diferir y las revisiones se reconocen prospectivamente (NIC 8).",
    `Fuente de las cifras: la contabilidad de la entidad en Odoo, asientos publicados al ${fechaLarga(colA)} y al ${fechaLarga(colB)}, agrupados en una base maestra única de la que se alimentan los estados, las notas y las conciliaciones de este documento.` ] });
  notas.push({ numero: 3, titulo: "Políticas contables significativas", texto: POLITICAS.map(([t, p]) => `${t}. ${p}`) });
  // notas por rubro, en el orden del ESF y del ERI, solo las que tienen saldo
  let n = 4;
  const detalle = (rubro, campoA, campoB) => filas.filter(x => x.rubro === rubro && (x[campoA] || x[campoB])).map(x => ({ codigo: x.codigo, nombre: x.nombre, actual: x[campoA], anterior: x[campoB] }));
  const esfLineas = esf.secciones.flatMap(s => s.lineas);
  for (const l of esfLineas) {
    if (l.rubro === "resultadoDelPeriodo") continue;
    const r = RUBRO_POR_ID.get(l.rubro);
    const tabla = detalle(l.rubro, "montoActual", "montoAnterior");
    if (l.rubro === "ppe") {
      const dep = detalle("depreciacionAcumulada", "montoActual", "montoAnterior");
      const nota = { numero: n, titulo: `${r.nombre} (${r.norma})`, texto: [`Composición del rubro por cuenta, al costo, y la depreciación acumulada asociada.`], tabla, tablaExtra: dep.length ? { titulo: "Depreciación acumulada", filas: dep } : null,
        movimientos: extras.ppe || null, columnas: [colA, colB] };
      if (!extras.ppe) nota.texto.push("[por completar: cuadro de movimientos de propiedad, planta y equipo — saldo inicial, adiciones, bajas, revaluaciones y depreciación del período]");
      notas.push(nota); l.nota = n++; continue;
    }
    if (l.rubro === "depreciacionAcumulada") { l.nota = esfLineas.find(x => x.rubro === "ppe")?.nota || null; continue; }
    if (l.rubro === "estimacionIncobrables") { l.nota = esfLineas.find(x => x.rubro === "cxcComerciales")?.nota || null; continue; }
    const nota = { numero: n, titulo: `${r.nombre} (${r.norma})`, texto: [], tabla, columnas: [colA, colB] };
    if (l.rubro === "cxcComerciales") {
      nota.texto.push("Las cuentas por cobrar comerciales no devengan intereses y su plazo normal de crédito es de 30 a 60 días. Se miden al costo amortizado menos la estimación por pérdidas crediticias esperadas (NIIF 9, enfoque simplificado: matriz de provisión por antigüedad).");
      const est = detalle("estimacionIncobrables", "montoActual", "montoAnterior");
      if (est.length) nota.tablaExtra = { titulo: "Estimación por pérdidas crediticias esperadas registrada", filas: est };
      if (extras.antiguedad) {
        nota.antiguedad = extras.antiguedad;
        const ecl = extras.antiguedad.ecl;
        if (ecl) nota.texto.push(`Pérdida crediticia esperada según la matriz de provisión (tasas por tramo de la ficha${extras.antiguedad.tasasPorDefecto ? ", valores por defecto de la firma" : ""}): ₡${Math.round(ecl.total).toLocaleString("es-CR")} sobre una cartera con saldo de ₡${Math.round(extras.antiguedad.total).toLocaleString("es-CR")}; estimación registrada en libros: ₡${Math.round(-sumaRubro(filas, "estimacionIncobrables", "montoActual")).toLocaleString("es-CR")}.${Math.abs(ecl.total + sumaRubro(filas, "estimacionIncobrables", "montoActual")) > 1000 ? " La diferencia se somete a la administración: ajustar la estimación o documentar por qué la matriz no aplica." : ""}`);
        if (extras.antiguedad.nota) nota.texto.push(extras.antiguedad.nota);
      } else nota.texto.push("[por completar: antigüedad de saldos y matriz de pérdida crediticia esperada (metodología y supuestos)]");
    }
    if (l.rubro === "inventarios") nota.texto.push("Los inventarios se valúan al costo promedio ponderado o al valor neto realizable, el menor. [por completar: clasificación (materia prima, producto terminado, mercadería) y deterioros reconocidos]");
    if (l.rubro === "obligacionesCorrientes" || l.rubro === "obligacionesNoCorrientes" || l.rubro === "porcionCorrienteLP") {
      const lista = Array.isArray(f.prestamos) ? f.prestamos : [];
      nota.texto.push("Obligaciones con entidades financieras medidas al costo amortizado con el método de la tasa de interés efectiva.");
      if (lista.length) nota.prestamos = lista.map(pr => ({ acreedor: pr.acreedor || "", operacion: pr.operacion || "", cuenta: pr.cuenta || "", tasa: pr.tasa || "", garantia: pr.garantia || "", vencimiento: pr.vencimiento || "", porcionCorriente: Math.round(Number(String(pr.porcion_corriente ?? 0).replace(/[^\d.-]/g, "")) || 0), calendario: pr.calendario || "" }));
      else nota.texto.push(txt("préstamos: acreedor, número de operación, tasa, garantías, vencimiento y calendario de pagos (ficha → prestamos)", null));
      if (l.rubro === "obligacionesNoCorrientes" && !lista.some(pr => pr.porcion_corriente)) nota.texto.push("La porción que vence en los 12 meses siguientes al corte se presenta en el pasivo corriente cuando la ficha trae la tabla de pagos (NIC 1 §69); sin ella, el saldo se muestra completo como no corriente.");
      if (extras.prestamos && l.rubro !== "porcionCorrienteLP") nota.movimientos = extras.prestamos;
    }
    if (l.rubro === "impuestosPorPagar") nota.texto.push("Incluye el impuesto al valor agregado, retenciones y el impuesto sobre la renta por pagar al cierre.");
    if (l.rubro === "beneficiosEmpleados") nota.texto.push("Beneficios de corto plazo devengados y no pagados al cierre (NIC 19): cargas sociales, vacaciones, aguinaldo y retenciones laborales.");
    if (l.rubro === "capital") nota.texto.push(`${txt("capital social: número y valor nominal de las acciones", f.capital_detalle)}`);
    if (l.rubro === "resultadosAcumulados" && filas.some(x => x.virtual)) nota.texto.push("Incluye resultados de ejercicios anteriores que en la contabilidad no han sido trasladados al patrimonio; se presentan aquí conforme a la NIC 1.");
    if (l.rubro === "superavit") nota.texto.push("Revaluaciones de propiedad, planta y equipo reconocidas en otro resultado integral (NIC 16).");
    notas.push(nota); l.nota = n++;
  }
  for (const s of eri.secciones) for (const l of s.lineas) {
    const r = RUBRO_POR_ID.get(l.rubro);
    const nota = { numero: n, titulo: `${r.nombre} (${r.norma})`, texto: [], tabla: detalle(l.rubro, "montoActual", "montoAnterior"), columnas: [periodos.actual.etiqueta, periodos.anterior.etiqueta] };
    if (l.rubro === "ingresos") nota.texto.push("Ingresos reconocidos conforme a la NIIF 15, en el momento en que se transfiere el control de los bienes o servicios al cliente.");
    if (l.rubro === "impuestoRenta") {
      const tasa = p => (p.utilidadAntesDeImpuesto ? Math.round(p.impuesto / p.utilidadAntesDeImpuesto * 10000) / 100 : null);
      nota.texto.push(`Tasa efectiva: ${tasa(eri.actual) == null ? "n/a" : tasa(eri.actual) + " %"} (período anterior: ${tasa(eri.anterior) == null ? "n/a" : tasa(eri.anterior) + " %"}). ${txt("conciliación fiscal", f.conciliacion_fiscal)}`);
    }
    notas.push(nota); l.nota = n++;
  }
  // revelaciones obligatorias que no salen de la contabilidad: quedan como notas con el texto base y lo que falta
  notas.push({ numero: n++, titulo: "Gestión de riesgos financieros (NIIF 7)", texto: [
    `Riesgo de crédito: la exposición máxima corresponde al valor en libros del efectivo (₡${esf.actual.activoCorriente ? Math.round(sumaRubro(filas, "efectivo", "montoActual")).toLocaleString("es-CR") : 0}) y de las cuentas por cobrar (₡${Math.round(sumaRubro(filas, "cxcComerciales", "montoActual") + sumaRubro(filas, "cxcRelacionadas", "montoActual") + sumaRubro(filas, "otrasCxc", "montoActual")).toLocaleString("es-CR")}). El efectivo se mantiene en entidades financieras supervisadas por la SUGEF.`,
    `Riesgo de liquidez: al ${fechaLarga(colA)} los activos corrientes suman ₡${Math.round(esf.actual.activoCorriente).toLocaleString("es-CR")} frente a pasivos corrientes de ₡${Math.round(esf.actual.pasivoCorriente).toLocaleString("es-CR")} (razón corriente ${esf.actual.pasivoCorriente ? (Math.round(esf.actual.activoCorriente / esf.actual.pasivoCorriente * 100) / 100).toLocaleString("es-CR") : "n/a"}). [por completar: vencimientos contractuales de los pasivos financieros]`,
    "Riesgo de mercado: la entidad está expuesta al riesgo de tipo de cambio por sus saldos en dólares y al riesgo de tasa de interés por sus obligaciones a tasa variable. [por completar: posición neta en moneda extranjera y sensibilidad]",
    `Gestión de capital: la administración gestiona el capital para asegurar la continuidad del negocio; el patrimonio al cierre es de ₡${Math.round(esf.actual.patrimonio).toLocaleString("es-CR")} y el índice de endeudamiento (pasivo / patrimonio) es ${esf.actual.patrimonio ? (Math.round(esf.actual.pasivo / esf.actual.patrimonio * 100) / 100).toLocaleString("es-CR") : "n/a"}.` ] });
  notas.push({ numero: n++, titulo: "Provisiones, pasivos contingentes y activos contingentes (NIC 37)", texto: [txt("provisiones y contingencias (litigios, garantías, reclamos)", f.contingencias)] });
  notas.push({ numero: n++, titulo: "Hechos posteriores al período sobre el que se informa (NIC 10)", texto: [txt("hechos posteriores entre el cierre y la fecha de autorización", f.hechos_posteriores)] });
  notas.push({ numero: n++, titulo: "Aprobación de los estados financieros", texto: [`Estos estados financieros fueron autorizados para su emisión por la administración de la entidad el ${txt("fecha de autorización", f.fecha_autorizacion)}.`] });
  return { notas, pendientes: [...new Set(pendiente)] };
}

// --- Fase 5: controles 1–10 y checklist --------------------------------------------------------------------
export function controlesDeIntegridad({ base, estados, notas, extras = {} }) {
  const { esf, eri, ecp, efe } = estados;
  const dif = (a, b) => Math.round(a) - Math.round(b);
  const controles = [];
  const ctl = (numero, nombre, pruebas) => { const malas = pruebas.filter(p => p.diferencia !== 0); controles.push({ numero, nombre, estado: malas.length ? "ERROR" : "OK", pruebas }); };
  ctl(1, "Ecuación contable: Activos = Pasivos + Patrimonio", [
    ...["actual", "anterior"].map(k => ({ prueba: `Activo = pasivo + patrimonio (${k})`, diferencia: dif(esf[k].activo, esf[k].pasivoYPatrimonio) })),
    ...[["saldoCorte", "corte"], ["saldoComparativo", "comparativo"]].map(([c, e]) => ({ prueba: `La base maestra suma cero al ${e} (débitos = créditos, todo clasificado)`, diferencia: Math.round(base.filas.reduce((t, f) => t + (f[c] || 0), 0)) }))]);
  ctl(2, "Utilidad neta del ERI = resultado del período en el ESF = resultado en el ECP", ["actual", "anterior"].flatMap((k, i) => {
    const enEsf = esf.secciones.find(s => s.id === "patrimonio").lineas.find(l => l.rubro === "resultadoDelPeriodo")[k];
    return [{ prueba: `ERI vs ESF (${k})`, diferencia: dif(eri[k].utilidadNeta, enEsf) }, { prueba: `ERI vs ECP (${k})`, diferencia: dif(eri[k].utilidadNeta, ecp.periodos[i === 0 ? 1 : 0].total.resultado) }]; }));
  ctl(3, "Flujo de efectivo: inicial + variación = final, y final = efectivo del ESF", efe.periodos.flatMap(p => [
    { prueba: `Inicial + variación = final (${p.id})`, diferencia: dif(p.efectivoInicial + p.variacionNeta, p.efectivoFinal) },
    { prueba: `Efectivo final del flujo = ESF (${p.id})`, diferencia: dif(p.efectivoFinal, esf.secciones.find(s => s.id === "activoCorriente").lineas.find(l => l.rubro === "efectivo")?.[p.id] || 0) },
    { prueba: `Sin partidas sin clasificar en el flujo (${p.id})`, diferencia: Math.round(p.otrasPartidas) }]));
  const notaDe = num => notas.notas.find(x => x.numero === num);
  const sumaTabla = (t, k) => (t || []).reduce((s, f) => s + (f[k] || 0), 0);
  ctl(4, "Cada saldo del ESF = saldo revelado en su nota", esf.secciones.flatMap(s => s.lineas.filter(l => l.nota && l.rubro !== "resultadoDelPeriodo" && l.rubro !== "depreciacionAcumulada").flatMap(l => {
    const nt = notaDe(l.nota); const extra = l.rubro === "ppe" ? 0 : 0;
    return ["actual", "anterior"].map(k => ({ prueba: `${l.nombre} (${k}) vs nota ${l.nota}`, diferencia: dif(l[k], sumaTabla(nt?.tabla, k) + extra) })); })));
  ctl(5, "Cada saldo del ERI = saldo revelado en su nota", eri.secciones.flatMap(s => s.lineas.filter(l => l.nota).flatMap(l => { const nt = notaDe(l.nota); return ["actual", "anterior"].map(k => ({ prueba: `${l.nombre} (${k}) vs nota ${l.nota}`, diferencia: dif(l[k], sumaTabla(nt?.tabla, k)) })); })));
  ctl(6, "Patrimonio inicial + movimientos + resultado = patrimonio final (ECP) y = patrimonio del ESF", ecp.periodos.flatMap(p => [
    { prueba: `Inicial + traslado + otros movimientos + resultado = final (${p.id})`, diferencia: dif(p.total.inicial + p.total.traslado + p.total.otros + p.total.resultado, p.total.final) },
    { prueba: `El traslado no crea ni destruye patrimonio (${p.id})`, diferencia: Math.round(p.total.traslado) },
    { prueba: `Final del ECP = patrimonio del ESF (${p.id})`, diferencia: dif(p.total.final, esf[p.id].patrimonio) },
    ...(p.id === "actual" ? [{ prueba: "Inicial del ECP = patrimonio del ESF comparativo", diferencia: dif(p.total.inicial, esf.anterior.patrimonio) }] : [])]));
  const ppe = extras.ppe;
  ctl(7, "Propiedad, planta y equipo: inicial + adiciones + revaluaciones − bajas − depreciación = final", ppe ? ppe.periodos.map(p => ({ prueba: `Movimiento de PPE neto (${p.id})`, diferencia: dif(p.inicial + p.adiciones + p.revaluaciones - p.bajas - p.depreciacion, p.final) })) : [{ prueba: "Sin cuadro de movimientos de PPE", diferencia: 0, nota: "no aplica: la entidad no tiene PPE o no se armó el cuadro" }]);
  const pr = extras.prestamos;
  ctl(8, "Préstamos: inicial + nuevos − pagos = final", pr ? pr.periodos.map(p => ({ prueba: `Movimiento de préstamos (${p.id})`, diferencia: dif(p.inicial + p.nuevos - p.pagos, p.final) })) : [{ prueba: "Sin obligaciones financieras", diferencia: 0, nota: "no aplica" }]);
  // referencias: todas las notas referidas existen, numeración corrida y sin duplicados; toda nota por rubro está referida
  const numeros = notas.notas.map(x => x.numero), referidas = new Set([...esf.secciones, ...eri.secciones].flatMap(s => s.lineas.map(l => l.nota).filter(Boolean)));
  const pruebasRef = [
    { prueba: "Numeración corrida sin omisiones", diferencia: numeros.every((x, i) => x === i + 1) ? 0 : 1 },
    { prueba: "Sin numeración duplicada", diferencia: new Set(numeros).size === numeros.length ? 0 : 1 },
    { prueba: "Toda referencia apunta a una nota existente", diferencia: [...referidas].every(x => numeros.includes(x)) ? 0 : 1 },
    { prueba: "Sin notas de rubro huérfanas", diferencia: notas.notas.filter(x => x.tabla && !referidas.has(x.numero)).length } ];
  ctl(9, "Referencias cruzadas de notas", pruebasRef);
  const sub = [];
  for (const k of ["actual", "anterior"]) {
    for (const s of esf.secciones) sub.push({ prueba: `ESF ${s.nombre} (${k})`, diferencia: dif(s.lineas.reduce((t, l) => t + l[k], 0), s[k]) });
    sub.push({ prueba: `ESF total activo (${k})`, diferencia: dif(esf[k].activoCorriente + esf[k].activoNoCorriente, esf[k].activo) });
    sub.push({ prueba: `ERI utilidad neta (${k})`, diferencia: dif(eri[k].ingresos - eri[k].costos - eri[k].gastosOperativos + eri[k].otrosResultados + eri[k].resultadoFinanciero - eri[k].impuesto, eri[k].utilidadNeta) });
  }
  for (const p of efe.periodos) sub.push({ prueba: `EFE operación (${p.id})`, diferencia: dif(p.utilidadNeta + p.impuestoGasto + p.interesesGasto + p.depreciacion + p.capitalTrabajo.reduce((t, l) => t + l.monto, 0) - p.interesesPagados - p.impuestoPagado, p.operacion) });
  ctl(10, "Subtotales y totales", sub);
  const redondeo = { estado: base.ajustesRedondeo.every(a => Math.abs(a.residuo) <= 1) ? "OK" : "ERROR", ajustes: base.ajustesRedondeo };
  const criticas = base.observaciones.filter(o => o.nivel === "critico");
  const checklist = [
    ["Ecuación contable", controles[0].estado], ["Estado de Resultados vs Patrimonio", controles[1].estado], ["Flujo de efectivo", controles[2].estado],
    ["Notas vs Estados", controles[3].estado === "OK" && controles[4].estado === "OK" ? "OK" : "ERROR"], ["Referencias cruzadas", controles[8].estado],
    ["PPE", controles[6].estado], ["Préstamos", controles[7].estado], ["Impuesto sobre la renta", eri.actual.impuesto || eri.anterior.impuesto ? (notas.pendientes.includes("conciliación fiscal") ? "PENDIENTE" : "OK") : "OK"],
    ["Redondeos", redondeo.estado], ["Cumplimiento NIIF", notas.pendientes.length ? "PENDIENTE" : "OK"], ["Datos fuente", criticas.length ? "ERROR" : "OK"]
  ].map(([control, estado]) => ({ control, estado }));
  const definitivo = !checklist.some(c => c.estado === "ERROR");   // sin ERROR se puede emitir; PENDIENTE = falta texto de la administración
  const completo = checklist.every(c => c.estado === "OK");
  return { controles, redondeo, checklist, definitivo, completo, pendientes: notas.pendientes };
}

// --- Paquete completo ---------------------------------------------------------------------------------------
export function prepararPaquete({ compania, companiaId, corte, comparativo = null, cuentas, saldos, movimientos, ficha = null, extras = {} }) {
  const periodos = periodosDe(corte, comparativo);
  const base = baseMaestra({ cuentas, saldos, movimientos, ficha });
  const estados = estadosFinancieros(base, periodos);
  const ppe = movimientosPPE(base), prestamos = movimientosPrestamos(base);
  const notas = notasFinancieras({ base, estados, ficha, periodos, extras: { ...extras, ppe, prestamos } });
  const controles = controlesDeIntegridad({ base, estados, notas, extras: { ppe, prestamos } });
  const resumen = {
    activo: estados.esf.actual.activo, pasivo: estados.esf.actual.pasivo, patrimonio: estados.esf.actual.patrimonio, ingresos: estados.eri.actual.ingresos, utilidadNeta: estados.eri.actual.utilidadNeta,
    efectivo: estados.efe.periodos[1].efectivoFinal, flujoOperacion: estados.efe.periodos[1].operacion,
    razonCorriente: estados.esf.actual.pasivoCorriente ? Math.round(estados.esf.actual.activoCorriente / estados.esf.actual.pasivoCorriente * 100) / 100 : null,
    endeudamiento: estados.esf.actual.patrimonio ? Math.round(estados.esf.actual.pasivo / estados.esf.actual.patrimonio * 100) / 100 : null,
    margenNeto: estados.eri.actual.ingresos ? Math.round(estados.eri.actual.utilidadNeta / estados.eri.actual.ingresos * 10000) / 100 : null
  };
  return { version: 1, compania, companiaId, periodos, ficha: ficha || null, base, estados, ppe, prestamos, notas, controles, resumen, generado: new Date().toISOString() };
}

// Cuadro de movimientos de PPE (al costo) por periodo: inicial, adiciones (débitos), revaluaciones (débitos en
// cuentas de revaluación), bajas (créditos) y depreciación del periodo (créditos a la depreciación acumulada).
export function movimientosPPE(base) {
  const costo = base.filas.filter(f => f.rubro === "ppe"), dep = base.filas.filter(f => f.rubro === "depreciacionAcumulada");
  if (!costo.length && !dep.length) return null;
  const periodos = [];
  for (const [id, ini, fin, deb, cred] of [["anterior", "montoInicio", "montoAnterior", "debitosAnterior", "creditosAnterior"], ["actual", "montoAnterior", "montoActual", "debitosActual", "creditosActual"]]) {
    const inicial = costo.reduce((t, f) => t + f[ini], 0) + dep.reduce((t, f) => t + f[ini], 0);
    const adiciones = costo.filter(f => !/revalu/i.test(f.nombre)).reduce((t, f) => t + f[deb], 0), revaluaciones = costo.filter(f => /revalu/i.test(f.nombre)).reduce((t, f) => t + f[deb], 0);
    const bajas = costo.reduce((t, f) => t + f[cred], 0) - dep.reduce((t, f) => t + f[deb], 0);   // la depreciación dada de baja reduce la baja neta
    const depreciacion = dep.reduce((t, f) => t + f[cred], 0);
    const final = costo.reduce((t, f) => t + f[fin], 0) + dep.reduce((t, f) => t + f[fin], 0);
    periodos.push({ id, inicial, adiciones, revaluaciones, bajas, depreciacion, final, costoFinal: costo.reduce((t, f) => t + f[fin], 0), depreciacionAcumuladaFinal: -dep.reduce((t, f) => t + f[fin], 0) });
  }
  return { periodos };
}
// Préstamos (obligaciones financieras corrientes y no corrientes, y arrendamientos): inicial + nuevos − pagos = final.
export function movimientosPrestamos(base) {
  const ctas = base.filas.filter(f => ["obligacionesCorrientes", "obligacionesNoCorrientes", "arrendamientosCorrientes", "arrendamientosNoCorrientes", "porcionCorrienteLP"].includes(f.rubro));
  if (!ctas.length) return null;
  const periodos = [];
  for (const [id, ini, fin, deb, cred] of [["anterior", "montoInicio", "montoAnterior", "debitosAnterior", "creditosAnterior"], ["actual", "montoAnterior", "montoActual", "debitosActual", "creditosActual"]]) {
    periodos.push({ id, inicial: ctas.reduce((t, f) => t + f[ini], 0), nuevos: ctas.reduce((t, f) => t + f[cred], 0), pagos: ctas.reduce((t, f) => t + f[deb], 0), final: ctas.reduce((t, f) => t + f[fin], 0),
      detalle: ctas.filter(f => f[ini] || f[fin] || f[deb] || f[cred]).map(f => ({ codigo: f.codigo, nombre: f.nombre, inicial: f[ini], nuevos: f[cred], pagos: f[deb], final: f[fin] })) });
  }
  return { periodos };
}
