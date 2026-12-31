// Declaraciones de Hacienda (TRIBU-CR), parte pura: los formularios, las tarifas de IVA, cómo se
// arma el «paquete» de una declaración a partir de lo agregado en Odoo, y el juez de reglas.
//
// Un paquete es lo que una persona (o el plugin) copia al portal: casilla por casilla, con su
// rastro (de qué impuestos y cuántos documentos sale cada cifra). Las casillas son nuestras; la
// correspondencia con las pantallas del portal vive en el plugin y se ajusta en la primera
// declaración real. Nada aquí toca Odoo ni la base.
import { sumarMeses } from "./meses.js";

export const r2 = x => Math.round((Number(x) || 0) * 100) / 100;
export const FORMULARIOS = {
  150: { nombre: "IVA (formulario 150)", periodicidad: "mensual", vence: "los primeros 15 días del mes siguiente" },
  // Renta anual: el formulario depende del tipo de contribuyente (Error 65 del log del 27-dic) — ver formularioRenta().
  101: { nombre: "Renta de personas físicas (formulario 101)", periodicidad: "anual", vence: "15 de marzo del año siguiente (confirmar en el calendario de Hacienda)" },
  102: { nombre: "Renta de sociedades (formulario 102)", periodicidad: "anual", vence: "15 de marzo del año siguiente (confirmar en el calendario de Hacienda)" },
  103: { nombre: "Renta de personas públicas (formulario 103)", periodicidad: "anual", vence: "confirmar en el calendario de Hacienda" },
  270: { nombre: "Informativa de compras sin comprobante (270)", periodicidad: "mensual desde 2027 (2026 se puede presentar junta en enero 2027)", vence: "los primeros 25 días del mes siguiente" }
};

// Tarifas de IVA de Hacienda (CodigoTarifaIVA, comprobantes 4.4). «derecho» = la venta da derecho a crédito.
export const TARIFAS = {
  "01": { id: "0cd", tasa: 0, etiqueta: "0% con derecho a crédito (art. 32)", derecho: true },
  "02": { id: "1", tasa: 1, etiqueta: "Reducida 1%", derecho: true },
  "03": { id: "2", tasa: 2, etiqueta: "Reducida 2%", derecho: true },
  "04": { id: "4", tasa: 4, etiqueta: "Reducida 4%", derecho: true },
  "05": { id: "0cd", tasa: 0, etiqueta: "Transitorio 0%", derecho: true },
  "06": { id: "t4", tasa: 4, etiqueta: "Transitorio 4%", derecho: true },
  "07": { id: "t8", tasa: 8, etiqueta: "Transitorio 8%", derecho: true },
  "08": { id: "13", tasa: 13, etiqueta: "General 13%", derecho: true },
  "09": { id: "05", tasa: 0.5, etiqueta: "Reducida 0,5%", derecho: true },
  "10": { id: "ex", tasa: 0, etiqueta: "Exenta", derecho: false },
  "11": { id: "0sd", tasa: 0, etiqueta: "0% sin derecho a crédito", derecho: false }
};
const ORDEN_TARIFAS = ["13", "4", "2", "1", "05", "t4", "t8", "0cd", "ex", "0sd"];
const POR_ID = Object.fromEntries(Object.values(TARIFAS).map(t => [t.id, t]));
const POR_TASA = { 13: "13", 4: "4", 2: "2", 1: "1", 0.5: "05", 8: "t8" };

// Un impuesto de Odoo → tarifa de Hacienda. La localización de TecnoDEM guarda el código de tarifa
// en tax_rate_code (01–11; «00» = sin código) y el tipo de impuesto en code (01 IVA, 07 IVA cálculo
// especial, 08 IVA régimen de bienes usados; 02 selectivo, 04 bebidas, 12 cemento, 99 otros: no son IVA
// y quedan fuera del 150). Sin código: por «código NN» o «tarifa NN» en el nombre, y si no, por el
// porcentaje. Devuelve null cuando no se reconoce.
const NO_IVA = { "02": "selectivo de consumo", "04": "bebidas alcohólicas", "12": "específico al cemento", "99": "otros" };
export function clasificarImpuesto({ name = "", amount = null, amount_type = "percent", type_tax_use = "", tax_rate_code = null, code = null } = {}) {
  const n = String(name || "");
  if (code && NO_IVA[code]) return { excluido: NO_IVA[code] };
  const noAcreditable = /no acreditable|sin derecho a cr[eé]dito|gasto/i.test(n) && type_tax_use === "purchase";
  let t = tax_rate_code && TARIFAS[tax_rate_code] ? TARIFAS[tax_rate_code] : null;
  const m = n.match(/(?:c[oó]d(?:igo)?\.?|tarifa)\s*(\d{1,2})\b/i);
  if (!t && m && TARIFAS[m[1].padStart(2, "0")]) t = TARIFAS[m[1].padStart(2, "0")];
  if (!t && /exent/i.test(n)) t = TARIFAS["10"];
  if (!t && /no sujet/i.test(n)) t = TARIFAS["11"];
  if (!t && amount_type === "percent" && amount != null) {
    const id = POR_TASA[Number(amount)];
    if (id) t = POR_ID[id];
    else if (Number(amount) === 0) t = TARIFAS["01"];
  }
  if (!t) return null;
  const autorepercusion = type_tax_use === "purchase" && /auto ?re ?percu|servicios? (del |en el )?exterior|importaci[oó]n de servicios|proveedor (del )?exterior/i.test(n);
  return { tarifa: t.id, tasa: t.tasa, etiqueta: t.etiqueta, derecho: t.derecho, noAcreditable, uso: type_tax_use, especial: code === "07" || code === "08" ? (code === "07" ? "cálculo especial" : "bienes usados") : null, exentoComo01: t.id === "0cd" && /exent/i.test(n), autorepercusion };
}

