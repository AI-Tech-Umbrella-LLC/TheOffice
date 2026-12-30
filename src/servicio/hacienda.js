// Declaraciones de Hacienda: el ciclo de vida de cada una y lo que el plugin y las personas hacen con ella.
//
//   preparada → revisada (juez de IA, opcional) → cargada (el plugin la dejó como borrador en el
//   portal y releyó cada casilla) → aprobada (una persona, con su nombre) → presentada (número que
//   dio el portal; el clic de presentar lo da la persona). rechazada vuelve a preparada en la corrida
//   siguiente. Nada aquí escribe en Odoo ni entra al portal.
//
//   Rectificativas (pedido de Victor, dic-2026): una declaración ya presentada se rectifica con una fila nueva
//   ligada a la original (tipo 'rectificativa', rectifica_id) que guarda las cifras de las dos versiones. El plugin
//   solo toca «Rectificar» en el portal cuando la rectificativa tiene la autorización de DOS personas distintas con
//   sesión (autorizaciones); con una, se detiene y avisa. Después sigue el ciclo normal: cargada → aprobada →
//   presentada (presentar sigue siendo el clic de la persona). La Oficina puede prepararla para un periodo ya
//   presentado aunque el periodo de trabajo vaya más atrás (corrida parcial: --mes y --empresa).
//
// El juez tiene dos capas: las reglas (src/lib/hacienda.js, siempre) y un modelo de lenguaje que lee
// el paquete y dice en palabras qué le parece raro. El modelo no cambia cifras: solo puede dejar el
// semáforo igual o ponerlo peor.
import { paquete150, paqueteRenta, esRenta, RENTA, juezDeReglas, comparar, semaforoDe, FORMULARIOS, r2, fichaParaPaquete, TARIFAS, tipoDeFactor, tarifaAplicada, distribucionDeVentas, SIN_IVA } from "../lib/hacienda.js";
import { leerCSV, leerMonto } from "../lib/diferidos.js";
import { horaLocal } from "../lib/meses.js";

const API = "https://api.anthropic.com/v1/messages";
const PEOR = { verde: 0, amarillo: 1, rojo: 2 };
const peor = (a, b) => (PEOR[b] > PEOR[a] ? b : a);
const colones = x => Math.round(Number(x) || 0).toLocaleString("es-CR");
const esc = s => String(s ?? "").replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));

// Vuelve a armar el paquete con los ajustes guardados (sin Odoo) y lo vuelve a juzgar por reglas.
export function recalcular({ db, id }) {
  const d = db.declaracion(id);
  if (!d) return { error: "No existe esa declaración." };
  const aj = d.ajustes || {}, p = d.paquete;
  let nuevo;
  if (d.impuesto === "150") {
    const ficha = fichaParaPaquete(db.fichaIva ? db.fichaIva(d.compania_id) : null);   // la ficha pudo cambiar desde la corrida
    nuevo = paquete150({ compania: d.compania, companiaId: d.compania_id, periodo: d.periodo, agregados: p.fuentes || [], extra: { ...p.extra, ficha, proporcion: aj.proporcion ?? null, saldoAFavorAnterior: aj.saldoAnterior ?? p.extra?.saldoAFavorAnterior ?? 0, fuenteSaldoAnterior: aj.saldoAnterior != null ? "indicado a mano" : p.extra?.fuenteSaldoAnterior } });
  }
  else if (esRenta(d.impuesto)) nuevo = paqueteRenta({ impuesto: d.impuesto, compania: d.compania, companiaId: d.compania_id, periodo: d.periodo, saldos: p.fuentes || [], extra: { ...p.extra, tarifaPendiente: undefined, porTramos: undefined, tarifa: aj.tarifa ?? (d.impuesto === "102" ? p.extra?.tarifa ?? 30 : undefined), creditos: aj.creditos ?? p.extra?.creditos ?? 0, pagosParciales: aj.pagosParciales ?? p.extra?.pagosParciales ?? 0, retenciones: aj.retenciones ?? p.extra?.retenciones ?? 0 } });
  else return { ok: true, sinCambio: true };
  nuevo.fuentes = p.fuentes;
  const juez = juezDeReglas(nuevo);
  db.reemplazarPaqueteDeclaracion(id, nuevo, juez);
  return { ok: true, paquete: nuevo, juez };
}

// Lo que impide aprobar una declaración aunque se quiera aprobar «en rojo con nota» (Error 70 del log del 30-dic):
// una renta con el impuesto pendiente no es un cero, es un dato que falta.
export function motivoNoAprobar(d) {
  if (esRenta(d.impuesto) && d.paquete?.extra?.tarifaPendiente)
    return d.impuesto === "101"
      ? "No se puede aprobar: el impuesto de este formulario 101 está pendiente. Falta la tabla de tramos del periodo (o la tarifa en Ajustes)."
      : "No se puede aprobar: el impuesto de este formulario 103 está pendiente. Ponga en Ajustes la tarifa (0 si la entidad no está sujeta).";
  return null;
}

export function ajustar({ db, id, ajustes, quien }) {
  const permitidos = ["proporcion", "saldoAnterior", "tarifa", "pagosParciales", "retenciones", "creditos"];
  const limpio = {};
  for (const k of permitidos) if (k in (ajustes || {})) {
    const v = ajustes[k];
    if (v == null || v === "") { limpio[k] = null; continue; }
    const n = Number(String(v).replace(",", "."));
    if (!Number.isFinite(n) || n < 0) return { error: `${k}: tiene que ser un número.` };
    if ((k === "proporcion" || k === "tarifa") && n > 100) return { error: `${k}: es un porcentaje.` };
    limpio[k] = n;
  }
  if (!db.ajustarDeclaracion(id, limpio, quien)) return { error: "La declaración ya no se puede ajustar (está cargada, aprobada o presentada)." };
  return recalcular({ db, id });
}

// --- El juez de IA. Lee el paquete y las observaciones de las reglas; responde JSON. ---
const SISTEMA_JUEZ = `Sos el revisor de declaraciones de impuestos de un despacho contable en Costa Rica. Te dan el paquete de una declaración de TRIBU-CR (IVA formulario 150, renta 101, 102 o 103 según el tipo de contribuyente, o informativa 270) armado desde la contabilidad en Odoo, con sus casillas, el rastro de cada cifra y lo que ya observó el juez de reglas.
Tu trabajo es SOLO revisar y marcar. No podés cambiar ninguna cifra ni proponer otra. Buscá: incoherencias entre casillas, proporciones raras entre ventas y compras, una tarifa con base pero sin impuesto (o al revés), meses con cambios bruscos, señales de documentos faltantes, y cualquier cosa que un contador querría ver antes de presentar.
Respondé ÚNICAMENTE un JSON con esta forma, sin texto alrededor:
{"semaforo":"verde|amarillo|rojo","resumen":"una o dos frases","observaciones":[{"nivel":"critico|alto|info","texto":"..."}]}
Reglas: "rojo" solo si creés que NO debe presentarse así; "amarillo" si alguien tiene que mirar algo antes; "verde" si no ves nada. No repitas lo que ya dijo el juez de reglas; agregá lo que falte. Escribí en español de Costa Rica, con cifras en colones.`;

