// Subida de extractos bancarios (fase 3C): vista previa e importación. Lee Odoo (los diarios de
// banco) y escribe solo en la base de la app. El emparejamiento con los libros lo hace el agente
// Extractos, que corre solo después de importar.
import { filasDeArchivo } from "../lib/archivos.js";
import { convertirEstado, excelParaOdoo, nombreDelExcel, filasParaExtractos, tipoDeArchivo, BANCOS } from "../lib/estados-cuenta/index.js";
import { interpretar, CAMPOS } from "../lib/extractos.js";

const idDe = v => (Array.isArray(v) ? v[0] : v);
const nombreDe = v => (Array.isArray(v) ? v[1] : v);
export const MAX_MOVIMIENTOS = 20000;

// Diarios de banco de todas las compañías, para elegir a cuál pertenece el extracto.
export async function diarios({ corridas }) {
  const odoo = corridas.crearCliente({ meta: { escribe: false } });
  const [ds, cias] = await Promise.all([
    odoo.leer("account.journal", "search_read", [[["type", "=", "bank"]], ["name", "company_id", "default_account_id", "currency_id", "bank_acc_number"]], {}),
    odoo.leer("res.company", "search_read", [[], ["name", "currency_id"]], {})
  ]);
  return ds.map(d => {
    const cia = cias.find(c => c.id === idDe(d.company_id));
    return { id: d.id, nombre: d.name, companiaId: idDe(d.company_id), compania: nombreDe(d.company_id), cuentaId: idDe(d.default_account_id) || null,
      cuenta: nombreDe(d.default_account_id) || null, numero: d.bank_acc_number || null, moneda: nombreDe(d.currency_id) || nombreDe(cia?.currency_id) || null };
  }).sort((a, b) => String(a.compania).localeCompare(String(b.compania)) || a.nombre.localeCompare(b.nombre));
}

function opcionesDe(c) {
  const mapa = {};
  for (const k of CAMPOS) if (c.mapa && c.mapa[k] != null && c.mapa[k] !== "") mapa[k] = Number(c.mapa[k]);
  return { mapa: Object.keys(mapa).length ? mapa : null, filaEncabezados: c.filaEncabezados == null || c.filaEncabezados === "" ? null : Number(c.filaEncabezados),
    formatoFecha: ["dmy", "mdy"].includes(c.formatoFecha) ? c.formatoFecha : null, invertir: c.invertir === true ? true : null };
}

async function preparar({ corridas, db, cuerpo }) {
  const diarioId = Number(cuerpo.diarioId);
  if (!diarioId) return { error: "Elija la cuenta de banco (diario) del extracto." };
  if (!cuerpo.archivo || !cuerpo.archivo.base64) return { error: "Falta el archivo." };
  const d = (await diarios({ corridas })).find(x => x.id === diarioId);
  if (!d) return { error: "Ese diario no existe o no es de banco." };
  let leido, estado = null;
  try {
    // Un estado de cuenta en el formato del banco (PDF, .xls, HTML, o lo que se marque «como estado») pasa por el
    // convertidor; un CSV o .xlsx ya tabulado sigue por el lector de columnas de siempre.
    const buf = Buffer.from(String(cuerpo.archivo.base64), "base64"), tipo = tipoDeArchivo(cuerpo.archivo.nombre, buf);
    if (cuerpo.comoEstado === true || ["pdf", "xls", "html"].includes(tipo)) {
      estado = await convertirEstado({ nombre: cuerpo.archivo.nombre, buf, banco: cuerpo.banco || "auto" });
      const g = grupoPara(estado, d, cuerpo.grupo);
      if (g.error) return { error: g.error, diario: d, grupos: estado.grupos.map(x => ({ clave: x.clave, etiqueta: x.etiqueta, moneda: x.moneda, cuenta: x.cuenta, total: x.total })) };
      const conSaldo = g.cuadre.estado === "cuadra" && !g.cuadre.saldoAlReves;
      leido = { formato: `${estado.banco}-${estado.formato}`, filas: filasParaExtractos(conSaldo ? g.movimientos : g.movimientos.map(m => ({ ...m, saldo: null }))) };
      estado = { banco: estado.banco, bancoNombre: estado.bancoNombre, grupo: g.clave, avisos: [...estado.avisos, ...g.avisos] };
    } else leido = filasDeArchivo(cuerpo.archivo);
  } catch (e) { return { error: e.message, diario: d }; }
  const r = interpretar(leido.filas, estado ? {} : opcionesDe(cuerpo));
  if (estado) { r.avisos = [...estado.avisos, ...(r.avisos || [])]; r.estadoDeCuenta = { banco: estado.banco, bancoNombre: estado.bancoNombre, grupo: estado.grupo }; }
  if (r.error) return { error: r.error, diario: d, formato: leido.formato, encabezados: r.encabezados, mapa: r.mapa, muestra: leido.filas.slice(0, 15) };
  if (!r.movimientos.length) return { error: "No se encontró ningún movimiento con fecha y monto.", diario: d, formato: leido.formato, encabezados: r.encabezados, mapa: r.mapa, muestra: leido.filas.slice(0, 15) };
  if (r.movimientos.length > MAX_MOVIMIENTOS) return { error: `El archivo tiene ${r.movimientos.length} movimientos; el máximo es ${MAX_MOVIMIENTOS}. Divídalo por mes.` };
  const ya = db.huellasExtracto(d.id);
  const repetidos = r.movimientos.filter(m => ya.has(m.huella)).length;
  const hoy = new Date().toISOString().slice(0, 10);
  if (r.hasta > hoy) r.avisos.push(`Hay movimientos con fecha futura (${r.hasta}): revise el formato de fecha (día/mes o mes/día).`);
  if (repetidos === r.movimientos.length) r.avisos.push("Todos los movimientos ya se habían importado antes para esta cuenta.");
  else if (repetidos) r.avisos.push(`${repetidos} movimientos ya se habían importado (extractos que se traslapan): no se duplican.`);
  return { diario: d, formato: leido.formato, ...r, repetidos, nuevos: r.movimientos.length - repetidos };
}