// --- El crédito como lo calcula el portal ---
// En TRIBU-CR se digitan las compras BRUTAS por tarifa y el portal reparte el crédito solo: con la
// proporción de ventas del año anterior (compras «no identificadas», que es como declara la firma) y,
// en cada cruce compra × venta, la menor de las dos tarifas; a ventas con derecho pleno (exportaciones,
// exoneradas con derecho) va la tarifa de la compra, y a ventas sin derecho no va crédito. Por eso el
// «factor» de un cliente puede ser una prorrata (vende con y sin derecho) o una tarifa reducida (vende
// solo al 2 %: crédito 2/13 de sus compras al 13 %). La Oficina lo calcula igual, pero SOLO para
// controlar lo que diga el portal: nunca se digita un crédito ya rebajado.
//
// distribucion: { anio, total, partes: [{ tipo: "tarifa"|"pleno"|"sin", tasa, monto, share }] } con share en 0–1.
// ventasSinIva: la ficha del cliente puede decir si sus ventas exentas (ex), no sujetas (0sd) o al 0 % (0cd)
// dan derecho a crédito («con») o no («sin»); sin ficha vale lo que dice la tarifa de Hacienda.
// Errores 32–33: la clase de una tarifa sin IVA elegida por el contador en la ficha (por proveedor o cliente):
// «ex» exenta, «0sd» no sujeta / sin derecho, «0cd» con derecho pleno (art. 32), «exo» exoneración propia (compras).
export const SIN_IVA = { ex: "ex", exenta: "ex", exento: "ex", "0sd": "0sd", "no-sujeta": "0sd", nosujeta: "0sd", "sin-derecho": "0sd", "0cd": "0cd", "con-derecho": "0cd", exportacion: "0cd", exo: "exo", exonerada: "exo", exonerado: "exo" };
export function claseSinIva(valor, uso) {
  const id = SIN_IVA[String(valor || "").toLowerCase().trim()]; if (!id) return null;
  if (id === "exo") return uso === "purchase" ? { tarifa: "exo", tasa: 0, etiqueta: "Compras autorizadas sin impuesto (exoneración propia)", derecho: true, noAcreditable: false, uso, exonerado: true } : { tarifa: "ex", tasa: 0, etiqueta: TARIFAS["10"].etiqueta, derecho: false, noAcreditable: false, uso };
  const t = POR_ID[id]; return { tarifa: t.id, tasa: 0, etiqueta: t.etiqueta, derecho: t.derecho, noAcreditable: false, uso };
}
export const derechoDe = (tarifa, ventasSinIva = {}) => (ventasSinIva && ventasSinIva[tarifa] ? ventasSinIva[tarifa] === "con" : Boolean(POR_ID[tarifa]?.derecho));
export function distribucionDeVentas(agregados, anio = null, ventasSinIva = {}) {
  const partes = new Map();
  for (const a of agregados.filter(a => a.uso === "sale")) {
    const base = Number(a.base) || 0, exo = Number(a.exoBase) || 0;
    const t = POR_ID[a.tarifa]; if (!t) continue;
    const gravada = base - exo;
    const k = t.tasa > 0 ? `tarifa|${t.tasa}` : derechoDe(a.tarifa, ventasSinIva) ? "pleno|0" : "sin|0";
    const x = partes.get(k) || { tipo: k.split("|")[0], tasa: t.tasa, monto: 0 }; x.monto += gravada; partes.set(k, x);
    if (exo) { const p = partes.get("pleno|0") || { tipo: "pleno", tasa: 0, monto: 0 }; p.monto += exo; partes.set("pleno|0", p); }   // exoneradas: con derecho pleno
  }
  const lista = [...partes.values()].filter(x => x.monto > 0);
  const total = r2(lista.reduce((t, x) => t + x.monto, 0));
  return { anio, total, partes: lista.map(x => ({ ...x, monto: r2(x.monto), share: total > 0 ? x.monto / total : 0 })) };
}
// Error 34: las ventas del año anterior que el contador dicta en la ficha (cuando no están completas en Odoo):
// { anio, porTarifa: { "13": …, "4": …, "2": …, "1": …, "05": …, "0cd": …, "ex": …, "0sd": … } } → la misma distribución.
export function distribucionDeFicha(vaa, ventasSinIva = {}) {
  if (!vaa || !vaa.porTarifa || typeof vaa.porTarifa !== "object") return null;
  const agregados = Object.entries(vaa.porTarifa).filter(([t, m]) => POR_ID[t] && Number(m) > 0).map(([t, m]) => ({ uso: "sale", tarifa: t, base: Number(m), exoBase: 0 }));
  const d = distribucionDeVentas(agregados, vaa.anio || null, ventasSinIva);
  return d.total > 0 ? { ...d, fuente: "ficha" } : null;
}
// Tarifa de crédito que el portal aplica a una compra de tasa `t` según la distribución de ventas (en %).
export function tarifaAplicada(t, distribucion) {
  if (!distribucion || !distribucion.total) return t;        // sin ventas conocidas: la tarifa de la compra (la Oficina lo avisa aparte)
  let r = 0;
  for (const p of distribucion.partes) r += p.share * (p.tipo === "sin" ? 0 : p.tipo === "pleno" ? t : Math.min(t, p.tasa));
  return r2(r);
}
// Qué clase de factor tiene el cliente: 100 % (solo ventas gravadas con derecho), prorrata (hay ventas
// sin derecho) o tarifa reducida (vende a tarifas menores que las de sus compras).
export function tipoDeFactor(distribucion, tasaCompra = 13) {
  if (!distribucion || !distribucion.total) return "sin-ventas";
  const sin = distribucion.partes.some(p => p.tipo === "sin"), reducida = distribucion.partes.some(p => p.tipo === "tarifa" && p.tasa < tasaCompra);
  return sin && reducida ? "prorrata y tarifa reducida" : sin ? "prorrata" : reducida ? "tarifa reducida" : "pleno";
}

// La ficha de IVA (fila de la base) en la forma que usa el paquete.
export const fichaParaPaquete = f => (f ? { nombreOvi: f.nombre_ovi || null, fuente: f.fuente || "odoo", factor: f.factor ?? null, factorTipo: f.factor_tipo || null, factorAnio: f.factor_anio || null, ventasSinIva: f.ventas_sin_iva || {}, particularidades: f.particularidades || {}, saldoFavor: Number(f.saldo_favor) || 0, saldoConfirmadoEn: f.saldo_confirmado_en || null, saldoFuente: f.saldo_fuente || null } : null);