export async function juezIA({ db, cfg, id, quien, fetchImpl = globalThis.fetch }) {
  if (!cfg.CLAUDE_API_KEY) return { error: "Sin CLAUDE_API_KEY: el juez de IA no está disponible; queda el de reglas." };
  const d = db.declaracion(id);
  if (!d) return { error: "No existe esa declaración." };
  const reglas = juezDeReglas(d.paquete);
  const entrada = { impuesto: d.impuesto, formulario: d.paquete.formulario, compania: d.compania, periodo: d.periodo,
    casillas: d.paquete.casillas.map(c => ({ id: c.id, etiqueta: c.etiqueta, monto: c.monto, ...(c.tasa ? { tasa: c.tasa } : {}), documentos: (c.rastro || []).reduce((t, r) => t + (r.documentos || 0), 0) || undefined })),
    totales: d.paquete.totales, contexto: { mesAnterior: d.paquete.extra?.anterior || null, borradores: d.paquete.extra?.borradores || 0, proporcionCalculada: d.paquete.extra?.proporcionCalculada, filas: d.paquete.filas?.slice(0, 30) },
    juezDeReglas: reglas.observaciones };
  const modelo = cfg.HACIENDA_JUEZ_MODELO || cfg.DIRECTOR_MODELO || "claude-sonnet-5-5";
  const res = await fetchImpl(API, { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": cfg.CLAUDE_API_KEY, "anthropic-version": "2023-06-01", ...(cfg.CLAUDE_WORKSPACE_ID ? { "anthropic-workspace-id": cfg.CLAUDE_WORKSPACE_ID } : {}) },
    body: JSON.stringify({ model: modelo, max_tokens: 1500, system: SISTEMA_JUEZ, messages: [{ role: "user", content: JSON.stringify(entrada) }] }) });
  const j = await res.json();
  if (!res.ok) return { error: `API de Claude: ${j.error?.message || res.status}` };
  const texto = (j.content || []).filter(c => c.type === "text").map(c => c.text).join("");
  let ia;
  try { ia = JSON.parse(texto.replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, "$1")); } catch { return { error: "El juez de IA no respondió en el formato esperado.", texto: texto.slice(0, 500) }; }
  const semIA = ["verde", "amarillo", "rojo"].includes(ia.semaforo) ? ia.semaforo : "amarillo";
  const observaciones = [...reglas.observaciones, ...(Array.isArray(ia.observaciones) ? ia.observaciones : []).filter(o => o && o.texto).map(o => ({ regla: "ia", nivel: ["critico", "alto", "info"].includes(o.nivel) ? o.nivel : "info", texto: String(o.texto).slice(0, 400) }))];
  const juez = { semaforo: peor(reglas.semaforo, semIA), observaciones, ia: { modelo, fecha: new Date().toISOString(), resumen: String(ia.resumen || "").slice(0, 500), semaforo: semIA } };
  db.juzgarDeclaracion(id, juez, quien);
  return { ok: true, juez };
}

