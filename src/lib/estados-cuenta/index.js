// Convertidor de estados de cuenta: un archivo del banco (PDF, Excel .xlsx o .xls, CSV o HTML) → sus movimientos en
// el formato que importa Odoo (fecha, documento, debe, haber, detalle), por cuenta. Es el «Convertidor Universal»
// de la firma dentro de la Oficina (los parsers de cada banco están en parsers.js), con lo que le faltaba:
//   · detección del banco por el encabezado antes que por el texto de los movimientos;
//   · revisión de que el estado cuadra contra su propia columna de saldo (dice en qué fila se rompe);
//   · avisos en vez de supuestos callados (año supuesto, filas sin fecha o sin monto, fechas futuras);
//   · periodo, totales y número de cuenta de cada grupo, para ligarlo a su diario de banco.
// Puro: Buffer → datos. No escribe nada ni llama a nadie.
import * as P from "./parsers.js";
import { leerPDF, lineasOrdenadas } from "./pdf.js";
import { leerLibroXLS, esXLS } from "../xls.js";
import { leerLibroXLSX, decodificar } from "../archivos.js";
import { crearXLSX } from "../xlsx.js";

export const BANCOS = Object.entries(P.BANK_LABELS).map(([id, nombre]) => ({ id, nombre }));
export const EXTENSIONES = ["pdf", "xlsx", "xls", "csv", "html", "htm"];
const r2 = x => Math.round(x * 100) / 100;
const dos = n => String(n).padStart(2, "0");
const isoDe = d => (d instanceof Date && !Number.isNaN(d.getTime()) ? `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}` : null);
const monto = v => (v === "" || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : r2(Number(v)));

// ¿Es un estado de cuenta en formato de banco (y no un CSV o Excel ya tabulado)? Por contenido, no por nombre.
export function tipoDeArchivo(nombre, buf) {
  const ext = String(nombre || "").toLowerCase().split(".").pop();
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (esXLS(buf)) return "xls";
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) return "xlsx";
  const inicio = buf.subarray(0, 600).toString("latin1").replace(/^\uFEFF|^\xEF\xBB\xBF/, "").trimStart().toLowerCase();
  if (/^(<!doctype html|<html|<table|<meta|<head|<\?xml[^>]*>\s*<html)/.test(inicio) || (["html", "htm", "xls"].includes(ext) && inicio.startsWith("<"))) return "html";
  return ext === "csv" || ext === "txt" ? "csv" : null;
}

// Banco por el texto: primero las señales fuertes del encabezado; si no hay, todo el documento. Dice cómo se detectó.
export function detectarBanco(texto, cabecera = null) {
  const cab = cabecera ?? String(texto || "").slice(0, 1500);
  const porCabecera = P.detectBank(cab, true), porTodo = P.detectBank(texto);
  if (porCabecera && porTodo && porCabecera !== porTodo) return { banco: porCabecera, deteccion: "encabezado",
    aviso: `El encabezado es de ${P.BANK_LABELS[porCabecera]}, aunque en el texto también aparece ${P.BANK_LABELS[porTodo]} (normalmente en la descripción de un movimiento). Se tomó ${P.BANK_LABELS[porCabecera]}.` };
  if (porCabecera) return { banco: porCabecera, deteccion: "encabezado" };
  return { banco: porTodo, deteccion: porTodo ? "contenido" : null };
}

// Revisa que los movimientos cuadren con la columna de saldo del propio estado: saldo anterior ± movimiento = saldo.
// Prueba el orden en que vienen y el inverso, y las dos convenciones (una cuenta sube con lo que entra; una tarjeta
// de crédito, al revés) y se queda con la que mejor calza. Entre dos filas con saldo puede haber filas sin saldo.
export function revisarCuadre(movs) {
  const conSaldo = movs.filter(m => m.saldo != null).length;
  if (conSaldo < 2) return { estado: "sin-saldo", revisadas: 0, malas: [] };
  let mejor = null;
  for (const orden of [1, -1]) for (const signo of [1, -1]) {
    const lista = orden === 1 ? movs : [...movs].reverse();
    let previo = null, acumulado = 0, malas = [], revisadas = 0, inicial = null, final = null;
    lista.forEach((m, k) => {
      const neto = signo * ((m.debe || 0) - (m.haber || 0));
      acumulado = r2(acumulado + neto);
      if (m.saldo == null) return;
      if (previo == null) inicial = r2(m.saldo - acumulado);
      else { revisadas++; if (Math.abs(r2(previo + acumulado) - m.saldo) > 0.011) malas.push(orden === 1 ? k + 1 : movs.length - k); }
      previo = m.saldo; acumulado = 0; final = m.saldo;
    });
    const cand = { estado: malas.length ? "no-cuadra" : "cuadra", revisadas, malas: malas.sort((a, b) => a - b), saldoInicial: inicial, saldoFinal: final, ordenInverso: orden === -1, saldoAlReves: signo === -1 };
    if (!mejor || cand.malas.length < mejor.malas.length) mejor = cand;
  }
  return mejor;
}