// Arma el paquete del formulario 150 de una compañía y un mes.
// agregados: [{ impuestoId, nombre, tarifa, tasa, derecho, noAcreditable, uso: sale|purchase, base, impuesto, documentos,
//               exoBase, exoImpuesto, documentosExonerados }]  (lo exonerado es opcional)
// extra: { saldoAFavorAnterior, proporcion (0–100: factor fijado a mano; null = se calcula como el portal), distribucion (ventas del año anterior,
//          distribucionDeVentas), ficha (la ficha de IVA del cliente), anterior: {debito, credito} del mes previo, borradores, rechazadosHacienda,
//          comprasSinAceptar, sinClasificar: [nombres] }
// Las casillas van en colones enteros, como las pide el portal; el rastro conserva los centavos.
// Una venta a un cliente exonerado (zona franca, art. 8) lleva el impuesto de su tarifa pero no se cobra:
// Odoo (TecnoDEM) lo revierte con una línea de exoneración. Aquí esa base sale de la tarifa y va a su
// propia casilla (ventas autorizadas sin impuesto), para que base × tasa siga cuadrando con el débito.
const entero = x => Math.round(Number(x) || 0);
export function paquete150({ compania, companiaId, periodo, agregados = [], extra = {} }) {
  const casillas = [];
  const c = (id, seccion, etiqueta, monto, rastro = [], atributos = {}) => { const m = atributos.porcentaje ? r2(monto) : entero(monto); casillas.push({ id, seccion, etiqueta, monto: m, rastro, ...atributos }); return m; };
  const de = (uso, tarifa) => agregados.filter(a => a.uso === uso && a.tarifa === tarifa);
  const suma = (xs, k) => r2(xs.reduce((t, a) => t + (Number(a[k]) || 0), 0));
  const gravada = xs => r2(suma(xs, "base") - suma(xs, "exoBase"));
  const rastro = xs => xs.map(a => ({ impuestoId: a.impuestoId, impuesto: a.nombre, base: r2(a.base), impuesto_monto: r2(a.impuesto), documentos: a.documentos || 0, ...(a.exoBase ? { exonerado: r2(a.exoBase), iva_exonerado: r2(a.exoImpuesto), documentos_exonerados: a.documentosExonerados || 0 } : {}) }));
  const rastroExo = xs => xs.filter(a => a.exoBase).map(a => ({ impuestoId: a.impuestoId, impuesto: a.nombre, tarifa: a.tarifa, base: r2(a.exoBase), impuesto_monto: r2(a.exoImpuesto), documentos: a.documentosExonerados || 0 }));

  // Ventas: base gravada e IVA por tarifa; lo exonerado aparte
  const vsi = extra.ficha?.ventasSinIva || {};
  let ventasTotal = 0, debito = 0, ventasConDerecho = 0;
  for (const t of ORDEN_TARIFAS) {
    const xs = de("sale", t); if (!xs.length && !["13", "ex", "0sd"].includes(t)) continue;
    const derecho = derechoDe(t, vsi);
    const base = c(`v${t}`, "ventas", `Ventas ${POR_ID[t].etiqueta}${POR_ID[t].tasa === 0 ? (derecho ? " (con derecho a crédito pleno)" : " (sin derecho a crédito)") : ""}`, gravada(xs), rastro(xs), { tarifa: t, tasa: POR_ID[t].tasa, derecho, ...(vsi[t] ? { segunFicha: true } : {}) });
    ventasTotal += base; if (derecho) ventasConDerecho += base;
    if (POR_ID[t].tasa > 0) debito += c(`d${t}`, "debito", `IVA cobrado ${POR_ID[t].etiqueta}`, suma(xs, "impuesto"), rastro(xs), { tarifa: t, tasa: POR_ID[t].tasa, base });
  }
  const ventasExo = agregados.filter(a => a.uso === "sale" && a.exoBase);
  if (ventasExo.length) {
    const vexo = c("vexo", "ventas", "Ventas autorizadas sin impuesto (clientes exonerados)", suma(ventasExo, "exoBase"), rastroExo(ventasExo), { exonerado: true });
    ventasTotal += vexo; ventasConDerecho += vexo;        // dan derecho a crédito (art. 32)
    c("dexo", "debito", "IVA no cobrado por exoneración (informativo, no suma al débito)", suma(ventasExo, "exoImpuesto"), rastroExo(ventasExo), { exonerado: true, informativo: true });
  }
  c("vtot", "ventas", "Total de ventas", ventasTotal, [], { total: true });
  c("dtot", "debito", "Total IVA cobrado (débito fiscal)", debito, [], { total: true });

  // Compras: base gravada e IVA soportado por tarifa; el no acreditable y lo exonerado aparte
  let comprasTotal = 0, soportado = 0, noAcreditable = 0;
  for (const t of ORDEN_TARIFAS) {
    const xs = de("purchase", t); if (!xs.length && t !== "13") continue;
    const base = c(`c${t}`, "compras", `Compras ${POR_ID[t].etiqueta}`, gravada(xs), rastro(xs), { tarifa: t, tasa: POR_ID[t].tasa });
    comprasTotal += base;
    if (POR_ID[t].tasa > 0) {
      const acred = xs.filter(a => !a.noAcreditable), noAcred = xs.filter(a => a.noAcreditable);
      soportado += c(`s${t}`, "credito", `IVA pagado ${POR_ID[t].etiqueta}`, suma(acred, "impuesto"), rastro(acred), { tarifa: t, tasa: POR_ID[t].tasa, base: gravada(acred) });
      noAcreditable += suma(noAcred, "impuesto");
    }
  }
  const comprasExo = agregados.filter(a => a.uso === "purchase" && a.exoBase);
  if (comprasExo.length) comprasTotal += c("cexo", "compras", "Compras autorizadas sin impuesto (exoneración propia)", suma(comprasExo, "exoBase"), rastroExo(comprasExo), { exonerado: true });
  c("ctot", "compras", "Total de compras", comprasTotal, [], { total: true });
  c("stot", "credito", "Total IVA pagado", soportado, [], { total: true });
  c("sna", "credito", "IVA no acreditable (impuestos marcados así)", noAcreditable, rastro(agregados.filter(a => a.uso === "purchase" && a.noAcreditable)));
  // Débito por autorepercusión (servicios del exterior, con FEC): lo suma el portal al impuesto
  const arepXs = agregados.filter(a => a.uso === "purchase" && a.autorepercusion);
  const arep = arepXs.length ? c("arep", "determinacion", "Débito por auto repercusión del impuesto (servicios del exterior)", suma(arepXs, "impuesto"), rastro(arepXs)) : 0;

  // El crédito como lo calcula el portal: compras brutas por tarifa × la tarifa que el portal aplica
  // según las ventas del año anterior (o del periodo, si no hay año anterior). Un factor fijado a
  // mano (extra.proporcion o la ficha) sustituye ese cálculo. Todo esto es CONTROL: el portal lo hace
  // solo y la Oficina compara; el crédito rebajado nunca se digita.
  const propDelMes = ventasTotal > 0 ? r2(ventasConDerecho / ventasTotal * 100) : 100;
  const dist = extra.distribucion && extra.distribucion.total ? extra.distribucion : distribucionDeVentas(agregados, null, vsi);
  const fuenteDist = extra.distribucion && extra.distribucion.total ? `ventas de ${extra.distribucion.anio}${extra.distribucion.fuente === "ficha" ? " (ficha del cliente)" : extra.distribucion.fuente === "asientos" ? " (registradas por asiento)" : ""}` : ventasTotal > 0 ? "ventas del periodo (sin año anterior)" : extra.ventasConocidasSinTarifa ? "pendiente de definir: hay ventas registradas por asiento y no se les puede deducir la tarifa" : "sin ventas conocidas";
  const factorFijo = extra.proporcion != null ? r2(extra.proporcion) : extra.ficha && extra.ficha.factor != null ? r2(extra.ficha.factor) : null;
  // Error 83 (log del 30-dic): con ventas que existen (por asiento) pero sin tarifa conocida, el factor NO es 100 %:
  // queda pendiente y el crédito esperado en cero hasta que una persona lo fije en la ficha o en Ajustes.
  const factorPendiente = factorFijo == null && !(extra.distribucion && extra.distribucion.total) && !(ventasTotal > 0) && Boolean(extra.ventasConocidasSinTarifa);
  let creditoEsperado = 0; const porTarifa = [];
  for (const t of ORDEN_TARIFAS) {
    const xs = de("purchase", t).filter(a => !a.noAcreditable); if (!xs.length || !POR_ID[t].tasa) continue;
    const base = gravada(xs), tasa = POR_ID[t].tasa, aplicada = factorFijo != null ? r2(tasa * factorFijo / 100) : factorPendiente ? 0 : tarifaAplicada(tasa, dist);
    const cr = factorFijo != null ? r2(suma(xs, "impuesto") * factorFijo / 100) : r2(base * aplicada / 100);
    creditoEsperado += cr; porTarifa.push({ tarifa: t, tasa, base, soportado: r2(suma(xs, "impuesto")), tarifaAplicada: aplicada, credito: cr, gastoUtilidades: r2(suma(xs, "impuesto") - cr) });
  }
  // El portal calcula el crédito como base × tarifa; Odoo redondea el IVA línea por línea. Con derecho
  // pleno esa diferencia de céntimos daba 100,01 %: un factor calculado que pase de 100 por menos de
  // medio punto es 100 (un factor fijado a mano no se toca: si pasa de 100, el juez lo frena).
  // Con derecho pleno en todas las tarifas de compra (el portal aplica la tarifa completa), el factor es 100 por
  // definición: la casilla del IVA pagado va en colones enteros y el crédito no, así que en un mes de pocas compras
  // pequeñas el cociente se aleja de 100 (₡1,43 contra ₡1 daba 143 %) sin que haya nada que corregir.
  let factor = soportado > 0 ? r2(creditoEsperado / soportado * 100) : factorFijo ?? 100;
  const plenoEnTodas = porTarifa.length > 0 && porTarifa.every(x => x.tarifaAplicada === x.tasa);
  if (factorFijo == null && (plenoEnTodas || (factor > 100 && factor <= 100.5))) factor = 100;
  if (factorPendiente) factor = 0;
  const tipoFactor = factorFijo != null ? (extra.ficha?.factorTipo || "fijado a mano") : tipoDeFactor(dist);
  c("prop", "credito", "Factor de crédito esperado (%) — lo aplica el portal, solo para control", factor, porTarifa.map(x => ({ impuesto: `compras ${POR_ID[x.tarifa].etiqueta}`, base: x.base, impuesto_monto: x.soportado, tarifa_aplicada: x.tarifaAplicada, credito: x.credito })),
    { porcentaje: true, calculada: propDelMes, confirmada: factorFijo != null, tipo: tipoFactor, fuente: factorFijo != null ? (extra.proporcion != null ? "ajuste de la declaración" : `ficha del cliente (${extra.ficha?.factorAnio || "sin año"})`) : fuenteDist, informativo: true, ...(factorPendiente ? { pendiente: true } : {}) });
  const credito = c("cf", "credito", "Crédito fiscal del periodo (lo calcula el portal; debe coincidir)", creditoEsperado, [], { total: true, esperado: true });
  c("gu", "credito", "Gasto para utilidades (IVA pagado que no se acredita)", soportado - creditoEsperado, [], { total: true, esperado: true, informativo: true });
  const det = r2(debito + arep - credito);
  c("det", "determinacion", "Impuesto determinado (débito − crédito; como lo muestra el portal)", det, [], { total: true });
  c("favorPeriodo", "determinacion", "Saldo a favor del periodo (si el crédito supera al débito)", Math.max(0, -det), [], { total: true, esperado: true });
  // El saldo a favor acumulado NO se digita: la Cuenta Tributaria lo aplica al presentar. Aquí es control.
  const saf = c("saf", "determinacion", "Saldo a favor acumulado en la Cuenta Tributaria (control; no se digita)", extra.saldoAFavorAnterior || 0, [], { fuente: extra.fuenteSaldoAnterior || null, informativo: true });
  const neto = r2(det - saf);
  c("pagar", "determinacion", "Impuesto a pagar esperado (tras compensar el saldo)", Math.max(0, neto), [], { total: true, resultado: true, control: true });
  c("favor", "determinacion", "Saldo a favor que queda para el periodo siguiente", Math.max(0, -neto), [], { total: true, resultado: true, control: true });

  const totales = { ventas: r2(ventasTotal), debito: r2(debito), autorepercusion: r2(arep), compras: r2(comprasTotal), soportado: r2(soportado), noAcreditable: r2(noAcreditable), proporcion: factor, tipoFactor, credito, gastoUtilidades: r2(soportado - credito), saldoAnterior: saf,
    determinado: det, favorPeriodo: Math.max(0, -det), pagar: Math.max(0, neto), favor: Math.max(0, -neto),
    ventasExoneradas: r2(suma(ventasExo, "exoBase")), ivaExonerado: r2(suma(ventasExo, "exoImpuesto")), comprasExoneradas: r2(suma(comprasExo, "exoBase")), documentosVenta: agregados.filter(a => a.uso === "sale").reduce((t, a) => t + (a.documentos || 0), 0),
    documentosCompra: agregados.filter(a => a.uso === "purchase").reduce((t, a) => t + (a.documentos || 0), 0) };
  return { impuesto: "150", formulario: FORMULARIOS[150].nombre, compania, companiaId, periodo, casillas, totales, extra: { ...extra, proporcionCalculada: propDelMes, creditoPorTarifa: porTarifa, distribucionUsada: dist, fuenteDistribucion: fuenteDist } };
}