// --- La ficha de IVA de cada cliente (lo que no sale de Odoo y vale todo el año) ---
const TARIFAS_IDS = new Set(["13", "4", "2", "1", "05", "0cd", "ex", "0sd"]);
const TIPOS_FACTOR = ["prorrata", "tarifa reducida", "pleno", "prorrata y tarifa reducida"];
export function guardarFicha({ db, companiaId, datos, quien, companias = [] }) {
  const cia = Number(companiaId);
  const d = datos || {};
  const limpio = {};
  const conocida = companias.find(c => c.id === cia), prev = db.fichaIva(cia);
  limpio.compania = String(d.compania || prev?.compania || conocida?.name || conocida?.nombre || "").trim();
  if (!limpio.compania) return { error: "Falta el nombre de la compañía." };
  if ("nombre_ovi" in d) limpio.nombre_ovi = String(d.nombre_ovi || "").trim() || null;
  if ("fuente" in d) { if (!["odoo", "resumen"].includes(d.fuente)) return { error: "fuente: odoo o resumen." }; limpio.fuente = d.fuente; }
  if ("factor" in d) {
    if (d.factor == null || d.factor === "") limpio.factor = null;
    else { const n = Number(String(d.factor).replace(",", ".")); if (!Number.isFinite(n) || n < 0 || n > 100) return { error: "factor: porcentaje entre 0 y 100 (vacío = se calcula como el portal)." }; limpio.factor = n; }
  }
  if ("factor_tipo" in d) { if (d.factor_tipo && !TIPOS_FACTOR.includes(d.factor_tipo)) return { error: `factor_tipo: ${TIPOS_FACTOR.join(", ")}.` }; limpio.factor_tipo = d.factor_tipo || null; }
  if ("factor_anio" in d) { if (d.factor_anio && !/^\d{4}$/.test(String(d.factor_anio))) return { error: "factor_anio: AAAA." }; limpio.factor_anio = d.factor_anio ? String(d.factor_anio) : null; }
  if ("ventas_sin_iva" in d) {
    const v = d.ventas_sin_iva && typeof d.ventas_sin_iva === "object" ? d.ventas_sin_iva : {};
    for (const [k, val] of Object.entries(v)) { if (!["ex", "0sd", "0cd"].includes(k)) return { error: `ventas_sin_iva: clases ex, 0sd, 0cd.` }; if (val && !["con", "sin"].includes(val)) return { error: "ventas_sin_iva: con o sin (derecho a crédito)." }; }
    limpio.ventas_sin_iva = Object.fromEntries(Object.entries(v).filter(([, val]) => val));
  }
  // particularidades se funde con lo que ya había (la pantalla manda solo «notas»; el plugin, lo suyo): una clave en null
  // borra esa particularidad; para vaciar todo, mandar particularidades: {} junto con reemplazar_particularidades: true.
  if ("particularidades" in d) {
    const nuevas = d.particularidades && typeof d.particularidades === "object" ? d.particularidades : {};
    limpio.particularidades = d.reemplazar_particularidades ? nuevas : { ...(prev?.particularidades || {}), ...nuevas };
    for (const k of Object.keys(limpio.particularidades)) if (limpio.particularidades[k] === null) delete limpio.particularidades[k];
  }
  // Errores 32–33: reglas por proveedor y por cliente para lo que no lleva IVA: { proveedores: { "<cédula o id>": ex|0sd|0cd|exo },
  // clientes: { …: ex|0sd|0cd }, "*" = todos. Se guardan dentro de particularidades.sinIva y se funden con lo que ya había.
  if ("sin_iva" in d) {
    const r = d.sin_iva && typeof d.sin_iva === "object" ? d.sin_iva : {};
    const previas = (limpio.particularidades || prev?.particularidades || {}).sinIva || {};
    const out = { proveedores: { ...(previas.proveedores || {}) }, clientes: { ...(previas.clientes || {}) } };
    for (const grupo of ["proveedores", "clientes"]) for (const [k, val] of Object.entries(r[grupo] || {})) {
      const clave = String(k).trim().replace(/[-\s]/g, ""); if (!clave) continue;
      if (val == null || val === "") { delete out[grupo][clave]; continue; }
      if (!SIN_IVA[String(val).toLowerCase().trim()]) return { error: `sin_iva.${grupo}: ex (exenta), 0sd (no sujeta / sin derecho), 0cd (con derecho)${grupo === "proveedores" ? ", exo (exoneración propia)" : ""}.` };
      if (grupo === "clientes" && SIN_IVA[String(val).toLowerCase().trim()] === "exo") return { error: "sin_iva.clientes: exo solo aplica a compras." };
      out[grupo][clave] = SIN_IVA[String(val).toLowerCase().trim()];
    }
    limpio.particularidades = { ...(limpio.particularidades || prev?.particularidades || {}), sinIva: out };
  }
  // Errores 34–36: lo que el portal pregunta y Odoo no sabe, en particularidades
  const partic = () => (limpio.particularidades || prev?.particularidades || {});
  if ("ventas_anio_anterior" in d) {
    const v = d.ventas_anio_anterior;
    if (!v) limpio.particularidades = { ...partic(), ventasAnioAnterior: null };
    else {
      if (typeof v !== "object" || !v.por_tarifa || typeof v.por_tarifa !== "object") return { error: "ventas_anio_anterior: { anio: AAAA, por_tarifa: { '13': colones, '4': …, 'ex': …, '0sd': …, '0cd': … } }." };
      if (v.anio && !/^\d{4}$/.test(String(v.anio))) return { error: "ventas_anio_anterior.anio: AAAA." };
      const porTarifa = {};
      for (const [t, m] of Object.entries(v.por_tarifa)) { const id = String(t).replace(/^v/, ""); if (!TARIFAS_IDS.has(id)) return { error: `ventas_anio_anterior.por_tarifa: tarifas 13, 4, 2, 1, 05, 0cd, ex, 0sd (vino «${t}»).` }; const n = leerMonto(m); if (!Number.isFinite(n) || n < 0) return { error: `ventas_anio_anterior.por_tarifa.${t}: colones, cero o más.` }; if (n > 0) porTarifa[id] = n; }
      limpio.particularidades = { ...partic(), ventasAnioAnterior: { anio: v.anio ? String(v.anio) : null, porTarifa } };
    }
  }
  if ("destino_compras" in d) {
    const v = String(d.destino_compras || "").toLowerCase().trim();
    if (v && !["si", "sí", "no"].includes(v)) return { error: "destino_compras: si o no («¿Conoce a qué tipo de ventas destinó las compras?»)." };
    limpio.particularidades = { ...partic(), destinoCompras: v ? (v === "no" ? "no" : "si") : null };
  }
  if ("ventas_exentas_fijas" in d) {
    const n = d.ventas_exentas_fijas == null || d.ventas_exentas_fijas === "" ? 0 : leerMonto(d.ventas_exentas_fijas);
    if (!Number.isFinite(n) || n < 0) return { error: "ventas_exentas_fijas: colones, cero o más (0 = ninguna)." };
    limpio.particularidades = { ...partic(), ventasExentasFijas: n || null };
  }
  // Error 31: empresas relacionadas del cliente (cédula o id del contacto en Odoo) y documentos que no se declaran por
  // decisión del cliente (documento, nota y quién lo autorizó: sin nota o sin autorización no se acepta).
  if ("relacionadas" in d) {
    const v = d.relacionadas == null || d.relacionadas === "" ? [] : Array.isArray(d.relacionadas) ? d.relacionadas : String(d.relacionadas).split(/[,;\n]/);
    const lista = [...new Set(v.map(x => String(x).replace(/[^\dA-Za-z]/g, "")).filter(Boolean))];
    limpio.particularidades = { ...partic(), relacionadas: lista.length ? lista : null };
  }
  if ("excluidas_por_cliente" in d) {
    const v = Array.isArray(d.excluidas_por_cliente) ? d.excluidas_por_cliente : d.excluidas_por_cliente ? [d.excluidas_por_cliente] : [];
    const lista = [];
    for (const e of v) {
      const documento = String(e?.documento || "").trim(), nota = String(e?.nota || "").trim().slice(0, 500), autorizo = String(e?.autorizo || "").trim().slice(0, 120);
      if (!documento || !nota || !autorizo) return { error: "excluidas_por_cliente: cada documento lleva documento, nota y autorizo (quién lo autorizó)." };
      lista.push({ documento, nota, autorizo, registro: e.registro || quien || null, fecha: e.fecha || new Date().toISOString().slice(0, 10) });
    }
    limpio.particularidades = { ...partic(), excluidasPorCliente: lista.length ? lista : null };
  }
  // Error 30 (corrección): agencias aduanales del cliente (id del contacto en Odoo o cédula). Sus documentos sin clave
  // que traen IVA entran como crédito candidato de importación (se concilia contra el DUA).
  if ("agencias_aduanales" in d) {
    const v = d.agencias_aduanales == null || d.agencias_aduanales === "" ? [] : Array.isArray(d.agencias_aduanales) ? d.agencias_aduanales : String(d.agencias_aduanales).split(/[,;\n]/);
    const lista = [...new Set(v.map(x => String(x).replace(/[^\dA-Za-z]/g, "")).filter(Boolean))];
    limpio.particularidades = { ...partic(), agenciasAduanales: lista.length ? lista : null };
  }
  // «Otros cargos» de la agencia = IVA del DUA (Victor, 15-dic): en la factura electrónica de la agencia el IVA pagado en
  // aduana viene como cargo sin impuesto; con la marca, esas líneas entran como crédito de importación al 13 %.
  if ("otros_cargos_agencia_iva" in d) {
    const v = d.otros_cargos_agencia_iva, si = v === true || /^(si|sí|s|true|1|x)$/i.test(String(v ?? "").trim());
    limpio.particularidades = { ...partic(), otrosCargosAgenciaIva: si || null };
  }
  // Compañía excluida (Victor, 15-dic): compañías de prueba o basura en Odoo, o que la firma no declara. «si» o el
  // motivo en texto la excluye de Hacienda por completo; «no» o vacío la vuelve a incluir.
  // Formulario de renta del cliente (Error 65): 101 persona física, 102 sociedad, 103 persona pública; vacío = automático
  // (por el tipo de identificación en Odoo). Rige desde la corrida siguiente de Hacienda.
  if ("formulario_renta" in d) {
    const v = String(d.formulario_renta ?? "").trim();
    if (v && !RENTA.includes(v)) return { error: "formulario_renta: 101 (persona física), 102 (sociedad), 103 (persona pública) o vacío para automático." };
    limpio.particularidades = { ...partic(), formularioRenta: v || null };
  }
  // Mes de cierre del ejercicio fiscal del cliente (Error 75 del log del 30-dic): 1–12; vacío = lo que diga Odoo (o diciembre).
  if ("cierre_fiscal" in d) {
    const v = String(d.cierre_fiscal ?? "").trim(), n = Number(v);
    if (v && !(Number.isInteger(n) && n >= 1 && n <= 12)) return { error: "cierre_fiscal: el mes en que cierra el ejercicio, de 1 a 12 (9 = setiembre), o vacío para tomarlo de Odoo." };
    limpio.particularidades = { ...partic(), cierreFiscal: v ? n : null };
  }
  if ("excluida" in d) {
    const v = d.excluida, txt = String(v ?? "").trim(), no = v === false || v == null || /^(no|n|false|0)$/i.test(txt) || txt === "";
    limpio.particularidades = { ...partic(), excluida: no ? null : /^(si|sí|s|true|1|x)$/i.test(txt) || v === true ? true : txt.slice(0, 200) };
  }
  if ("saldo_favor" in d) { const n = leerMonto(d.saldo_favor ?? 0); if (!Number.isFinite(n) || n < 0) return { error: "saldo_favor: colones, cero o más." }; limpio.saldo_favor = n; if (!("saldo_confirmado_en" in d)) limpio.saldo_confirmado_en = prev?.saldo_confirmado_en || null; }
  if ("saldo_confirmado_en" in d) { if (d.saldo_confirmado_en && !/^\d{4}-\d{2}$/.test(String(d.saldo_confirmado_en))) return { error: "saldo_confirmado_en: periodo AAAA-MM." }; limpio.saldo_confirmado_en = d.saldo_confirmado_en || null; }
  if ("saldo_fuente" in d) limpio.saldo_fuente = String(d.saldo_fuente || "").slice(0, 200) || null;
  if ("notas" in d) limpio.notas = String(d.notas || "").slice(0, 2000) || null;
  const f = db.guardarFichaIva(cia, limpio, quien);
  // las declaraciones abiertas de ese cliente se recalculan con la ficha nueva
  const recalculadas = [];
  for (const dec of db.declaraciones({ companiaId: cia, impuesto: "150" }).filter(x => ["preparada", "revisada", "rechazada"].includes(x.estado))) { recalcular({ db, id: dec.id }); recalculadas.push(dec.id); }
  return { ok: true, ficha: f, recalculadas: recalculadas.length };
}
// DUA de importación (revisión de Victor, 15-dic): la lista mensual del cliente, en CSV. Columnas: dua (o numero),
// fecha (AAAA-MM-DD o DD/MM/AAAA), iva (colones; opcional), notas. mes = AAAA-MM de la lista (por omisión, el del periodo).
export function importarDuas({ db, companiaId, texto, mes = null, quien, probar = false }) {
  const cia = Number(companiaId); if (!cia) return { error: "Falta la compañía." };
  const filas = leerCSV(texto);
  if (!filas.length) return { error: "El archivo no tiene filas (¿tiene la fila de encabezados?)." };
  const mesOrigen = String(mes || "").trim() || new Date().toISOString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(mesOrigen)) return { error: "mes: AAAA-MM." };
  const valida = f => { const [a, m, d] = f.split("-").map(Number); return m >= 1 && m <= 12 && d >= 1 && d <= 31 && a >= 2000 ? f : null; };
  const fechaISO = v => { const t = String(v || "").trim(); const m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/); if (m) return valida(`${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`); return /^\d{4}-\d{2}-\d{2}/.test(t) ? valida(t.slice(0, 10)) : null; };
  const ok = [], errores = [];
  for (const f of filas) {
    const numero = String(f.dua || f.numero || f.numero_dua || f.no_dua || f.declaracion || "").trim();
    if (!numero) { errores.push({ fila: f._fila, errores: ["Falta el número de DUA (columna dua)."] }); continue; }
    const fecha = fechaISO(f.fecha || f.fecha_dua);
    if ((f.fecha || f.fecha_dua) && !fecha) { errores.push({ fila: f._fila, errores: ["fecha: AAAA-MM-DD o DD/MM/AAAA."] }); continue; }
    const ivaTxt = f.iva || f.iva_dua || f.impuesto || "";
    const iva = ivaTxt === "" ? null : leerMonto(ivaTxt);
    if (iva != null && !Number.isFinite(iva)) { errores.push({ fila: f._fila, errores: ["iva: colones."] }); continue; }
    ok.push({ numero, fecha, iva: iva == null ? null : r2(iva), notas: String(f.notas || "").trim() || null });
  }
  if (probar) return { ok: true, probar: true, filas: ok.length, errores, muestra: ok.slice(0, 5) };
  const r = db.cargarDuas(cia, ok, mesOrigen, quien);
  return { ok: true, mes: mesOrigen, ...r, errores };
}
// Las listas de DUA del cliente con su estado, y un resumen para la ficha.
export function duasDe({ db, companiaId = null, estado = null }) {
  const lista = db.duas({ companiaId, estado });
  const hoy = new Date().toISOString().slice(0, 10);
  return lista.map(d => ({ ...d, mesesPendiente: d.estado === "pendiente" ? Math.max(0, mesesEntre(d.mes_origen, hoy.slice(0, 7))) : 0 }));
}
const mesesEntre = (a, b) => (Number(String(b).slice(0, 4)) - Number(String(a).slice(0, 4))) * 12 + Number(String(b).slice(5, 7)) - Number(String(a).slice(5, 7));