function normalizar(filas) {
  return (filas || []).map(f => ({ fecha: isoDe(f.fecha), documento: String(f.documento ?? "").trim(), debe: monto(f.debe), haber: monto(f.haber),
    detalle: String(f.detalle ?? "").replace(/\s+/g, " ").trim(), saldo: f.saldo == null || !Number.isFinite(Number(f.saldo)) ? null : r2(Number(f.saldo)) }));
}

function armarGrupo(clave, filas, { hoy }) {
  const movimientos = normalizar(filas), avisos = [];
  const fechas = movimientos.map(m => m.fecha).filter(Boolean).sort();
  const sinFecha = movimientos.filter(m => !m.fecha).length, sinMonto = movimientos.filter(m => m.debe == null && m.haber == null).length;
  const ambos = movimientos.filter(m => m.debe != null && m.haber != null).length;
  if (sinFecha) avisos.push(`${sinFecha} ${sinFecha === 1 ? "movimiento quedó" : "movimientos quedaron"} sin fecha: revíselos antes de subir el archivo a Odoo.`);
  if (sinMonto) avisos.push(`${sinMonto} ${sinMonto === 1 ? "movimiento quedó" : "movimientos quedaron"} sin monto (ni debe ni haber): puede ser un renglón que no es movimiento o un monto que no se pudo leer.`);
  if (ambos) avisos.push(`${ambos} ${ambos === 1 ? "movimiento trae" : "movimientos traen"} monto en debe y en haber a la vez: revise las columnas.`);
  if (fechas.length && fechas[fechas.length - 1] > hoy) avisos.push(`Hay movimientos con fecha futura (${fechas[fechas.length - 1]}): revise el año.`);
  const cuadre = revisarCuadre(movimientos);
  if (cuadre.estado === "no-cuadra") avisos.push(`${cuadre.malas.length} de ${cuadre.revisadas} movimientos no cuadran con el saldo del estado (filas ${cuadre.malas.slice(0, 8).join(", ")}${cuadre.malas.length > 8 ? "…" : ""}): puede faltar un movimiento o venir un monto mal leído.`);
  const moneda = /(^|_)(CRC|USD|EUR)$/i.exec(clave)?.[2]?.toUpperCase() || null;
  const digitos = (clave.match(/CR\d{20}/) || [])[0] || (clave.match(/\d{6,}/g) || []).sort((a, b) => b.length - a.length)[0] || null;
  return { clave, etiqueta: clave === "UNICA" ? "Cuenta única" : clave, moneda, cuenta: digitos, movimientos, total: movimientos.length,
    desde: fechas[0] || null, hasta: fechas[fechas.length - 1] || null,
    totalDebe: r2(movimientos.reduce((t, m) => t + (m.debe || 0), 0)), totalHaber: r2(movimientos.reduce((t, m) => t + (m.haber || 0), 0)), cuadre, avisos };
}

const textoDeHojas = hojas => hojas.map(h => h.filas.map(f => f.join(",")).join("\n")).join("\n");