// Formularios de renta y cuál le toca a cada contribuyente (Error 65). Como en Odoo, sale del tipo de identificación
// del contribuyente (res.partner.type_vat): 01 cédula física, 03 DIMEX y 04 NITE son personas físicas → 101; 02 cédula
// jurídica → 102. La persona pública (103) no se distingue por el tipo de identificación: se fija en la ficha del
// cliente, que manda sobre lo automático. Sin tipo en Odoo se mira el largo de la cédula; si tampoco alcanza, 102 y
// se avisa para que lo confirme el contador.
export const RENTA = ["101", "102", "103"];
export const esRenta = impuesto => RENTA.includes(String(impuesto));
export function formularioRenta({ tipoVat = null, cedula = null, ficha = null } = {}) {
  if (RENTA.includes(String(ficha || ""))) return { impuesto: String(ficha), origen: "ficha", motivo: "fijado en la ficha del cliente" };
  const t = String(tipoVat || "").padStart(2, "0");
  if (tipoVat && ["01", "03", "04"].includes(t)) return { impuesto: "101", origen: "odoo", motivo: `persona física (${ { "01": "cédula física", "03": "DIMEX", "04": "NITE" }[t] } en Odoo)` };
  if (tipoVat && t === "02") return { impuesto: "102", origen: "odoo", motivo: "persona jurídica (cédula jurídica en Odoo)" };
  const d = String(cedula || "").replace(/\D/g, "");
  if (d.length === 9) return { impuesto: "101", origen: "cedula", motivo: "persona física (cédula de 9 dígitos; sin tipo de identificación en Odoo)" };
  if (d.length === 10) return { impuesto: "102", origen: "cedula", motivo: "persona jurídica (cédula de 10 dígitos; sin tipo de identificación en Odoo)" };
  if (d.length === 11 || d.length === 12) return { impuesto: "101", origen: "cedula", motivo: "persona física (DIMEX; sin tipo de identificación en Odoo)" };
  return { impuesto: "102", origen: "supuesto", motivo: "sin tipo de identificación ni cédula en Odoo: se supone sociedad", dudoso: true };
}

// Impuesto de una persona física por tramos de renta neta (Error 70 del log del 30-dic). tramos: [{ hasta, tarifa }] en
// orden, con «hasta» null en el último. Devuelve el impuesto y el detalle tramo por tramo, para que se vea de dónde sale.
export function impuestoPorTramos(rentaNeta, tramos) {
  const renta = Math.max(0, Number(rentaNeta) || 0), detalle = [];
  let desde = 0, impuesto = 0;
  for (const t of tramos || []) {
    const tope = t.hasta == null ? Infinity : Number(t.hasta);
    const base = Math.max(0, Math.min(renta, tope) - desde), imp = r2(base * Number(t.tarifa) / 100);
    if (base > 0 || !detalle.length) detalle.push({ desde, hasta: t.hasta ?? null, tarifa: Number(t.tarifa), base: r2(base), impuesto: imp });
    impuesto += imp; desde = tope;
    if (renta <= tope) break;
  }
  return { impuesto: r2(impuesto), detalle };
}

// Ejercicio fiscal de una compañía respecto del mes de trabajo (Error 75 del log del 30-dic). No todos cierran en
// diciembre: con cierre en setiembre, el ejercicio va de octubre a setiembre. mesCierre: 1–12 (12 por omisión).
// Devuelve desde (primer día), hasta (último día del mes de trabajo: el corte, Error 73), el periodo (año en que
// cierra el ejercicio), el mes en que cierra y si a ese mes el ejercicio todavía va por la mitad.
export function ejercicioFiscal(mes, mesCierre = 12) {
  const m = Math.min(12, Math.max(1, Number(mesCierre) || 12)), [a, mm] = String(mes).split("-").map(Number);
  const anioCierre = mm <= m ? a : a + 1, inicio = m === 12 ? [anioCierre, 1] : [anioCierre - 1, m + 1];
  const dd = n => String(n).padStart(2, "0"), ultimo = new Date(Date.UTC(a, mm, 0)).getUTCDate();
  return { desde: `${inicio[0]}-${dd(inicio[1])}-01`, hasta: `${a}-${dd(mm)}-${dd(ultimo)}`, periodo: String(anioCierre), cierra: `${anioCierre}-${dd(m)}`, mesCierre: m, parcial: mm !== m };
}