// El factor del año siguiente que la Oficina calculó en diciembre (viene en el paquete) y lo que dice la ficha.
export function fichasConFactor({ db, companias = [] }) {
  const fichas = new Map(db.fichasIva().map(f => [f.compania_id, f]));
  const ultimas = new Map();
  for (const d of db.declaraciones({ impuesto: "150" })) if (!ultimas.has(d.compania_id)) ultimas.set(d.compania_id, d);   // vienen por periodo DESC
  const ids = new Set([...fichas.keys(), ...ultimas.keys(), ...companias.map(c => c.id)]);
  return [...ids].map(id => {
    const f = fichas.get(id) || null, d = ultimas.get(id) || null, p = d?.paquete;
    return { companiaId: id, compania: f?.compania || d?.compania || companias.find(c => c.id === id)?.name || String(id), ficha: f, ultimaDeclaracion: d ? { periodo: d.periodo, estado: d.estado, semaforo: d.juez?.semaforo || null } : null,
      calculado: p ? { factor: p.totales.proporcion, tipo: p.totales.tipoFactor, fuente: p.extra?.fuenteDistribucion || null, periodo: d.periodo } : null,
      factorSiguiente: p?.extra?.factorSiguiente || null, saldoEsperado: p ? p.totales.favor : null };
  }).sort((a, b) => a.compania.localeCompare(b.compania));
}