// { nombre, buf, banco: "auto" | id } → { banco, bancoNombre, deteccion, formato, grupos, avisos, cuentas }
// Lanza Error con un mensaje para la persona cuando el archivo no se puede convertir.
export async function convertirEstado({ nombre = "", buf, banco = "auto", hoy = new Date().toISOString().slice(0, 10) }) {
  if (!buf || buf.length < 8) throw new Error("El archivo está vacío.");
  const formato = tipoDeArchivo(nombre, buf);
  if (!formato) throw new Error("Formato no reconocido: suba el estado de cuenta en PDF, Excel (.xlsx o .xls), CSV o HTML.");
  const elegido = banco && banco !== "auto" ? banco : null;
  if (elegido && !P.BANK_LABELS[elegido]) throw new Error("Ese banco no está en la lista.");
  const avisos = []; let clave, deteccion = elegido ? "elegido" : null, porGrupo, texto = "", paginas = null;
  P.reiniciarAvisos();

  if (formato === "csv") {
    texto = decodificar(buf);
    const d = detectarBanco(texto);
    clave = elegido || "bncr"; if (!elegido) deteccion = d.banco === "bncr" ? d.deteccion : "supuesto";
    const cab = (texto.split(/\r?\n/).find(l => l.trim()) || "").toLowerCase();
    if (!/fecha/.test(cab) || !/d[eé]bito/.test(cab) || !/cr[eé]dito/.test(cab)) throw new Error("Este CSV no tiene el formato que se conoce (el del BNCR: fecha; número; débito; crédito; descripción, separados por punto y coma). Si es un CSV con otras columnas, súbalo en «Subir un extracto bancario» indicando las columnas.");
    porGrupo = P.parseBNCR_CSV(texto);
  } else if (formato === "xlsx" || formato === "xls" || (formato === "html" && /\.xlsx?$/i.test(nombre))) {
    // Un «.xls» que por dentro es una tabla HTML (varios bancos exportan así) se lee como una hoja.
    const hojas = formato === "xlsx" ? leerLibroXLSX(buf, { fechasComoTexto: true }) : formato === "xls" ? leerLibroXLS(buf) : [{ nombre: "Hoja1", filas: P.tablaHtmlAFilas(decodificar(buf)) }];
    const wb = { SheetNames: hojas.map(h => h.nombre), Sheets: Object.fromEntries(hojas.map(h => [h.nombre, h.filas])) };
    // Para reconocer el banco de un «.xls» en HTML se mira toda la página (el nombre suele estar fuera de la tabla).
    texto = formato === "html" ? decodificar(buf).replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ") : textoDeHojas(hojas);
    const d = detectarBanco(texto.slice(0, 5000), texto.slice(0, 1500));
    // Solo estos bancos tienen lector de Excel. Un extracto de BAC sin membrete no trae nada que lo identifique, y la
    // descripción de un SINPE recibido puede nombrar a otro banco: en ese caso se supone BAC (como hace el original).
    const conExcel = ["bac", "lafise", "bcr", "scotiabank", "davibank"];
    clave = elegido || (conExcel.includes(d.banco) ? d.banco : "bac");
    if (!elegido) { deteccion = conExcel.includes(d.banco) ? d.deteccion : "supuesto"; if (d.aviso && conExcel.includes(d.banco)) avisos.push(d.aviso); }
    if (clave === "lafise") porGrupo = P.parseLafise(wb);
    else if (clave === "bcr") porGrupo = P.parseBCR_XLSX(wb);
    else if (clave === "scotiabank") porGrupo = P.parseScotiabank(wb);
    else if (clave === "davibank") porGrupo = P.parseDavibank_XLSX(wb);
    else if (clave === "bac") porGrupo = P.parseBAC_XLSX(wb);
    else throw new Error(`${P.BANK_LABELS[clave]} no tiene lector de Excel todavía (sí: BAC, Lafise, BCR, Scotiabank y Davibank). Pruebe con el PDF.`);
    if (deteccion === "supuesto") avisos.push("El Excel no dice de qué banco es: se leyó como BAC. Si es de otro banco, elíjalo en la lista y vuelva a convertir.");
  } else if (formato === "html") {
    texto = decodificar(buf);
    const d = detectarBanco(texto.replace(/<[^>]*>/g, " "));
    clave = elegido || d.banco; if (!elegido) deteccion = d.deteccion;
    if (clave !== "bcr") throw new Error("Este HTML no coincide con ningún formato conocido (solo el del BCR). Si es de otro banco, avise cuál para agregarlo.");
    porGrupo = P.parseBCR_HTML(texto);
  } else {
    const doc = await leerPDF(buf);
    paginas = doc.paginas; texto = doc.plainText;
    if (!doc.tieneTexto) throw new Error("Este PDF es una imagen (un estado escaneado): no tiene texto que leer. La Oficina todavía no hace reconocimiento de caracteres; conviértalo con el convertidor de escritorio (que sí lo hace) o pida al banco el estado en PDF con texto, Excel o CSV.");
    const d = detectarBanco(doc.plainText);
    clave = elegido || d.banco; if (!elegido) { deteccion = d.deteccion; if (d.aviso) avisos.push(d.aviso); }
    if (!clave) throw new Error("No se pudo reconocer de qué banco es este estado de cuenta. Elija el banco en la lista y vuelva a convertir.");
    P.reiniciarAvisos();
    if (clave === "davivienda") {
      // Primero el formato por columnas; si no encuentra filas, el de texto corrido (formato anterior del banco).
      porGrupo = P.parseDaviviendaColumnar(doc.pageItems);
      if (!Object.values(porGrupo).some(f => f.length)) porGrupo = P.parseDavivienda(doc.plainText);
    }
    else if (clave === "promerica") porGrupo = P.parsePromerica(lineasOrdenadas(doc.crudos));
    else if (clave === "bncr") porGrupo = P.parseBNCR_PDF(doc.plainText);
    else if (clave === "davibank") porGrupo = await P.parseDavibank(doc.pageItems);
    else if (clave === "bct") porGrupo = P.parseBCT(doc.pageItems);
    else if (clave === "bac") porGrupo = P.parseBAC_PDF(doc.pageItems);
    else if (clave === "improsa") porGrupo = P.parseImprosa(doc.pageItems);
    else if (clave === "bcr") porGrupo = P.parseBCR_TarjetaCredito(doc.pageItems);
    else if (clave === "popular") {
      // Dos formatos del Banco Popular: «Cuenta Corriente» (débito y crédito en columnas aparte) y «Cuenta Corriente
      // Empresarial» (una sola columna «Créditos/Débitos»). Se distinguen por el encabezado de columnas.
      const t = doc.plainText.toUpperCase();
      const empresarial = /FECHA TRANSACCI[OÓ]N/.test(t) && /FECHA APLICACI[OÓ]N/.test(t) && /CR[EÉ]DITOS\/D[EÉ]BITOS/.test(t);
      porGrupo = empresarial ? P.parsePopularEmpresarial(doc.pageItems) : P.parsePopularCorriente(doc.pageItems);
    }
    else if (clave === "cathay") porGrupo = P.parseCathay(doc.pageItems, doc.plainText);
    else throw new Error(`${P.BANK_LABELS[clave] || clave} no tiene lector de PDF todavía.`);
  }
  avisos.push(...P.avisos());

  const grupos = Object.entries(porGrupo || {}).filter(([, filas]) => filas && filas.length).map(([k, filas]) => armarGrupo(k, filas, { hoy }));
  if (!grupos.length) throw new Error(`Se leyó como ${P.BANK_LABELS[clave] || clave}, pero no se encontró ningún movimiento. Revise que el archivo tenga movimientos${elegido ? "" : " o elija el banco a mano"}.`);
  if (deteccion === "contenido") avisos.push(`El banco (${P.BANK_LABELS[clave]}) se reconoció por el contenido y no por el encabezado: confirme que es el correcto.`);
  // Cuentas que nombra el documento (IBAN de Costa Rica), para ligar cada grupo a su diario de banco.
  const cuentas = [...new Set((texto.replace(/[\s-]/g, "").match(/CR\d{20}/g) || []))].slice(0, 20);
  if (grupos.length === 1 && !grupos[0].cuenta && cuentas.length === 1) grupos[0].cuenta = cuentas[0];
  return { banco: clave, bancoNombre: P.BANK_LABELS[clave] || clave, deteccion, formato, paginas, grupos, avisos, cuentas,
    total: grupos.reduce((t, g) => t + g.total, 0) };
}