// Renta anual (101, 102 o 103), desde los saldos del año por tipo de cuenta de Odoo.
// saldos: [{ tipo (account_type), cuentaId, cuenta, monto }] con monto positivo = ingreso o gasto según su naturaleza.
// extra: { tarifa (%), pagosParciales, retenciones, noDeducibles: [{cuenta, monto}] }
export const paquete102 = datos => paqueteRenta({ ...datos, impuesto: "102" });
export function paqueteRenta({ impuesto = "102", compania, companiaId, periodo, saldos = [], extra = {} }) {
  const imp102 = String(impuesto) === "102";
  const casillas = [];
  const c = (id, seccion, etiqueta, monto, rastro = [], atributos = {}) => { const m = atributos.porcentaje ? r2(monto) : entero(monto); casillas.push({ id, seccion, etiqueta, monto: m, rastro, ...atributos }); return m; };
  const de = tipos => saldos.filter(s => tipos.includes(s.tipo));
  const suma = xs => r2(xs.reduce((t, s) => t + (Number(s.monto) || 0), 0));
  const rastro = xs => xs.filter(s => Math.abs(s.monto) >= 0.005).map(s => ({ cuentaId: s.cuentaId, cuenta: s.cuenta, monto: r2(s.monto) }));
  const ingresos = c("ing", "ingresos", "Ingresos brutos", suma(de(["income"])), rastro(de(["income"])));
  const otros = c("ingo", "ingresos", "Otros ingresos", suma(de(["income_other"])), rastro(de(["income_other"])));
  const costo = c("cv", "costos", "Costo de ventas", suma(de(["expense_direct_cost"])), rastro(de(["expense_direct_cost"])));
  const gastosTodos = de(["expense", "expense_depreciation"]);
  const noDed = extra.noDeducibles || [];
  const gastos = c("gas", "gastos", "Gastos deducibles", suma(gastosTodos) - suma(noDed), rastro(gastosTodos));
  const nd = c("nd", "gastos", "Gastos no deducibles (se suman a la renta)", suma(noDed), rastro(noDed), { porValidar: true });
  const renta = c("rn", "determinacion", "Renta neta (ingresos − costo − gastos deducibles)", ingresos + otros - costo - gastos, [], { total: true });
  // La tarifa del 30 % es de sociedades. A una persona física el impuesto se le calcula por tramos de renta neta, con
  // la tabla del periodo (extra.tramos, de data/referencia/renta-tramos.json): la Oficina la aplica sola (Error 70 del
  // log del 30-dic). Si el contador fija una tarifa en Ajustes, manda esa. Sin tabla del periodo ni tarifa (o persona
  // pública sin tarifa), el impuesto NO se supone: queda pendiente y la declaración no se puede aprobar.
  const tarifaFija = extra.tarifa != null && extra.tarifa !== "" ? Number(extra.tarifa) : null;
  const porTramos = !imp102 && tarifaFija == null && String(impuesto) === "101" && Array.isArray(extra.tramos) && extra.tramos.length ? impuestoPorTramos(renta, extra.tramos) : null;
  const tarifaPendiente = !imp102 && tarifaFija == null && !porTramos;
  const efectiva = porTramos && renta > 0 ? r2(porTramos.impuesto / renta * 100) : 0;
  const tarifa = c("tar", "determinacion", porTramos ? "Tarifa efectiva (%), por tramos" : "Tarifa (%)", porTramos ? efectiva : tarifaFija ?? (imp102 ? 30 : 0), [], { porcentaje: true, porValidar: true,
    nota: imp102 ? "30% general; las PYMES por ingresos brutos tienen tarifas escalonadas: confirmar por compañía."
      : porTramos ? `Calculado con la tabla de tramos de personas físicas de ${extra.tramosPeriodo || periodo}${extra.tramosFuente ? ` (${extra.tramosFuente})` : ""}: ${porTramos.detalle.map(t => `${t.tarifa} % sobre ₡${entero(t.base).toLocaleString("es-CR")}`).join("; ")}. No resta los créditos fiscales por hijos y cónyuge: póngalos en Ajustes si aplican.`
      : String(impuesto) === "101" ? (tarifaFija != null ? "Tarifa fijada por el contador en Ajustes (en vez de la tabla de tramos)." : `Persona física: no está la tabla de tramos del periodo ${extra.tramosPeriodo || periodo}. Agréguela (data/referencia/renta-tramos.json) o ponga en Ajustes la tarifa efectiva; hasta entonces el impuesto queda pendiente y no se puede aprobar.`)
      : tarifaFija != null ? "Tarifa fijada por el contador en Ajustes." : "Persona pública: confirme si está sujeta y con qué tarifa, y póngala en Ajustes (0 si no está sujeta); hasta entonces el impuesto queda pendiente y no se puede aprobar." });
  const bruto = porTramos ? porTramos.impuesto : Math.max(0, renta) * tarifa / 100;
  const cf = imp102 ? 0 : c("cf", "determinacion", "Créditos fiscales (hijos y cónyuge)", Math.min(Number(extra.creditos) || 0, bruto), [], { porValidar: true });
  const imp = c("imp", "determinacion", "Impuesto sobre la renta", bruto - cf, porTramos ? porTramos.detalle.map(t => ({ cuenta: `${t.tarifa} % de ₡${entero(t.desde).toLocaleString("es-CR")} ${t.hasta == null ? "en adelante" : `a ₡${entero(t.hasta).toLocaleString("es-CR")}`}`, monto: t.impuesto })) : [], { total: true });
  const pp = c("pp", "determinacion", "Pagos parciales del periodo", extra.pagosParciales || 0, [], { porValidar: true });
  const ret = c("ret", "determinacion", "Retenciones acreditables", extra.retenciones || 0, [], { porValidar: true });
  const det = r2(imp - pp - ret);
  c("pagar", "determinacion", "Impuesto a pagar", Math.max(0, det), [], { total: true, resultado: true });
  c("favor", "determinacion", "Saldo a favor", Math.max(0, -det), [], { total: true, resultado: true });
  const totales = { ingresos: r2(ingresos + otros), costo, gastos, noDeducibles: nd, renta, tarifa, impuesto: imp, pagosParciales: pp, retenciones: ret, pagar: Math.max(0, det), favor: Math.max(0, -det) };
  return { impuesto: String(impuesto), formulario: FORMULARIOS[impuesto].nombre, compania, companiaId, periodo, casillas, totales, extra: { ...extra, tarifaPendiente: tarifaPendiente || undefined, porTramos: porTramos ? true : undefined }, porValidar: true };
}

// Informativa 270: compras del periodo sin comprobante electrónico, por proveedor.
// compras: [{ partnerId, proveedor, cedula, monto, documentos }]
export function paquete270({ compania, companiaId, periodo, compras = [] }) {
  const filas = compras.map(x => ({ ...x, monto: entero(x.monto) })).sort((a, b) => b.monto - a.monto);
  const total = entero(filas.reduce((t, x) => t + x.monto, 0));
  return { impuesto: "270", formulario: FORMULARIOS[270].nombre, compania, companiaId, periodo, casillas: [{ id: "tot", seccion: "compras", etiqueta: "Total de compras sin comprobante electrónico", monto: total, rastro: [], total: true, resultado: true }],
    filas, totales: { proveedores: filas.length, documentos: filas.reduce((t, x) => t + (x.documentos || 0), 0), total, sinCedula: filas.filter(x => !x.cedula).length } };
}