// --- Convertidor de estados de cuenta (el «Convertidor Universal» de la firma, dentro de la Oficina) ---------------
const soloDigitos = s => String(s ?? "").replace(/\D/g, "");
// ¿El número de cuenta del estado es el del diario? IBAN completo, o los últimos dígitos de uno dentro del otro.
export function mismaCuenta(cuentaEstado, numeroDiario) {
  const a = soloDigitos(cuentaEstado), b = soloDigitos(numeroDiario);
  if (a.length < 6 || b.length < 6) return false;
  const corto = a.length <= b.length ? a : b, largo = a.length <= b.length ? b : a;
  return largo.endsWith(corto) || (corto.length >= 10 && largo.slice(-10) === corto.slice(-10));
}
// La cuenta del estado que corresponde al diario elegido: la que se pidió, la única, o la que calza por número o moneda.
function grupoPara(estado, diario, pedida) {
  const gs = estado.grupos;
  if (pedida) { const g = gs.find(x => x.clave === pedida); return g || { error: "Esa cuenta no está en el estado." }; }
  if (gs.length === 1) return gs[0];
  const porNumero = gs.filter(g => mismaCuenta(g.cuenta, diario.numero));
  if (porNumero.length === 1) return porNumero[0];
  const porMoneda = gs.filter(g => g.moneda && diario.moneda && g.moneda === diario.moneda);
  if (porMoneda.length === 1) return porMoneda[0];
  return { error: `El estado trae ${gs.length} cuentas y no se pudo saber cuál es la de este diario: elija la cuenta.` };
}
// El diario de banco que le toca a cada cuenta del estado, si su número está en Odoo (una sola coincidencia).
function sugerirDiarios(grupos, ds) {
  for (const g of grupos) {
    const c = ds.filter(d => mismaCuenta(g.cuenta, d.numero) && (!g.moneda || !d.moneda || g.moneda === d.moneda));
    g.diarioSugerido = c.length === 1 ? c[0].id : null;
  }
}
const VISTA = 60;
// Convierte y devuelve el resumen de cada cuenta con una muestra de sus movimientos. No guarda nada.
export async function convertir({ corridas, cuerpo }) {
  if (!cuerpo.archivo || !cuerpo.archivo.base64) return { error: "Falta el archivo." };
  let r;
  try { r = await convertirEstado({ nombre: cuerpo.archivo.nombre, buf: Buffer.from(String(cuerpo.archivo.base64), "base64"), banco: cuerpo.banco || "auto" }); }
  catch (e) { return { error: e.message }; }
  try { sugerirDiarios(r.grupos, await diarios({ corridas })); } catch { /* sin Odoo no hay sugerencia; la conversión sirve igual */ }
  return { ...r, archivo: String(cuerpo.archivo.nombre || "").slice(0, 200),
    grupos: r.grupos.map(g => ({ ...g, excel: nombreDelExcel(r, g), movimientos: g.movimientos.slice(0, VISTA), ultimos: g.total > VISTA ? g.movimientos.slice(-5) : [] })) };
}
// El Excel de una cuenta en el formato que importa Odoo: { nombre, base64 }.
export async function excelDeEstado({ cuerpo }) {
  if (!cuerpo.archivo || !cuerpo.archivo.base64) return { error: "Falta el archivo." };
  let r;
  try { r = await convertirEstado({ nombre: cuerpo.archivo.nombre, buf: Buffer.from(String(cuerpo.archivo.base64), "base64"), banco: cuerpo.banco || "auto" }); }
  catch (e) { return { error: e.message }; }
  const g = r.grupos.find(x => x.clave === cuerpo.grupo) || (r.grupos.length === 1 ? r.grupos[0] : null);
  if (!g) return { error: "Elija la cuenta del estado." };
  return { nombre: nombreDelExcel(r, g), base64: excelParaOdoo(g.movimientos).toString("base64"), movimientos: g.total };
}
export const bancos = () => BANCOS;

export async function vistaPrevia({ corridas, db, cuerpo }) {
  const r = await preparar({ corridas, db, cuerpo });
  if (r.error) return r;
  const { movimientos, ...resto } = r;
  return { ...resto, total: movimientos.length, movimientos: movimientos.slice(0, 40), ultimos: movimientos.length > 40 ? movimientos.slice(-5) : [] };
}

export async function importar({ corridas, db, cuerpo, quien }) {
  const r = await preparar({ corridas, db, cuerpo });
  if (r.error) return r;
  const d = r.diario;
  const x = db.registrarExtracto({ companiaId: d.companiaId, compania: d.compania, diarioId: d.id, diario: d.nombre, cuentaId: d.cuentaId, moneda: d.moneda,
    archivo: String(cuerpo.archivo.nombre || "").slice(0, 200), formato: r.formato, desde: r.desde, hasta: r.hasta,
    saldoInicial: r.saldoInicial, saldoFinal: r.saldoFinal, cuadra: r.cuadra }, r.movimientos, quien);
  return { extracto: db.extracto(x.id), nuevos: x.nuevos, repetidos: x.repetidos, avisos: r.avisos };
}