// Los movimientos de una cuenta como el Excel que importa Odoo: una hoja «Sheet2» con fecha, documento, debe, haber y
// detalle (la fecha como fecha de Excel, el documento como texto, los montos como número).
export function excelParaOdoo(movimientos) {
  const serie = iso => Math.round((Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) - Date.UTC(1899, 11, 30)) / 86400000);
  const filas = [["fecha", "documento", "debe", "haber", "detalle"]];
  for (const m of movimientos) filas.push([m.fecha ? { v: serie(m.fecha), estilo: "fecha" } : "", m.documento ? { v: String(m.documento) } : "",
    m.debe != null ? { v: m.debe, estilo: "monto2" } : "", m.haber != null ? { v: m.haber, estilo: "monto2" } : "", m.detalle || ""]);
  return crearXLSX([{ nombre: "Sheet2", columnas: [12, 16, 15, 15, 55], filas }], { titulo: "Estado de cuenta" });
}

// Nombre del archivo: banco, cuenta y periodo (el original ponía la fecha del día y los archivos se pisaban).
export function nombreDelExcel(r, g) {
  const limpio = s => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return [limpio(r.bancoNombre), g.clave === "UNICA" ? (g.cuenta ? g.cuenta.slice(-6) : "") : limpio(g.clave), g.desde && g.hasta ? `${g.desde}_a_${g.hasta}` : ""].filter(Boolean).join("_") + ".xlsx";
}

// Los mismos movimientos como filas para el importador de Extractos de la Oficina (que habla en «débito = sale»).
export function filasParaExtractos(movimientos) {
  return [["Fecha", "Referencia", "Débito", "Crédito", "Descripción", "Saldo"],
    ...movimientos.filter(m => m.fecha && (m.debe != null || m.haber != null)).map(m => [m.fecha, m.documento || "", m.haber ?? "", m.debe ?? "", m.detalle || "", m.saldo ?? ""])];
}