// --- El juez de reglas: no cambia cifras, marca. Devuelve { semaforo, observaciones } ---
const colones = x => Math.round(Number(x) || 0).toLocaleString("es-CR");
export function juezDeReglas(p) {
  const obs = [];
  const ob = (regla, nivel, texto) => obs.push({ regla, nivel, texto });
  const cas = Object.fromEntries(p.casillas.map(x => [x.id, x]));
  const x = p.extra || {};
  if (p.impuesto === "150") {
    for (const k of Object.keys(cas)) {
      const d = cas[k];
      if (!/^[ds]/.test(k) || d.total || !d.tasa) continue;
      const esperado = r2((d.base || 0) * d.tasa / 100), tol = Math.max(100, esperado * 0.01);
      if (Math.abs(d.monto - esperado) > tol) ob("cuadre", "alto", `${d.etiqueta}: ₡${colones(d.monto)} no cuadra con la base × ${d.tasa}% (≈ ₡${colones(esperado)}).`);
    }
    if ((x.sinClasificar || []).length) ob("tarifa", "critico", `${x.sinClasificar.length} impuestos con movimiento no se reconocen como tarifa de IVA: ${x.sinClasificar.slice(0, 4).join(", ")}. Hay que asignarles tarifa antes de declarar.`);
    if (x.borradores) ob("borradores", "alto", `${x.borradores} documentos del periodo siguen en borrador: no están en estas cifras.`);
    if (x.rechazadosHacienda) ob("hacienda", "critico", `${x.rechazadosHacienda} documentos del periodo rechazados por Hacienda: no deben declararse así.`);
    if (x.comprasSinAceptar) ob("aceptacion", "info", `${x.comprasSinAceptar} facturas de compra del periodo sin mensaje de aceptación en Hacienda (estado «${x.estadosSinAceptar || "-"}»): confirmar con TecnoDEM si el crédito fiscal queda respaldado.`);
    if ((x.exentasComo01 || []).length) ob("exento-01", "alto", `Ventas con impuestos llamados «exento» pero con código de tarifa 01 (0 % con derecho a crédito): ${x.exentasComo01.slice(0, 3).join(", ")}. Si son exentas de verdad (tarifa 10), cambia la proporción de crédito.`);
    if ((x.exoneracionesVencidas || []).length) ob("exoneracion-vencida", "critico", `Documentos del periodo con una exoneración ya vencida: ${x.exoneracionesVencidas.slice(0, 3).join("; ")}. Ese IVA sí se debía cobrar.`);
    if (p.totales.ventasExoneradas) ob("exoneracion", "info", `₡${colones(p.totales.ventasExoneradas)} de ventas a clientes exonerados (IVA no cobrado ₡${colones(p.totales.ivaExonerado)}${(x.exoneraciones || []).length ? `; ${x.exoneraciones.slice(0, 3).join(", ")}` : ""}): van como ventas autorizadas sin impuesto, no en la tarifa.`);
    if (p.totales.comprasExoneradas) ob("exoneracion", "info", `₡${colones(p.totales.comprasExoneradas)} de compras con exoneración propia: sin IVA pagado, no generan crédito.`);
    if ((x.especiales || []).length) ob("especial", "info", `Impuestos de régimen especial en el periodo (${x.especiales.slice(0, 3).join(", ")}): revisar que el formulario los lleve donde corresponde.`);
    if (x.notasSinLigar) ob("notas", "info", `${x.notasSinLigar} notas de crédito del periodo sin ligar a su factura.`);
    if (cas.prop && cas.prop.monto < 100 && !cas.prop.confirmada) ob("prorrata", "alto", `El factor de crédito esperado es ${cas.prop.monto}% (${cas.prop.tipo}, según ${cas.prop.fuente}). El portal lo aplica solo con las ventas del año anterior: confirme que coincida con la ficha del cliente antes de cargar.`);
    if (cas.prop && (cas.prop.monto < 0 || cas.prop.monto > 100)) ob("factor", "critico", `El factor de crédito (${cas.prop.monto}%) está fuera de 0–100 %: hay un error en la ficha o en las ventas del año anterior.`);
    if (x.ficha && x.ficha.factor != null && !x.ficha.factorAnio) ob("factor", "alto", "La ficha del cliente tiene un factor de crédito sin el año de cálculo: anótelo (el factor se recalcula cada diciembre).");
    if (cas.prop && cas.prop.pendiente) ob("factor", "critico", "Factor de crédito pendiente de definir: la compañía tiene ventas registradas por asiento (no por factura) y no se les puede deducir la tarifa. La Oficina no supone 100 %: el crédito esperado está en cero hasta que se fije el factor en la ficha del cliente (o la proporción en Ajustes).");
    if (cas.prop && cas.prop.fuente === "sin ventas conocidas" && p.totales.soportado > 0) ob("factor", "alto", "No hay ventas del año anterior ni del periodo para saber qué tarifa de crédito aplicará el portal: fije el factor en la ficha del cliente.");
    for (const k of Object.keys(cas)) if (/^v/.test(k) && !cas[k].total && cas[k].monto < 0) ob("ventas-negativas", "alto", `${cas[k].etiqueta}: ₡${colones(cas[k].monto)}. Hay notas de crédito o reversiones mayores que las ventas del mes: el portal no acepta ventas negativas; revisar antes de cargar.`);
    if (p.totales.autorepercusion > 0) ob("autorepercusion", "alto", `₡${colones(p.totales.autorepercusion)} de IVA por auto repercusión (servicios del exterior): solo vale con la factura electrónica de compra (FEC) emitida antes de declarar; sin FEC no hay crédito ni gasto deducible.`);
    if (p.totales.saldoAnterior > 0) ob("saldo", "info", `Saldo a favor acumulado de ₡${colones(p.totales.saldoAnterior)} (${cas.saf?.fuente || "sin fuente"}): no se digita; la Cuenta Tributaria lo aplica al presentar. Después de presentar, registre el saldo que muestre la Cuenta Tributaria.`);
    if (x.anterior && (x.anterior.debito || x.anterior.credito)) {
      const v = (a, b) => (a === 0 ? (b === 0 ? 0 : 1) : Math.abs(b - a) / Math.abs(a));
      if (v(x.anterior.debito, p.totales.debito) > 0.5 && Math.abs(p.totales.debito - x.anterior.debito) > 100000) ob("variacion", "alto", `El IVA cobrado cambió ${Math.round(v(x.anterior.debito, p.totales.debito) * 100)}% contra el mes anterior (₡${colones(x.anterior.debito)} → ₡${colones(p.totales.debito)}).`);
      if (v(x.anterior.credito, p.totales.soportado) > 0.5 && Math.abs(p.totales.soportado - x.anterior.credito) > 100000) ob("variacion", "alto", `El IVA pagado cambió ${Math.round(v(x.anterior.credito, p.totales.soportado) * 100)}% contra el mes anterior (₡${colones(x.anterior.credito)} → ₡${colones(p.totales.soportado)}).`);
    }
    // Error 30: compras sin comprobante electrónico (sin clave): no entran al 150 y no dan crédito. Se avisa
    // para que, si en realidad son facturas electrónicas con la clave sin registrar, se corrija en Odoo.
    const csc = x.comprasSinComprobante;
    if (csc && (Math.abs(csc.base) > 0.005 || Math.abs(csc.impuesto) > 0.005)) ob("sin-comprobante", "alto", `${csc.documentos} compra${csc.documentos === 1 ? "" : "s"} sin comprobante electrónico (₡${colones(csc.base)} de base, ₡${colones(csc.impuesto)} de IVA) se dejaron fuera del 150: sin clave no hay crédito (salvo el IVA de importaciones, que se respalda con el DUA, y la autorrepercusión, que se revisan aparte); van al 270. Si son facturas electrónicas con la clave sin registrar, corríjalas en Odoo y vuelva a correr.${csc.ejemplos?.length ? ` Ejemplos: ${csc.ejemplos.join(", ")}.` : ""}`);
    // Error 30 (corrección): documentos sin clave que sí entran. Importaciones: crédito candidato que se concilia
    // contra el DUA; si el IVA venía en una línea sin impuesto (cargado a costo), además se pide reclasificarlo.
    const imp = x.importacionesSinClave;
    if (imp && imp.documentos) ob("importacion", "alto", `${imp.documentos} documento${imp.documentos === 1 ? "" : "s"} de agencia aduanal o con DUA sin clave entr${imp.documentos === 1 ? "ó" : "aron"} como crédito candidato (₡${colones(imp.iva)} de IVA): el IVA de la importación se respalda con el DUA, no con la clave de la agencia. Concílielos contra el DUA antes de presentar.${imp.ejemplos?.length ? ` Ejemplos: ${imp.ejemplos.join(", ")}.` : ""}`);
    if (imp && Math.abs(imp.ivaEnCosto || 0) > 0.005) ob("iva-mal-ubicado", "alto", `₡${colones(imp.ivaEnCosto)} de IVA de importación están en una línea sin impuesto de Odoo (${(imp.cuentas || []).slice(0, 3).join(", ")}): entran al 13 % como crédito candidato. Reclasifíquelos en Odoo a la cuenta de IVA acreditable.`);
    if (imp && Math.abs(imp.otrosCargos || 0) > 0.005) ob("otros-cargos-agencia", "info", `₡${colones(imp.otrosCargos)} de «otros cargos» de la agencia aduanal entraron como IVA del DUA al 13 % (ficha: otros cargos de agencia = IVA del DUA). Confirme contra el DUA que ese monto es solo el IVA y no incluye aranceles.`);
    if (imp && imp.autorrepercusion) ob("autorepercusion", "alto", `${imp.autorrepercusion} documento${imp.autorrepercusion === 1 ? "" : "s"} con autorrepercusión no tiene${imp.autorrepercusion === 1 ? "" : "n"} la clave de la FEC registrada en Odoo: entraron al 150. Confirme que la FEC se emitió y registre la clave.`);
    // Arrastre de DUA: lo que la lista del cliente y los documentos de la agencia dicen de las importaciones del mes.
    const du = x.duas;
    if (du) {
      if (du.sinDua.length) ob("dua-sin-lista", "alto", `${du.sinDua.length} documento${du.sinDua.length === 1 ? "" : "s"} de agencia aduanal con IVA (₡${colones(du.sinDua.reduce((t, d) => t + d.iva, 0))}) sin DUA en la lista del cliente: ${du.sinDua.slice(0, 4).map(d => `${d.documento} (${d.proveedor || "agencia"}, ${d.fecha})`).join("; ")}. Pida la lista de DUA del mes o cargue el número (importar_duas) antes de tomar el crédito.`);
      if (du.rectificar.length) ob("dua-rectificar", "critico", `${du.rectificar.length} DUA de meses anteriores aparec${du.rectificar.length === 1 ? "e" : "en"} ahora con su documento y el mes que toma el crédito ya se presentó: ${du.rectificar.map(d => `DUA ${d.dua} → ${d.documento}, crédito en ${d.mesCredito} (₡${colones(d.iva)})`).join("; ")}. Hay que rectificar ese periodo (o tomarlo aquí con nota del contador).`);
      const viejos = du.pendientes.filter(d => d.meses >= 2);
      if (viejos.length) ob("dua-pendiente", "alto", `${viejos.length} DUA de la lista del cliente llevan 2 meses o más sin documento de la agencia: ${viejos.slice(0, 5).map(d => `${d.dua} (${d.fecha || "sin fecha"}, desde ${d.mesOrigen}${d.iva ? `, ₡${colones(d.iva)}` : ""})`).join("; ")}. Reclame el reintegro o la factura a la agencia; mientras, el IVA no se acredita.`);
      else if (du.pendientes.length) ob("dua-pendiente", "info", `${du.pendientes.length} DUA de la lista del cliente siguen sin documento de la agencia (pasan al mes siguiente): ${du.pendientes.slice(0, 5).map(d => `${d.dua}${d.iva ? ` (₡${colones(d.iva)})` : ""}`).join(", ")}.`);
      if (du.fechasDistintas.length) ob("dua-fecha", "alto", `${du.fechasDistintas.length} documento${du.fechasDistintas.length === 1 ? "" : "s"} de agencia con fecha contable en otro mes que la del documento: ${du.fechasDistintas.map(d => `${d.documento} (documento ${d.fechaDocumento}, contable ${d.fechaContable})`).join("; ")}. El crédito va en el mes del documento de la agencia: corrija la fecha en Odoo.`);
      if (du.respaldados.length) ob("dua-respaldado", "info", `${du.respaldados.length} importaci${du.respaldados.length === 1 ? "ón" : "ones"} con DUA respaldado por su documento (₡${colones(du.respaldados.reduce((t, d) => t + d.iva, 0))} de IVA): ${du.respaldados.slice(0, 4).map(d => `DUA ${d.dua} ← ${d.documento}`).join("; ")}.`);
    }
    // Errores 34–36: lo que el portal pregunta y Odoo no sabe. La respuesta «¿Conoce a qué tipo de ventas destinó
    // las compras?» sale de la ficha (la firma declara «No lo conozco»: compras no identificadas, prorrata); el plugin
    // la fija siempre, nunca deja el valor por defecto del portal (Error 35). Las prácticas del contador se declaran.
    if (x.destinoCompras === "si") ob("destino-compras", "alto", "La ficha dice que el cliente SÍ conoce a qué ventas destinó las compras: el portal pedirá repartir las compras identificadas por tipo de venta, cosa que la Oficina no calcula. Confirme antes de cargar.");
    if (Number(x.ventasExentasFijas) > 0) ob("practica-contador", "info", `Práctica del contador según la ficha: se declaran ₡${colones(x.ventasExentasFijas)} de ventas exentas sin derecho a crédito que no salen de Odoo (para que el portal aplique la proporción). Van en la casilla ${(p.casillas.find(c => c.id === "vex") || {}).monto === Number(x.ventasExentasFijas) ? "vex" : "vex, sumadas a las de Odoo"}.`);
    // Errores 32–33: compras o ventas sin IVA que en Odoo no dicen si son exentas, no sujetas, exoneradas o con
    // derecho: no están en ninguna casilla hasta que el contador lo diga (regla por proveedor o cliente en la ficha).
    const ssc = x.sinIvaSinClasificar || {};
    for (const [uso, lista] of [["compras", ssc.compras || []], ["ventas", ssc.ventas || []]]) {
      if (!lista.length) continue;
      const total = lista.reduce((t, l) => t + l.base, 0);
      ob(`sin-iva-sin-clasificar-${uso}`, "alto", `${lista.length} ${uso === "compras" ? "proveedor" : "cliente"}${lista.length === 1 ? "" : "es"} con ${uso} sin IVA sin clasificar (₡${colones(total)}): no están en ninguna casilla. Indique en la ficha si son exentas, no sujetas, con derecho a crédito${uso === "compras" ? " o con exoneración propia" : ""} (guardar_ficha_iva → sin_iva.${uso === "compras" ? "proveedores" : "clientes"}): ${lista.slice(0, 5).map(l => `${l.nombre}${l.cedula ? ` (${l.cedula})` : ""}: ₡${colones(l.base)} en ${l.documentos} doc.`).join("; ")}${lista.length > 5 ? "; …" : ""}.`);
    }
    // Error 27: ventas tomadas de asientos resumen (sin facturas): se dice cuáles; las que no tienen tarifa
    // deducible frenan en rojo; si además hay facturas de venta, los asientos no entran y se avisa por si duplican.
    const vpa = Array.isArray(x.ventasPorAsiento) ? x.ventasPorAsiento : [], vst = Array.isArray(x.ventasPorAsientoSinTarifa) ? x.ventasPorAsientoSinTarifa : [], vcf = Array.isArray(x.ventasPorAsientoConFacturas) ? x.ventasPorAsientoConFacturas : [];
    if (vpa.length) ob("ventas-por-asiento", "alto", `Las ventas del periodo salen de ${vpa.length} asiento${vpa.length === 1 ? "" : "s"} del diario, no de facturas (${vpa.map(v => `${v.asiento}: ₡${colones(v.base)} al ${v.tasa} %`).join("; ")}). Confirme que el asiento es el resumen de ventas del mes y que no hay facturas sin registrar.`);
    if (vst.length) ob("ventas-asiento-sin-tarifa", "critico", `${vst.length} asiento${vst.length === 1 ? "" : "s"} con ingresos del mes sin tarifa deducible (${vst.map(v => `${v.asiento}: ₡${colones(v.base)} de ingreso, ₡${colones(v.iva)} de IVA (${v.ratio} %)${v.siTodoAl13 ? `; si todo el IVA es al 13 %: ₡${colones(v.siTodoAl13.gravadas)} gravadas y ₡${colones(v.siTodoAl13.sinIva)} sin IVA` : ""}`).join("; ")}): esas ventas no están en las casillas. Indique cómo se reparten por tarifa (o corrija el asiento) antes de cargar.`);
    if (vcf.length) ob("ventas-asiento-y-facturas", "alto", `Además de las facturas hay ${vcf.length} asiento${vcf.length === 1 ? "" : "s"} del diario con ingresos (₡${colones(vcf.reduce((t, v) => t + v.base, 0))}): no entran al 150 para no duplicar; revise si son ventas sin facturar.`);
    const ajIva = Array.isArray(x.ajustesIva) ? x.ajustesIva : [];
    if (ajIva.length) ob("ajustes-iva", "alto", `${ajIva.length} asiento${ajIva.length === 1 ? "" : "s"} manual${ajIva.length === 1 ? "" : "es"} del periodo tocan el IVA sin ser facturas (${ajIva.slice(0, 4).map(a => `${a.asiento}${a.ivaCredito ? `: crédito ${a.ivaCredito > 0 ? "+" : ""}₡${colones(a.ivaCredito)}` : ""}${a.ivaPagar ? `: por pagar ${a.ivaPagar > 0 ? "+" : ""}₡${colones(a.ivaPagar)}` : ""}`).join("; ")}): la declaración no los incluye; si son ajustes de IVA no acreditable, aplíquelos como ajuste antes de cargar.`);
    // Error 31: una compra que pesa demasiado en el mes, o de una parte relacionada, se frena antes de tomarla como
    // crédito: el contador decide si se declara (en un caso real, una sola factura del grupo era el 75 % de las
    // compras y volteaba la declaración de impuesto a pagar a saldo a favor).
    const inus = Array.isArray(x.comprasInusuales) ? x.comprasInusuales : [];
    // Revisión de Victor (15-dic), opción mixta: rojo solo si la compra es inusualmente grande o si sin ella cambia el
    // resultado (impuesto a pagar ↔ saldo a favor); amarillo si es de una relacionada y no cambia el resultado.
    const netoDecl = (cas.pagar?.monto || 0) - (cas.favor?.monto || 0), factorDecl = cas.prop?.monto ?? 100;
    const cambiaResultado = c => { const sin = netoDecl + (Number(c.iva) || 0) * factorDecl / 100; return (netoDecl > 0.005) !== (sin > 0.005); };
    const lista = c => `${c.documento} de ${c.proveedor}, ₡${colones(c.base)} (${c.motivo})`;
    const rojas = inus.filter(c => c.grande !== false || cambiaResultado(c)), amarillas = inus.filter(c => !rojas.includes(c));
    if (rojas.length) ob("compra-inusual", "critico", `${rojas.length} compra${rojas.length === 1 ? "" : "s"} por confirmar antes de tomarla${rojas.length === 1 ? "" : "s"} como crédito: ${rojas.slice(0, 4).map(c => `${lista(c)}${c.grande === false && cambiaResultado(c) ? "; sin ella cambia el resultado" : ""}`).join("; ")}${rojas.length > 4 ? "; …" : ""}. Si no se declara por decisión del cliente, márquela así en la ficha (con nota y quién lo autorizó).`);
    if (amarillas.length) ob("compra-relacionada", "alto", `${amarillas.length} compra${amarillas.length === 1 ? "" : "s"} a empresas relacionadas que no cambia${amarillas.length === 1 ? "" : "n"} el resultado: ${amarillas.slice(0, 4).map(lista).join("; ")}${amarillas.length > 4 ? "; …" : ""}. Confirme que se declara${amarillas.length === 1 ? "" : "n"}.`);
    const excl = Array.isArray(x.excluidasPorCliente) ? x.excluidasPorCliente : [];
    if (excl.length) ob("excluida-por-cliente", "info", `${excl.length} documento${excl.length === 1 ? "" : "s"} no se declara${excl.length === 1 ? "" : "n"} por decisión del cliente (fuera del 150): ${excl.slice(0, 4).map(e => `${e.documento} de ${e.proveedor}, ₡${colones(e.impuesto)} de IVA${e.nota ? ` — ${e.nota}` : ""}${e.autorizo ? ` (autorizó: ${e.autorizo})` : ""}`).join("; ")}${excl.length > 4 ? "; …" : ""}.`);
    // Error 28: cero ventas en facturas con compras o con ingresos del mes en asientos del diario (p. ej. un
    // asiento resumen de ventas): la Oficina no ve esas ventas y declararía saldo a favor. Se frena en rojo.
    const fuera = Number(x.ingresosFueraDeFacturas) || 0;
    if (!p.totales.ventas && (p.totales.compras > 0 || fuera > 0)) {
      const senales = [p.totales.compras > 0 ? `₡${colones(p.totales.compras)} de compras` : null, fuera > 0 ? `₡${colones(fuera)} de ingresos del mes en asientos del diario` : null].filter(Boolean).join(" y ");
      ob("ventas-fuera-de-facturas", "critico", `Cero ventas en facturas con ${senales}: posibles ventas registradas fuera de facturas (por ejemplo, un asiento resumen del mes). Revisar en Odoo antes de cargar; si de verdad no hubo ventas, apruebe en rojo con una nota.`);
    }
    if (!p.totales.ventas && !p.totales.compras && !fuera) ob("actividad", "info", "Sin ventas ni compras en el periodo: la declaración va en cero (si la compañía sigue activa ante Hacienda, igual se presenta).");
    else if (!p.totales.ventas && p.totales.soportado > 0) ob("sin-ventas", "alto", `Sin ventas en el periodo y ₡${colones(p.totales.soportado)} de IVA pagado: el portal lo manda entero a gasto para utilidades (crédito 0) salvo que se marque «Aunque no declaro ventas, requiero usar créditos». Decidir antes de cargar; la Oficina lo calculó como crédito.`);
    if (p.totales.favor > 0) ob("favor", "info", `Quedaría un saldo a favor de ₡${colones(p.totales.favor)} para el periodo siguiente (control contra la Cuenta Tributaria).`);
  }
  if (esRenta(p.impuesto)) {
    ob("validar", "alto", "Mapeo por validar con el contador: gastos no deducibles, tarifa aplicable, pagos parciales y retenciones.");
    if (p.extra?.tarifaPendiente) ob("tarifa", "critico", p.impuesto === "101"
      ? "Persona física (formulario 101): falta la tabla de tramos del periodo y no hay tarifa en Ajustes. El impuesto está pendiente (no es cero): no se puede aprobar hasta definirlo."
      : "Persona pública (formulario 103): falta definir en Ajustes si está sujeta y con qué tarifa (0 si no lo está). El impuesto está pendiente: no se puede aprobar hasta definirlo.");
    else if (p.extra?.porTramos) ob("tramos", "info", `Impuesto calculado por tramos de renta neta (${p.extra.tramosFuente || "tabla del periodo"}); tarifa efectiva ${p.totales.tarifa} %.`);
    if (x.ejercicio && x.ejercicio.mesCierre !== 12) ob("ejercicio", "info", `Ejercicio fiscal especial: del ${x.ejercicio.desde} al cierre de ${x.ejercicio.cierra} (${x.ejercicio.origen || "Odoo"}).`);
    if (p.extra?.formularioDudoso) ob("formulario", "alto", `Formulario de renta supuesto (${p.extra.formularioMotivo}): confirme el tipo de contribuyente en Odoo o fíjelo en la ficha del cliente.`);
    if (p.totales.renta < 0) ob("perdida", "info", `Pérdida del periodo: ₡${colones(-p.totales.renta)}.`);
    if (x.anioSinCerrar) ob("cierre", "alto", "El año anterior no está cerrado en Odoo: los saldos pueden arrastrar resultados del año pasado.");
  }
  if (p.impuesto === "270") {
    if (p.totales.sinCedula) ob("cedula", "alto", `${p.totales.sinCedula} proveedores sin cédula: la 270 pide la identificación de cada uno.`);
    if (!p.totales.proveedores) ob("vacia", "info", "Sin compras sin comprobante en el periodo.");
  }
  return { semaforo: semaforoDe(obs), observaciones: obs };
}
export const semaforoDe = obs => (obs.some(o => o.nivel === "critico") ? "rojo" : obs.some(o => o.nivel === "alto") ? "amarillo" : "verde");