// --- Carril alterno: un resumen por cliente (CSV) para los que no salen de Odoo ---
// Columnas (una fila por compañía y periodo): compania, periodo, y las casillas por tarifa:
//   ventas_13, ventas_4, ventas_2, ventas_1, ventas_05, ventas_0cd (con derecho), ventas_exentas, ventas_0sd (sin derecho), ventas_exoneradas,
//   compras_13, compras_4, compras_2, compras_1, compras_05, compras_exentas, compras_exoneradas; opcional iva_13… si el reporte trae el IVA (si no, base × tasa).
// El paquete que sale es el mismo que arma el agente desde Odoo: pasa por el juez, el plugin y la aprobación igual.
const COL = { ventas: { "13": ["ventas_13", "v13"], "4": ["ventas_4", "v4"], "2": ["ventas_2", "v2"], "1": ["ventas_1", "v1"], "05": ["ventas_05", "ventas_0_5", "v05"], "0cd": ["ventas_0cd", "ventas_0_con_derecho", "exportaciones", "v0cd"], "ex": ["ventas_exentas", "exentas", "vex"], "0sd": ["ventas_0sd", "ventas_no_sujetas", "no_sujetas", "v0sd"] },
  compras: { "13": ["compras_13", "c13"], "4": ["compras_4", "c4"], "2": ["compras_2", "c2"], "1": ["compras_1", "c1"], "05": ["compras_05", "compras_0_5", "c05"], "ex": ["compras_exentas", "compras_sin_iva", "cex"], "0cd": ["compras_0cd", "c0cd"] } };
const col = (fila, nombres) => { for (const n of nombres) if (fila[n] != null && String(fila[n]).trim() !== "") return leerMonto(fila[n]); return null; };
export function importarResumen({ db, texto, periodo = null, quien, companias = [], probar = false }) {
  const filas = leerCSV(texto);
  if (!filas.length) return { error: "El archivo no tiene filas (¿tiene la fila de encabezados?)." };
  const ok = [], errores = [];
  for (const f of filas) {
    const nombre = String(f.compania || f.compañia || f.cliente || f.empresa || "").trim();
    const per = String(f.periodo || periodo || "").trim();
    const e = [];
    if (!nombre) e.push("Falta la compañía.");
    if (!/^\d{4}-\d{2}$/.test(per)) e.push("Periodo: AAAA-MM (en la columna periodo o al importar).");
    const agregados = [];
    for (const [uso, mapa] of [["sale", COL.ventas], ["purchase", COL.compras]]) for (const [tarifa, nombres] of Object.entries(mapa)) {
      const base = col(f, nombres); if (base == null) continue;
      const t = Object.values(TARIFAS).find(x => x.id === tarifa);
      const ivaCol = col(f, nombres.map(n => n.replace(/^(ventas|compras)_/, "iva_$1_")));
      agregados.push({ impuestoId: null, nombre: `${uso === "sale" ? "ventas" : "compras"} ${t.etiqueta} (resumen subido)`, tarifa, tasa: t.tasa, derecho: t.derecho, noAcreditable: false, uso, base: r2(base), impuesto: r2(ivaCol != null ? ivaCol : base * t.tasa / 100), documentos: 0, exoBase: 0, exoImpuesto: 0, documentosExonerados: 0 });
    }
    const exoV = col(f, ["ventas_exoneradas", "vexo"]), exoC = col(f, ["compras_exoneradas", "cexo"]);
    if (exoV) agregados.push({ impuestoId: null, nombre: "ventas a clientes exonerados (resumen subido)", tarifa: "13", tasa: 13, derecho: true, noAcreditable: false, uso: "sale", base: r2(exoV), impuesto: 0, documentos: 0, exoBase: r2(exoV), exoImpuesto: r2(exoV * 0.13), documentosExonerados: 0 });
    if (exoC) agregados.push({ impuestoId: null, nombre: "compras con exoneración propia (resumen subido)", tarifa: "13", tasa: 13, derecho: true, noAcreditable: false, uso: "purchase", base: r2(exoC), impuesto: 0, documentos: 0, exoBase: r2(exoC), exoImpuesto: 0, documentosExonerados: 0 });
    if (!agregados.length) e.push("Sin cifras: hace falta al menos una columna de ventas o compras por tarifa.");
    if (e.length) { errores.push({ fila: f._fila, errores: e }); continue; }
    const norm = x => String(x).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
    const conocida = companias.find(c => norm(c.name || c.nombre) === norm(nombre)) || companias.filter(c => norm(c.name || c.nombre).includes(norm(nombre)));
    let companiaId, compania, fuente;
    if (conocida && !Array.isArray(conocida)) { companiaId = conocida.id; compania = conocida.name || conocida.nombre; fuente = "odoo"; }
    else if (Array.isArray(conocida) && conocida.length === 1) { companiaId = conocida[0].id; compania = conocida[0].name || conocida[0].nombre; fuente = "odoo"; }
    else if (Array.isArray(conocida) && conocida.length > 1) { errores.push({ fila: f._fila, errores: [`«${nombre}» calza con ${conocida.length} compañías de Odoo: escriba el nombre completo.`] }); continue; }
    else { companiaId = probar ? null : db.clienteExterno(nombre, quien); compania = nombre; fuente = "resumen"; }
    ok.push({ fila: f._fila, companiaId, compania, periodo: per, agregados, fuente, enOdoo: fuente === "odoo" });
  }
  const creadas = [];
  if (!probar) {
    const paquetes = ok.map(x => {
      const ficha = fichaParaPaquete(db.fichaIva(x.companiaId));
      const previa = db.declaracionAnterior(x.companiaId, "150", x.periodo);
      const saldoFicha = ficha && ficha.saldoConfirmadoEn && (!previa || ficha.saldoConfirmadoEn >= previa.periodo) ? ficha.saldoFavor : null;
      const p = paquete150({ compania: x.compania, companiaId: x.companiaId, periodo: x.periodo, agregados: x.agregados, extra: { fuente: "resumen", subidoPor: quien, fila: x.fila, ficha, saldoAFavorAnterior: saldoFicha ?? previa?.favor ?? 0, fuenteSaldoAnterior: saldoFicha != null ? "ficha del cliente" : previa ? `declaración ${previa.periodo} en la Oficina` : null } });
      p.fuentes = x.agregados; p.juez = juezDeReglas(p); return p;
    });
    // se guardan como si viniera del agente, pero con fuente «resumen»: la corrida de Odoo no las pisa
    const previas = new Map(paquetes.map(p => [p.companiaId + "|" + p.periodo, db.declaraciones({ companiaId: p.companiaId, periodo: p.periodo, impuesto: "150" })[0] || null]));
    for (const p of paquetes) {
      const prev = previas.get(p.companiaId + "|" + p.periodo);
      if (prev && !["preparada", "revisada", "rechazada"].includes(prev.estado)) { errores.push({ fila: p.extra.fila, errores: [`${p.compania} ${p.periodo} ya está ${prev.estado}: no se reemplaza.`] }); continue; }
      if (prev) { db.reemplazarPaqueteDeclaracion(prev.id, { ...p, juez: undefined }, p.juez); creadas.push(prev.id); }
      else { db.sincronizarDeclaraciones(null, [p]); creadas.push(db.declaraciones({ companiaId: p.companiaId, periodo: p.periodo, impuesto: "150" })[0].id); }
      if (p.extra.ficha?.fuente !== "resumen" && !db.fichaIva(p.companiaId)) db.guardarFichaIva(p.companiaId, { compania: p.compania, fuente: "resumen" }, quien);
    }
    db.auditar(quien, "importar", "declaracion", null, { filas: filas.length, creadas: creadas.length });
  }
  return { filas: filas.length, validas: ok.length, creadas: creadas.length, errores, vista: ok.slice(0, 100).map(x => ({ fila: x.fila, compania: x.compania, periodo: x.periodo, enOdoo: x.enOdoo, ventas: r2(x.agregados.filter(a => a.uso === "sale").reduce((t, a) => t + a.base, 0)), compras: r2(x.agregados.filter(a => a.uso === "purchase").reduce((t, a) => t + a.base, 0)) })) };
}

// --- Lo que el plugin reporta después de dejar el borrador en el portal ---
export function registrarCarga({ db, id, cuerpo, quien }) {
  const d = db.declaracion(id);
  if (!d) return { error: "No existe esa declaración.", codigo: 404 };
  if (!["preparada", "revisada", "cargada"].includes(d.estado)) return { error: `La declaración está ${d.estado}.`, codigo: 409 };
  if (d.desactualizada) return { error: "Las cifras cambiaron después de la última corrida: actualice la declaración antes de cargarla.", codigo: 409 };
  if (d.tipo === "rectificativa" && !autorizada(d)) return { error: `La rectificativa no tiene las ${AUTORIZACIONES_RECTIFICATIVA} autorizaciones: el plugin no debe tocar «Rectificar» ni digitarla.`, codigo: 409 };
  const campos = cuerpo.campos && typeof cuerpo.campos === "object" ? cuerpo.campos : {};
  const prellenado = cuerpo.prellenado && typeof cuerpo.prellenado === "object" ? cuerpo.prellenado : null;
  const toleranciaCredito = Number(cuerpo.toleranciaCredito) || 5;
  const diferencias = comparar(d.paquete, campos, { toleranciaCredito });
  const difPrellenado = prellenado ? comparar(d.paquete, prellenado, { toleranciaCredito }) : null;
  const faltan = d.paquete.casillas.filter(c => c.resultado || c.total).filter(c => !(c.id in campos)).map(c => c.id);
  const carga = { fecha: new Date().toISOString(), quien, campos, prellenado, diferencias, difPrellenado, faltan, capturas: Array.isArray(cuerpo.capturas) ? cuerpo.capturas.slice(0, 20) : [],
    borradorGuardado: cuerpo.borradorGuardado === true, notas: String(cuerpo.notas || "").slice(0, 1000), portal: cuerpo.portal || null };
  db.cargarDeclaracion(id, carga, quien);
  // la carga también es una revisión: lo que no calza baja el semáforo
  const j = d.juez || juezDeReglas(d.paquete);
  const obs = (j.observaciones || []).filter(o => o.regla !== "carga");
  if (diferencias.length) obs.push({ regla: "carga", nivel: "critico", texto: `${diferencias.length} casillas quedaron distintas en el portal: ${diferencias.slice(0, 3).map(x => `${x.etiqueta} (₡${colones(x.portal)} vs ₡${colones(x.paquete)})`).join("; ")}.` });
  if (!carga.borradorGuardado) obs.push({ regla: "carga", nivel: "alto", texto: "El plugin no confirmó que el borrador quedó guardado en el portal." });
  if (difPrellenado && difPrellenado.length) obs.push({ regla: "carga", nivel: "alto", texto: `${difPrellenado.length} casillas difieren del prellenado de Hacienda: ${difPrellenado.slice(0, 3).map(x => `${x.etiqueta} (Hacienda ₡${colones(x.portal)}, Odoo ₡${colones(x.paquete)})`).join("; ")}. Puede haber facturas que Hacienda tiene y Odoo no, o al revés.` });
  const nuevo = { ...j, observaciones: obs, semaforo: peor(semaforoDe(obs), j.ia ? j.ia.semaforo : "verde") };
  db.juzgarDeclaracion(id, nuevo, quien);
  return { ok: true, estado: "cargada", diferencias, difPrellenado, faltan, semaforo: nuevo.semaforo };
}

// --- Después de presentar: el número del acuse y lo que mostró el portal (saldo de la Cuenta Tributaria, retenciones, pago) ---
// El saldo a favor es un CONTROL, no una casilla: lo que diga la Cuenta Tributaria se anota en la ficha
// (libro de saldos) y se compara con lo que la Oficina esperaba; si no coincide, la declaración lo dice.
export function registrarPresentacion({ db, id, cuerpo, quien }) {
  const numero = String(cuerpo.numero || "").trim();
  if (!numero) return { error: "Falta el número de la declaración que dio el portal.", codigo: 400 };
  if (!db.presentarDeclaracion(id, { numero: numero.slice(0, 60), fecha: cuerpo.fecha || null }, quien)) return { error: "Solo se registra como presentada una declaración aprobada.", codigo: 409 };
  const d = db.declaracion(id);
  const num = k => (cuerpo[k] == null || cuerpo[k] === "" ? null : leerMonto(cuerpo[k]));
  const detalle = { numero, fecha: cuerpo.fecha || new Date().toISOString(), quien, impuestoPeriodo: num("impuestoPeriodo"), saldoFavorPeriodo: num("saldoFavorPeriodo"), saldoCuentaTributaria: num("saldoCuentaTributaria"), retenciones: num("retenciones"), montoPagar: num("montoPagar"), montoPagado: num("montoPagado"), pagadoEn: cuerpo.pagadoEn || null, acuse: cuerpo.acuse || null, notas: String(cuerpo.notas || "").slice(0, 1000) };
  const avisos = [];
  const esperado = d.paquete.totales;
  if (detalle.impuestoPeriodo != null && Math.abs(detalle.impuestoPeriodo - esperado.determinado) > 5) avisos.push(`El impuesto determinado del portal (₡${colones(detalle.impuestoPeriodo)}) no es el esperado (₡${colones(esperado.determinado)}).`);
  if (detalle.saldoCuentaTributaria != null && Math.abs(detalle.saldoCuentaTributaria - esperado.favor) > 5) avisos.push(`El saldo a favor que muestra la Cuenta Tributaria (₡${colones(detalle.saldoCuentaTributaria)}) no es el del libro de saldos de la Oficina (₡${colones(esperado.favor)}): revisar saldos migrados, retenciones o pagos parciales.`);
  if (detalle.retenciones) avisos.push(`Retenciones de tarjeta aplicadas por el portal: ₡${colones(detalle.retenciones)} (no están en Odoo; el pago final baja en ese monto).`);
  detalle.avisos = avisos;
  db.registrarPresentacionDetalle(id, detalle, quien);
  if (avisos.length) { const j = d.juez || juezDeReglas(d.paquete); db.juzgarDeclaracion(id, { ...j, observaciones: [...(j.observaciones || []).filter(o => o.regla !== "presentacion"), ...avisos.map(t => ({ regla: "presentacion", nivel: "alto", texto: t }))] }, quien); }
  return { ok: true, avisos, saldoRegistrado: detalle.saldoCuentaTributaria, siguiente: detalle.saldoCuentaTributaria == null ? "Anote también el saldo a favor que muestre la Cuenta Tributaria: es el control del saldo para el mes siguiente." : "El saldo quedó en la ficha del cliente para el periodo siguiente." };
}