// Comparación del paquete con lo que se leyó en el portal (o con el prellenado de Hacienda).
// leido: { casillaId: monto }. Devuelve las diferencias.
// El portal recalcula el IVA de cada tarifa desde la base (base × tasa, redondeado una vez), mientras
// Odoo redondea línea por línea: en esas casillas se admite ₡1 por documento de diferencia.
// Las casillas que el portal calcula (crédito, gasto para utilidades, determinado) admiten la tolerancia
// de crédito de la firma (toleranciaCredito, ₡5 por omisión), porque el portal reparte con su propia
// proporción y redondea a su manera.
export function comparar(p, leido = {}, { tolerancia = 1, toleranciaCredito = 5 } = {}) {
  const dif = [];
  const monto = id => Number(p.casillas.find(x => x.id === id)?.monto) || 0;
  for (const c of p.casillas) {
    if (!(c.id in leido)) continue;
    const v = Number(leido[c.id]);
    if (!Number.isFinite(v)) { dif.push({ casilla: c.id, etiqueta: c.etiqueta, paquete: c.monto, portal: leido[c.id], motivo: "ilegible" }); continue; }
    // Error 29: el portal tiene un solo campo «Bienes y servicios exentos» (#637) que suma las compras exentas y las
    // del Transitorio 0 % (c0cd). Si el plugin leyó #637 como cex y no trae c0cd aparte, se compara contra cex + c0cd.
    const esperado = c.id === "cex" && !("c0cd" in leido) ? r2(c.monto + monto("c0cd")) : c.monto;
    const docs = (c.rastro || []).reduce((t, r) => t + (Number(r.documentos) || 0), 0);
    const tol = c.esperado || c.id === "det" ? Math.max(toleranciaCredito, tolerancia) : c.base != null && c.tasa ? Math.max(tolerancia, docs) : tolerancia;
    if (Math.abs(v - esperado) > tol) dif.push({ casilla: c.id, etiqueta: c.etiqueta, paquete: esperado, portal: r2(v), diferencia: r2(v - esperado), ...(esperado !== c.monto ? { nota: "cex + c0cd (#637 suma exentas y Transitorio 0 %)" } : {}) });
  }
  return dif;
}

// Periodo por omisión de cada formulario respecto de un mes de referencia (AAAA-MM).
export const periodoDe = (impuesto, mes) => (esRenta(impuesto) ? String(sumarMeses(mes, 0)).slice(0, 4) : mes);
export const claveDeclaracion = (companiaId, impuesto, periodo) => `${impuesto}|${companiaId}|${periodo}`;