// --- Notificación: un correo (borrador en Correos) con el resumen del periodo ---
export function notificar({ db, periodo, para, quien }) {
  const lista = db.declaraciones({ periodo, impuesto: "150" }).filter(d => d.periodo === periodo);
  if (!lista.length) return { error: `No hay declaraciones de IVA de ${periodo}.` };
  const fila = d => `<tr><td>${esc(d.compania)}</td><td style="text-align:right">${d.paquete.totales.pagar ? "₡" + colones(d.paquete.totales.pagar) : "—"}</td><td style="text-align:right">${d.paquete.totales.favor ? "₡" + colones(d.paquete.totales.favor) : "—"}</td><td>${esc(d.juez?.semaforo || "")}</td><td>${esc(d.estado)}${d.carga && d.carga.diferencias.length ? " · " + d.carga.diferencias.length + " dif." : ""}</td></tr>`;
  const total = r2(lista.reduce((t, d) => t + (d.paquete.totales.pagar || 0), 0));
  const observadas = lista.filter(d => d.juez && d.juez.semaforo !== "verde");
  const html = `<div style="font-family:sans-serif;font-size:14px;color:#222"><p>Las declaraciones de IVA de <b>${esc(periodo)}</b> están preparadas en la Oficina: ${lista.length} compañías, <b>₡${colones(total)}</b> a pagar en total.</p>
<table style="border-collapse:collapse;font-size:13px" border="1" cellpadding="5"><tr><th>Compañía</th><th>A pagar</th><th>A favor</th><th>Semáforo</th><th>Estado</th></tr>${lista.map(fila).join("")}</table>
${observadas.length ? `<p><b>Con observaciones (${observadas.length}):</b></p><ul>${observadas.map(d => `<li><b>${esc(d.compania)}</b>: ${(d.juez.observaciones || []).slice(0, 3).map(o => esc(o.texto)).join(" · ")}</li>`).join("")}</ul>` : "<p>Sin observaciones del juez.</p>"}
<p>Para aprobar entre a la Oficina → pestaña <b>Hacienda</b>. Presentar en TRIBU-CR sigue siendo un clic suyo por compañía.</p></div>`;
  const [id] = db.registrarCorreos(null, [{ frente: `hacienda:${periodo}`, para, asunto: `IVA ${periodo}: ${lista.length} declaraciones listas para revisar (₡${colones(total)})`, html, casos: lista.length, companias: lista.map(d => d.compania) }]);
  db.marcarNotificadas(lista.map(d => d.id));
  db.auditar(quien, "notificar", "declaracion", null, { periodo, para, declaraciones: lista.length });
  return { ok: true, correoId: id, declaraciones: lista.length, total };
}

// Resumen para la app, el Director y el plugin.
export function resumen(d) {
  return { id: d.id, impuesto: d.impuesto, formulario: FORMULARIOS[d.impuesto]?.nombre || d.impuesto, compania: d.compania, companiaId: d.compania_id, periodo: d.periodo, estado: d.estado,
    semaforo: d.juez?.semaforo || null, observaciones: (d.juez?.observaciones || []).length, ia: Boolean(d.juez?.ia), totales: d.paquete.totales, porValidar: Boolean(d.paquete.porValidar),
    desactualizada: Boolean(d.desactualizada), carga: d.carga ? { fecha: d.carga.fecha, diferencias: d.carga.diferencias.length, difPrellenado: d.carga.difPrellenado ? d.carga.difPrellenado.length : null, borradorGuardado: d.carga.borradorGuardado } : null,
    decidio: d.decidio, nota: d.nota, numero: d.numero_presentacion, presentadaEn: d.presentada_en, notificadaEn: d.notificada_en, actualizadaEn: d.actualizado_en || d.creado_en, decididoEn: d.decidido_en, creadoEn: d.creado_en,
    fuente: d.paquete.extra?.fuente || "odoo", nombreOvi: d.paquete.extra?.ficha?.nombreOvi || null, factor: d.paquete.totales.proporcion ?? null, tipoFactor: d.paquete.totales.tipoFactor || null, presentacion: d.presentacion || null,
    noAprobar: motivoNoAprobar(d), informativa: d.impuesto === "270",
    tipo: d.tipo || "original", ...(d.tipo === "rectificativa" ? { rectificaId: d.rectifica_id, motivo: d.motivo, autorizaciones: (d.autorizaciones || []).map(a => ({ quien: a.quien, cuando: a.cuando, nota: a.nota })), autorizada: autorizada(d), autorizacionesNecesarias: AUTORIZACIONES_RECTIFICATIVA,
      rectifica: d.paquete.extra?.rectifica ? { numero: d.paquete.extra.rectifica.numero, presentadaEn: d.paquete.extra.rectifica.presentadaEn, totales: d.paquete.extra.rectifica.totales } : null } : {}) };
}

// El flujo de un periodo, paso por paso y con quién lo hace: lo que la pestaña Hacienda muestra arriba
// para que se vea qué corre el agente, qué el juez, qué el plugin y qué queda en manos de una persona.
export function flujo(lista, { juezIA = false, plugin = null, ultimaCorrida = null } = {}) {
  const d150 = lista.filter(d => d.impuesto === "150");
  const n = f => d150.filter(f).length;
  const sem = s => n(d => d.juez?.semaforo === s);
  const conIA = n(d => d.juez?.ia), cargadas = n(d => d.carga), conDif = n(d => d.carga && d.carga.diferencias.length), aprobadas = n(d => ["aprobada", "presentada"].includes(d.estado)), presentadas = n(d => d.estado === "presentada"), rechazadas = n(d => d.estado === "rechazada"), notificadas = n(d => d.notificada_en);
  const pluginOk = plugin && plugin.cuando && Date.now() - new Date(plugin.cuando).getTime() < 15 * 60e3;
  const paso = (id, titulo, quien, estado, detalle) => ({ id, titulo, quien, estado, detalle });
  return [
    paso("preparar", "Preparar los paquetes desde Odoo", "agente Hacienda (automático, con los agentes del mes)", d150.length ? "hecho" : "pendiente", d150.length ? `${d150.length} declaraciones de IVA${ultimaCorrida ? ` · última corrida ${horaLocal(ultimaCorrida)} (hora de Costa Rica)` : ""}` : "Pulse «Preparar ahora» o corra los agentes del mes"),
    paso("juez", "Juez de reglas", "automático, en cada corrida", d150.length ? "hecho" : "pendiente", d150.length ? `${sem("verde")} en verde, ${sem("amarillo")} en amarillo, ${sem("rojo")} en rojo (el rojo frena)` : "—"),
    paso("ia", "Juez de IA", juezIA ? "automático al pedirlo por declaración (botón «Juez de IA»)" : "no disponible: falta CLAUDE_API_KEY", !juezIA ? "no-disponible" : conIA ? (conIA === d150.length ? "hecho" : "parcial") : "pendiente", juezIA ? `${conIA} de ${d150.length} con lectura de IA` : "—"),
    paso("revisar", "Revisión de cifras y ajustes (proporción, saldo anterior)", "contador, en la Oficina", n(d => d.ajustes && Object.keys(d.ajustes).length) ? "parcial" : "pendiente", `${n(d => d.ajustes && Object.keys(d.ajustes).length)} con ajustes guardados`),
    paso("cargar", "Dejar el borrador en TRIBU-CR y releer cada casilla", "plugin «Oficina Hacienda», desde la computadora de quien declara", cargadas ? (cargadas === d150.length ? "hecho" : "parcial") : "pendiente", `${cargadas} cargadas${pluginOk ? " · plugin conectado" : plugin ? " · plugin sin conexión reciente" : " · plugin nunca conectado"}`),
    paso("comparar", "Comparar lo releído con el paquete y con el prellenado", "automático al registrar la carga", cargadas ? (conDif ? "atencion" : "hecho") : "pendiente", cargadas ? `${conDif} con diferencias (bajan a rojo)` : "—"),
    paso("aprobar", "Aprobar con nombre", "contador (sesión personal; en rojo exige nota)", aprobadas ? (aprobadas === d150.length ? "hecho" : "parcial") : "pendiente", `${aprobadas} aprobadas${rechazadas ? `, ${rechazadas} rechazadas` : ""}`),
    paso("presentar", "Presentar (y pagar) en el portal", "siempre una persona; el plugin nunca toca Presentar", presentadas ? (presentadas === d150.length ? "hecho" : "parcial") : "pendiente", `${presentadas} presentadas`),
    paso("registrar", "Registrar el número de presentación", "plugin o a mano («Registrar como presentada»)", presentadas ? "hecho" : "pendiente", `${presentadas} con número`),
    paso("notificar", "Notificar el resumen del periodo", "contador («Notificar el resumen»); sale por correo si hay SMTP", notificadas ? "hecho" : "pendiente", notificadas ? `${notificadas} notificadas` : "—")
  ];
}
// Lo que el plugin puede cargar: pendiente, sin rojo, con cifras al día.
// Dos personas distintas (con sesión) tienen que autorizar una rectificativa antes de que el plugin la toque.
export const AUTORIZACIONES_RECTIFICATIVA = 2;
export const autorizada = d => d.tipo === "rectificativa" && new Set((d.autorizaciones || []).map(a => String(a.correo || a.quien).toLowerCase())).size >= AUTORIZACIONES_RECTIFICATIVA;
export const cargable = d => ["preparada", "revisada"].includes(d.estado) && d.juez?.semaforo !== "rojo" && !d.desactualizada && (d.tipo !== "rectificativa" || autorizada(d));

// --- Rectificativa de una declaración presentada ---
// Las cifras nuevas salen de Odoo: si la original ya tiene paquete_nuevo (una corrida posterior dio otras cifras),
// se usa ese; si no, se corre Hacienda solo para ese periodo y esa compañía (sin mover el periodo de trabajo).
export async function rectificar({ db, corridas = null, id, motivo, quien }) {
  const motivoLimpio = String(motivo || "").trim();
  if (!motivoLimpio) return { error: "Diga por qué se rectifica (queda en la auditoría y en la rectificativa).", codigo: 400 };
  let d = db.declaracion(id);
  if (!d) return { error: "No existe esa declaración.", codigo: 404 };
  if (d.tipo === "rectificativa") return { error: "Una rectificativa no se rectifica: rectifique la declaración original (o esta, cuando esté presentada).", codigo: 409 };
  if (d.estado !== "presentada") return { error: `Solo se rectifica una declaración presentada (esta está ${d.estado}).`, codigo: 409 };
  let corridaId = null, recalculada = false;
  if (!d.paquete_nuevo && corridas && d.paquete.extra?.fuente !== "resumen") {
    try { const r = await corridas.correr("hacienda", [`--mes=${d.periodo}`, `--empresa=${d.compania_id}`], { quienPide: quien }); corridaId = r.corridaId; recalculada = true; }
    catch (e) { return { error: `No se pudieron recalcular las cifras de ${d.periodo}: ${e.message}`, codigo: 502 }; }
    d = db.declaracion(id);
  }
  const base = d.paquete_nuevo || { ...d.paquete, juez: d.juez };
  const { juez, ...paquete } = base;
  const sinCambios = JSON.stringify(paquete.totales) === JSON.stringify(d.paquete.totales);
  const r = db.crearRectificativa(id, { paquete, juez: juez || juezDeReglas(paquete), motivo: motivoLimpio, quien });
  if (r.error) return r;
  const nueva = db.declaracion(r.id);
  const obs = [...(nueva.juez?.observaciones || []).filter(o => o.regla !== "rectificativa")];
  obs.push({ regla: "rectificativa", nivel: sinCambios ? "alto" : "info", texto: sinCambios
    ? `Rectificativa de la declaración N.º ${d.numero_presentacion || d.id}: las cifras de Odoo son las mismas que se presentaron. Si el cambio va por un ajuste (proporción, saldo anterior), hágalo aquí antes de autorizar; si no, recházela.`
    : `Rectificativa de la declaración N.º ${d.numero_presentacion || d.id} (presentada ${String(d.presentada_en || "").slice(0, 10)}): a pagar pasa de ₡${colones(d.paquete.totales.pagar)} a ₡${colones(paquete.totales.pagar)}, a favor de ₡${colones(d.paquete.totales.favor)} a ₡${colones(paquete.totales.favor)}. Hace falta la autorización de ${AUTORIZACIONES_RECTIFICATIVA} personas distintas antes de que el plugin la digite en el portal.` });
  db.reemplazarPaqueteDeclaracion(r.id, nueva.paquete, { ...(nueva.juez || {}), observaciones: obs, semaforo: peor(nueva.juez?.semaforo || "verde", semaforoDe(obs)) });   // sin mover el estado: sigue preparada
  return { ok: true, id: r.id, corridaId, recalculada, sinCambios, declaracion: resumen(db.declaracion(r.id)) };
}

export function autorizar({ db, id, quien, correo = null, nota = null }) {
  if (!correo) return { error: "La autorización de una rectificativa exige sesión personal (usuario con contraseña o token personal): no vale el token de servicio ni un nombre escrito a mano.", codigo: 403 };
  const d = db.declaracion(id);
  if (!d) return { error: "No existe esa declaración.", codigo: 404 };
  if (d.juez?.semaforo === "rojo") return { error: "Está en rojo: resuelva lo que marca el juez antes de autorizar la rectificativa.", codigo: 400 };
  const r = db.autorizarRectificativa(id, { quien, correo, nota });
  if (r.error) return r;
  const n = new Set(r.autorizaciones.map(a => String(a.correo || a.quien).toLowerCase())).size;
  return { ok: true, autorizaciones: r.autorizaciones, autorizada: n >= AUTORIZACIONES_RECTIFICATIVA, faltan: Math.max(0, AUTORIZACIONES_RECTIFICATIVA - n),
    mensaje: n >= AUTORIZACIONES_RECTIFICATIVA ? "Rectificativa autorizada por dos personas: el plugin ya puede digitarla en el portal (Rectificar). Presentar sigue siendo un clic de la persona." : `Autorización registrada. Falta ${AUTORIZACIONES_RECTIFICATIVA - n} de otra persona antes de que el plugin la toque.` };
}
