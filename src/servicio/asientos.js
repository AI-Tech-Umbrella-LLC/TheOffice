// Fase 3B: asientos de diario propuestos (sin comprobante electrónico, no pasan por Hacienda).
//
//   proponer  — desde el Director: cuentas por código en el plan de la compañía, valida que cuadre.
//   validar   — contra Odoo: cuentas de la compañía y vigentes, diario de la compañía, cuadre,
//               periodo fiscal abierto para la fecha.
//   aplicar   — SOLO un asiento aprobado y SOLO con PERMITIR_ESCRITURA_ASIENTOS=si: lo crea en
//               borrador; con ASIENTOS_PUBLICAR=si además lo publica; después lo relee y verifica.
//
// Es un permiso distinto de PERMITIR_ESCRITURA (que gobierna facturas con comprobante): la matriz
// B1/B2 separa los asientos sin FE porque no los bloquea la confirmación de Hacienda.
import { canon } from "../catalogo.js";
import { alFallar } from "./autonomia.js";
import { proponer as proponerCambio, aplicar as aplicarCambio, escrituraCuentas } from "./cambios.js";

const r2 = x => Math.round((Number(x) || 0) * 100) / 100;
const idDe = v => (Array.isArray(v) ? v[0] : v);
export const escrituraAsientos = cfg => String(cfg.PERMITIR_ESCRITURA_ASIENTOS || "").toLowerCase() === "si";

// Cuadre y forma, sin Odoo.
export function revisarForma(a) {
  const errores = [];
  const lineas = a.lineas || [];
  if (lineas.length < 2) errores.push("Un asiento necesita al menos dos líneas.");
  for (const [i, l] of lineas.entries()) {
    const d = r2(l.debito), c = r2(l.credito);
    if (!l.cuentaId) errores.push(`Línea ${i + 1}: falta la cuenta${l.rol === "contrapartida" ? " (elija el banco)" : ""}.`);
    if (d < 0 || c < 0) errores.push(`Línea ${i + 1}: montos negativos.`);
    if (d && c) errores.push(`Línea ${i + 1}: tiene débito y crédito a la vez.`);
    if (!d && !c) errores.push(`Línea ${i + 1}: sin monto.`);
  }
  const deb = r2(lineas.reduce((t, l) => t + (Number(l.debito) || 0), 0)), cre = r2(lineas.reduce((t, l) => t + (Number(l.credito) || 0), 0));
  if (Math.abs(deb - cre) > 0.009) errores.push(`No cuadra: débitos ${deb} y créditos ${cre}.`);
  if (!a.diario_id && !a.diarioId) errores.push("Falta el diario.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(a.fecha || ""))) errores.push("Fecha inválida (AAAA-MM-DD).");
  if (a.reversa && !(String(a.reversa) > String(a.fecha))) errores.push("La fecha de reversión tiene que ser posterior a la del asiento.");
  return { errores, debitos: deb, creditos: cre };
}

export async function validar(odoo, a, { db = null } = {}) {
  const { errores } = revisarForma(a);
  const CID = a.compania_id ?? a.companiaId, diarioId = a.diario_id ?? a.diarioId;
  const ctx = { context: { allowed_company_ids: [CID] } };
  const avisos = [];
  // Candados: ningún asiento con fecha de un mes bloqueado en Odoo ni de un mes ya cerrado (entregado) en la Oficina.
  try {
    const [cia] = await odoo.leer("res.company", "search_read", [[["id", "=", CID]], ["name", "fiscalyear_lock_date", "hard_lock_date"]], ctx);
    const candado = [cia?.hard_lock_date, cia?.fiscalyear_lock_date].filter(Boolean).map(String).sort().pop() || null;
    for (const f of [a.fecha, a.reversa].filter(Boolean)) if (candado && String(f).slice(0, 10) <= candado) errores.push(`La fecha ${f} cae en un periodo bloqueado en Odoo (candado al ${candado}): un mes entregado no se toca; se reporta y se escala.`);
  } catch { avisos.push("No se pudo leer la fecha de bloqueo de la compañía."); }
  if (db && db.cierresMes) for (const f of [a.fecha, a.reversa].filter(Boolean)) {
    const m = String(f).slice(0, 7);
    if (db.cierresMes(m).some(c => c.compania_id === CID && c.estado === "cerrado")) errores.push(`El mes ${m} ya está cerrado en la Oficina para esta compañía: un asiento con esa fecha obliga a rehacer los estados entregados. Reábralo primero o escale.`);
  }
  const ids = [...new Set((a.lineas || []).map(l => l.cuentaId).filter(Boolean))];
  if (ids.length) {
    const cuentas = await odoo.leer("account.account", "search_read", [[["id", "in", ids]], ["name", "company_ids", "deprecated", "account_type"]], ctx);
    for (const id of ids) {
      const c = cuentas.find(x => x.id === id);
      if (!c) { errores.push(`La cuenta ${id} no existe o no se ve desde la compañía.`); continue; }
      if (c.deprecated) errores.push(`La cuenta «${c.name}» está obsoleta.`);
      if (Array.isArray(c.company_ids) && c.company_ids.length && !c.company_ids.map(idDe).includes(CID)) errores.push(`La cuenta «${c.name}» no es de esta compañía.`);
    }
  }
  if (diarioId) {
    const [d] = await odoo.leer("account.journal", "search_read", [[["id", "=", diarioId]], ["name", "company_id", "type"]], ctx);
    if (!d) errores.push(`El diario ${diarioId} no existe.`);
    else if (idDe(d.company_id) !== CID) errores.push(`El diario «${d.name}» es de otra compañía.`);
  }
  // Periodo fiscal de TecnoDEM: si el módulo está, la fecha (y la de la reversión) tiene que caer en uno abierto.
  for (const f of [a.fecha, a.reversa].filter(Boolean)) {
    try {
      const periodos = await odoo.leer("taerp.fiscal.period", "search_read",
        [[["company_id", "=", CID], ["date_from", "<=", f], ["date_to", ">=", f]], ["name", "state"]], ctx);
      if (!periodos.length) errores.push(`No hay periodo fiscal para ${f} en la compañía: hay que crearlo antes.`);
      else if (!periodos.some(p => p.state === "open")) errores.push(`El periodo fiscal de ${f} está ${periodos[0].state === "close" ? "cerrado" : "en borrador"}.`);
    } catch { avisos.push("No se pudo revisar el periodo fiscal (módulo de TecnoDEM no disponible)."); break; }
  }
  return { ok: !errores.length, errores, avisos };
}

// Del Director: líneas con código de cuenta → ids del plan de esa compañía.
export async function proponer({ corridas, db, compania, fecha, diario = null, referencia = "", motivo = "", lineas = [], propuso }) {
  const CID = Number(compania);
  if (!CID) return { error: "Falta la compañía (compania = id)." };
  if (!Array.isArray(lineas) || lineas.length < 2) return { error: "Un asiento necesita al menos dos líneas (codigo, debito o credito)." };
  const odoo = corridas.crearCliente({ meta: { escribe: false } });
  const ctx = { context: { allowed_company_ids: [CID] } };
  const [cia] = await odoo.leer("res.company", "search_read", [[["id", "=", CID]], ["name"]]);
  if (!cia) return { error: `No existe la compañía ${CID}.` };
  const plan = await odoo.leerTodo("account.account", [["company_ids", "in", [CID]]], ["code", "name", "deprecated"], { context: ctx.context });
  const resueltas = [];
  for (const l of lineas) {
    const c = plan.find(x => !x.deprecated && x.code && canon(x.code) === canon(l.codigo));
    if (!c) return { error: `La cuenta ${l.codigo} no existe (o está obsoleta) en el plan de ${cia.name}.` };
    resueltas.push({ cuentaId: c.id, cuenta: `${c.code} ${c.name}`, descripcion: String(l.descripcion || referencia || "").slice(0, 120), debito: r2(l.debito), credito: r2(l.credito), rol: "manual" });
  }
  const diarios = await odoo.leer("account.journal", "search_read", [[["company_id", "=", CID]], ["name", "type"]], ctx);
  const d = diario ? diarios.find(x => x.id === Number(diario) || String(x.name).toLowerCase() === String(diario).toLowerCase()) : diarios.find(x => x.type === "general");
  if (!d) return { error: diario ? `No encontré el diario «${diario}» en ${cia.name}. Diarios: ${diarios.map(x => `${x.id} ${x.name}`).join(", ")}.` : `${cia.name} no tiene diario general; indique uno.` };
  const a = { origen: "director", companiaId: CID, compania: cia.name, fecha: String(fecha || "").slice(0, 10), diarioId: d.id, diario: d.name,
    referencia: String(referencia || "").slice(0, 200), motivo: String(motivo || "").slice(0, 500), lineas: resueltas };
  const forma = revisarForma(a);
  if (forma.errores.length) return { error: forma.errores.join(" ") };
  const v = await validar(odoo, a);
  const creado = db.proponerAsiento(a, propuso);
  return { asiento: { id: creado.id, compania: creado.compania, fecha: creado.fecha, diario: creado.diario, total: creado.total, lineas: creado.lineas },
    observaciones: v.errores.concat(v.avisos),
    siguiente: "Queda en Aprobaciones → Asientos. Un contable lo aprueba; crearlo en Odoo requiere PERMITIR_ESCRITURA_ASIENTOS=si." };
}

// Crea en Odoo un asiento APROBADO y lo verifica al releerlo.
export async function aplicar({ corridas, db, id, quien }) {
  const a = db.asiento(Number(id));
  if (!a) return { error: "No existe ese asiento.", codigo: 404 };
  if (a.estado !== "aprobada") return { error: `El asiento está ${a.estado}; solo se aplica uno aprobado.`, codigo: 409 };
  if (!escrituraAsientos(corridas.cfg)) return { error: "PERMITIR_ESCRITURA_ASIENTOS no es 'si': el servicio no puede crear asientos en Odoo.", codigo: 403 };
  const odoo = corridas.crearCliente({ meta: { escribe: true } });
  const v = await validar(odoo, a, { db });
  if (!v.ok) { db.marcarAsiento(a.id, "aprobada", { resultado: { validacion: v } }); return { error: "No pasa la validación: " + v.errores.join(" "), validacion: v, codigo: 400 }; }
  const CID = a.compania_id, ctx = { context: { allowed_company_ids: [CID] } };
  const publicar = String(corridas.cfg.ASIENTOS_PUBLICAR || "").toLowerCase() === "si";
  let moveId = null;
  // Crea un asiento (las líneas, o las mismas con débito y crédito cambiados para la reversión), lo
  // publica si corresponde y lo verifica al releerlo.
  const crear = async ({ fecha, ref, invertir }) => {
    const lin = a.lineas.map(l => ({ ...l, debito: invertir ? l.credito : l.debito, credito: invertir ? l.debito : l.credito }));
    const creado = await odoo.escribir("account.move", "create", [{
      move_type: "entry", company_id: CID, journal_id: a.diario_id, date: fecha, ref,
      line_ids: lin.map(l => [0, 0, { account_id: l.cuentaId, name: l.descripcion || a.referencia || "", debit: r2(l.debito), credit: r2(l.credito),
        ...(l.partnerId ? { partner_id: l.partnerId } : {}), ...(l.monedaId ? { currency_id: l.monedaId, amount_currency: invertir ? -r2(l.montoMoneda) : r2(l.montoMoneda) } : {}) }])
    }], ctx);
    const id = Array.isArray(creado) ? creado[0] : creado;
    if (!invertir) moveId = id;
    if (publicar) await odoo.escribir("account.move", "action_post", [[id]], ctx);
    const [m] = await odoo.leer("account.move", "search_read", [[["id", "=", id]], ["name", "state", "date", "journal_id"]], ctx);
    const ls = await odoo.leer("account.move.line", "search_read", [[["move_id", "=", id]], ["account_id", "debit", "credit"]], ctx);
    const esperado = lin.map(l => `${l.cuentaId}|${r2(l.debito)}|${r2(l.credito)}`).sort().join(";");
    const leido = ls.map(l => `${idDe(l.account_id)}|${r2(l.debit)}|${r2(l.credit)}`).sort().join(";");
    const ok = Boolean(m) && esperado === leido && m.state === (publicar ? "posted" : "draft");
    return { id, nombre: m?.name || null, estado: m?.state, ok, lineasLeidas: ls.length, ...(ok ? {} : { esperado, leido }) };
  };
  try {
    const base = `${a.referencia || "Asiento propuesto"} · Oficina #${a.id}`;
    const m = await crear({ fecha: a.fecha, ref: base, invertir: false });
    const rev = a.reversa && m.ok ? await crear({ fecha: a.reversa, ref: `Reversión de ${m.nombre || m.id}: ${base}`, invertir: true }) : null;
    const ok = m.ok && (!a.reversa || Boolean(rev?.ok));
    const resultado = { ok, estadoOdoo: m.estado, publicado: publicar, lineasLeidas: m.lineasLeidas, ...(m.ok ? {} : { esperado: m.esperado, leido: m.leido }),
      ...(rev ? { reversion: { moveId: rev.id, nombre: rev.nombre, fecha: a.reversa, estado: rev.estado, ok: rev.ok } } : {}) };
    db.marcarAsiento(a.id, ok ? "aplicada" : "fallo", { moveId, moveName: m.nombre, resultado });
    if (!ok) alFallar(db, a, "la verificación al releer no calzó");
    db.auditar(quien, "aplicar", "asiento", a.id, { moveId, reversion: rev?.id ?? null, publicado: publicar, ok });
    return { ok, moveId, asiento: m.nombre, estadoOdoo: m.estado, publicado: publicar, reversion: rev ? rev.nombre || rev.id : null,
      mensaje: ok ? `Asiento ${m.nombre || moveId} creado${rev ? ` con su reversión ${rev.nombre || rev.id} al ${a.reversa}` : ""}${publicar ? " y publicado" : " en borrador (ASIENTOS_PUBLICAR no es 'si': publíquelo en Odoo)"}.`
        : "Se creó pero la verificación no calza: revíselo en Odoo." };
  } catch (e) {
    db.marcarAsiento(a.id, "fallo", { moveId, resultado: { error: e.message } });
    alFallar(db, a, e.message);
    db.auditar(quien, "aplicar", "asiento", a.id, { error: e.message });
    return { error: `Odoo rechazó el asiento: ${e.message}`, codigo: 502 };
  }
}

// Diarios de banco y caja de la compañía, para elegir la contrapartida.
export async function opciones({ corridas, companiaId }) {
  const odoo = corridas.crearCliente({ meta: { escribe: false } });
  const ds = await odoo.leer("account.journal", "search_read", [[["company_id", "=", companiaId], ["type", "in", ["bank", "cash", "general"]]], ["name", "type", "default_account_id"]],
    { context: { allowed_company_ids: [companiaId] } });
  return ds.map(d => ({ id: d.id, nombre: d.name, tipo: d.type, cuentaId: idDe(d.default_account_id) || null, cuenta: Array.isArray(d.default_account_id) ? d.default_account_id[1] : null }));
}

// Código → cuenta del plan de una compañía (para completar líneas por definir).
export async function cuentasPorCodigo({ corridas, companiaId, codigos, cache = null }) {
  let plan = cache?.get(companiaId);
  if (!plan) {
    const odoo = corridas.crearCliente({ meta: { escribe: false } });
    plan = await odoo.leerTodo("account.account", [["company_ids", "in", [companiaId]]], ["code", "name", "deprecated"], { context: { allowed_company_ids: [companiaId] } });
    cache?.set(companiaId, plan);
  }
  const out = new Map();
  for (const cod of codigos) { const c = plan.find(x => !x.deprecated && x.code && canon(x.code) === canon(cod)); if (c) out.set(String(cod).trim(), c); }
  return out;
}

// Regla de la firma (log del 26-nov, corrección 3): un mes entregado no se toca. Un asiento propuesto
// con fecha en un mes bloqueado en Odoo (candado) o cerrado en la Oficina no entra a la cola: se
// aparta en r.asientosBloqueados y se avisa para que el contador lo escale. La validación al aplicar
// seguía rechazándolos, pero no tenían que proponerse.
export async function apartarBloqueados({ odoo, db, r, log = () => {} }) {
  let cias = [];
  try { cias = await odoo.leer("res.company", "search_read", [[], ["name", "fiscalyear_lock_date", "hard_lock_date"]], {}); } catch (e) { log(`sin leer candados: ${e.message}`); return; }
  const candado = new Map(cias.map(c => [c.id, [c.hard_lock_date, c.fiscalyear_lock_date].filter(Boolean).map(x => String(x).slice(0, 10)).sort().pop() || null]));
  const cerrado = (cia, mes) => db && db.cierresMes && db.cierresMes(mes).some(c => c.compania_id === cia && c.estado === "cerrado");
  const quedan = [], fuera = [];
  for (const a of r.asientosSugeridos) {
    const fechas = [a.fecha, a.reversa].filter(Boolean).map(f => String(f).slice(0, 10));
    const c = candado.get(a.companiaId) || null;
    const motivo = fechas.find(f => c && f <= c) ? `periodo bloqueado en Odoo (candado al ${c})` : fechas.find(f => cerrado(a.companiaId, f.slice(0, 7))) ? `mes ${fechas.find(f => cerrado(a.companiaId, f.slice(0, 7))).slice(0, 7)} cerrado en la Oficina` : null;
    if (motivo) fuera.push({ ...a, bloqueado: motivo }); else quedan.push(a);
  }
  if (!fuera.length) return;
  r.asientosSugeridos = quedan;
  r.asientosBloqueados = fuera.map(a => ({ clave: a.clave, companiaId: a.companiaId, compania: a.compania, fecha: a.fecha, referencia: a.referencia, motivo: a.motivo, bloqueado: a.bloqueado, total: r2(a.lineas.reduce((t, l) => t + (Number(l.debito) || 0), 0)) }));
  const cias2 = new Set(fuera.map(a => a.compania));
  (r.alertas ||= []).unshift({ nivel: "alto", texto: `${fuera.length} asientos no se proponen porque su fecha cae en un mes ya entregado o bloqueado (${cias2.size} compañías): un mes entregado no se toca; se reporta al contador para que decida (registrar en el mes corriente o reabrir y rehacer los estados).`,
    detalle: fuera.slice(0, 8).map(a => `${a.compania} — ${a.referencia} (${a.fecha}): ${a.bloqueado}`) });
  log(`${fuera.length} asientos apartados por candado o mes cerrado`);
}


// ---------------------------------------------------------------------------------------------------------------
// Lo que hace una persona con un asiento propuesto (log del 27-dic). Cada función devuelve el resultado o
// { error, codigo }; las usan la API de a uno y la de varios a la vez (Error 55).

// Fecha, diario (y con él el banco de la contrapartida) o la cuenta de una línea por código.
export async function editar({ corridas, db, id, cuerpo = {}, quien }) {
  const a = db.asiento(Number(id));
  if (!a) return { error: "No existe ese asiento.", codigo: 404 };
  if (a.estado !== "propuesta") return { error: `El asiento ya está ${a.estado}.`, codigo: 409 };
  const cambios = {};
  if (cuerpo.fecha) { if (!/^\d{4}-\d{2}-\d{2}$/.test(cuerpo.fecha)) return { error: "Fecha inválida (AAAA-MM-DD).", codigo: 400 }; cambios.fecha = cuerpo.fecha; }
  if (cuerpo.diarioId) {
    const d = (await opciones({ corridas, companiaId: a.compania_id })).find(x => x.id === Number(cuerpo.diarioId));
    if (!d) return { error: "Ese diario no es de la compañía.", codigo: 400 };
    cambios.diarioId = d.id; cambios.diario = d.nombre;
    // un pago: el banco del diario elegido pasa a la contrapartida
    if (d.cuentaId && ["bank", "cash"].includes(d.tipo) && a.lineas.some(l => l.rol === "contrapartida"))
      cambios.lineas = a.lineas.map(l => l.rol === "contrapartida" ? { ...l, cuentaId: d.cuentaId, cuenta: d.cuenta, editada: true, fuente: `elegido por ${quien}` } : l);
  }
  // cuentas por código para las líneas que no la tienen (o las de contrapartida), en el plan de esa compañía
  if (Array.isArray(cuerpo.cuentas) && cuerpo.cuentas.length) {
    const r = await cuentasPorCodigo({ corridas, companiaId: a.compania_id, codigos: cuerpo.cuentas.map(c => c.codigo), cache: cuerpo.cache || null });
    const lineas = (cambios.lineas || a.lineas).map(l => ({ ...l }));
    for (const c of cuerpo.cuentas) {
      const l = lineas[Number(c.indice)];
      if (!l || (l.cuentaId && !/^contrapartida/.test(l.rol || ""))) return { error: `La línea ${Number(c.indice) + 1} no se puede cambiar aquí.`, codigo: 400 };
      const cta = r.get(String(c.codigo).trim());
      if (!cta) return { error: `La cuenta ${c.codigo} no existe (o está obsoleta) en el plan de ${a.compania}.`, codigo: 400 };
      Object.assign(l, { cuentaId: cta.id, cuenta: `${cta.code} ${cta.name}`, editada: true, fuente: `elegida por ${quien}` });
    }
    cambios.lineas = lineas;
  }
  if (!Object.keys(cambios).length) return { error: "Nada que cambiar (fecha, diarioId o cuentas).", codigo: 400 };
  db.editarAsiento(a.id, cambios, quien);
  return { asiento: db.asiento(a.id) };
}

export async function aprobar({ corridas, db, id, quien, nota = null }) {
  const a = db.asiento(Number(id));
  if (!a) return { error: "No existe ese asiento.", codigo: 404 };
  if (a.estado !== "propuesta") return { error: `El asiento ya está ${a.estado}.`, codigo: 409 };
  const forma = revisarForma(a);
  if (forma.errores.length) return { error: forma.errores.join(" "), codigo: 400 };
  let v = { ok: true, errores: [], avisos: [] };
  try { v = await validar(corridas.crearCliente({ meta: { escribe: false } }), a, { db }); }
  catch (e) { v.avisos.push(`No se pudo validar contra Odoo ahora: ${e.message}`); }
  if (!v.ok) return { error: "No se puede aprobar: " + v.errores.join(" "), codigo: 400 };
  db.decidirAsiento(a.id, "aprobada", quien, nota);
  return { ok: true, avisos: v.avisos, mensaje: escrituraAsientos(corridas.cfg) ? "Aprobado. Ya se puede crear en Odoo." : "Aprobado. Crearlo en Odoo requiere PERMITIR_ESCRITURA_ASIENTOS=si." };
}

// Error 54: «Sí, registrarlo como se propone» — aprobar y crear en Odoo en un solo paso. Es el clic de una persona
// sobre un asiento que ve completo; sigue exigiendo PERMITIR_ESCRITURA_ASIENTOS=si y las mismas validaciones.
// Empieza por los tipos simples del extracto: transferencias propias, intereses y cargos bancarios.
export const REGISTRO_DIRECTO = ["extractos-transferencia", "extractos-intereses", "extractos-cargos"];
export async function registrar({ corridas, db, id, quien }) {
  const a = db.asiento(Number(id));
  if (!a) return { error: "No existe ese asiento.", codigo: 404 };
  if (!REGISTRO_DIRECTO.includes(a.tipo)) return { error: "El registro en un paso es para transferencias propias, intereses y cargos bancarios del extracto; este asiento se aprueba y se crea por separado.", codigo: 400 };
  if (!escrituraAsientos(corridas.cfg)) return { error: "PERMITIR_ESCRITURA_ASIENTOS no es 'si': la Oficina todavía no puede crear asientos en Odoo. Apruébelo y quedará listo para cuando se habilite.", codigo: 403 };
  if (a.estado === "propuesta") { const r = await aprobar({ corridas, db, id: a.id, quien, nota: "Registrado como se propone" }); if (r.error) return r; }
  else if (a.estado !== "aprobada") return { error: `El asiento ya está ${a.estado}.`, codigo: 409 };
  return aplicar({ corridas, db, id: a.id, quien });
}

// Error 55: varios a la vez. accion: aprobar | rechazar | fecha | cuenta | registrar. Cada asiento se trata por separado
// (cada compañía tiene su plan y sus candados) y se informa cuáles pasaron y cuáles no, con el porqué.
export async function enLote({ corridas, db, ids = [], accion, fecha = null, codigo = null, motivo = null, quien }) {
  const lista = [...new Set((ids || []).map(Number).filter(Boolean))].slice(0, 300);
  if (!lista.length) return { error: "No hay asientos seleccionados.", codigo: 400 };
  if (!["aprobar", "rechazar", "fecha", "cuenta", "registrar"].includes(accion)) return { error: "Acción inválida: aprobar, rechazar, fecha, cuenta o registrar.", codigo: 400 };
  if (accion === "fecha" && !/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || ""))) return { error: "Fecha inválida (AAAA-MM-DD).", codigo: 400 };
  if (accion === "cuenta" && !String(codigo || "").trim()) return { error: "Falta el código de la cuenta.", codigo: 400 };
  const cache = new Map(), resultados = [];
  for (const id of lista) {
    const a = db.asiento(id);
    let r;
    try {
      if (!a) r = { error: "No existe." };
      else if (accion === "aprobar") r = await aprobar({ corridas, db, id, quien });
      else if (accion === "rechazar") r = a.estado === "propuesta" && db.decidirAsiento(id, "rechazada", quien, motivo || null) ? { ok: true } : { error: `Ya está ${a.estado}.` };
      else if (accion === "fecha") r = await editar({ corridas, db, id, cuerpo: { fecha }, quien });
      else if (accion === "registrar") r = await registrar({ corridas, db, id, quien });
      else {
        // la cuenta va a las líneas por definir; si no hay ninguna, a la única contrapartida del asiento
        const sin = a.lineas.map((l, i) => [l, i]).filter(([l]) => !l.cuentaId), contras = a.lineas.map((l, i) => [l, i]).filter(([l]) => /^contrapartida/.test(l.rol || ""));
        const destino = sin.length ? sin : contras.length === 1 ? contras : [];
        r = destino.length ? await editar({ corridas, db, id, cuerpo: { cuentas: destino.map(([, i]) => ({ indice: i, codigo: String(codigo).trim() })), cache }, quien })
          : { error: "No tiene una línea por definir ni una sola contrapartida: cámbielo en su tarjeta." };
      }
    } catch (e) { r = { error: e.message }; }
    resultados.push({ id, compania: a?.compania || null, ok: !r.error, ...(r.error ? { error: r.error } : {}) });
  }
  const bien = resultados.filter(x => x.ok).length, mal = resultados.filter(x => !x.ok);
  db.auditar(quien, `lote:${accion}`, "asiento", null, { ids: lista, bien, mal: mal.length, ...(fecha ? { fecha } : {}), ...(codigo ? { codigo } : {}) });
  const hecho = { aprobar: "aprobados", rechazar: "rechazados", fecha: "con la fecha cambiada", cuenta: "con la cuenta cambiada", registrar: "creados en Odoo" }[accion];
  return { ok: !mal.length, bien, mal: mal.length, resultados,
    mensaje: `${bien} de ${lista.length} ${hecho}.` + (mal.length ? ` ${mal.length} no: ${mal.slice(0, 3).map(x => `#${x.id} ${x.compania || ""} — ${x.error}`).join(" · ")}${mal.length > 3 ? " …" : ""}` : "") };
}

// Error 46: usar en una línea por definir la cuenta sugerida (la que tienen los demás clientes). Si la compañía ya la
// tiene en su plan, se pone y listo. Si no, se crea desde aquí mismo con el flujo de «Cambios al plan de cuentas»
// (queda su registro y su verificación): el clic de la persona la aprueba; ejecutarla en Odoo exige
// PERMITIR_ESCRITURA_CUENTAS=si — sin ese permiso queda aprobada y esperando, y el asiento sigue por definir.
export async function usarSugerida({ corridas, db, id, indice, codigo = null, nombre = null, tipoCuenta = null, quien }) {
  const a = db.asiento(Number(id));
  if (!a) return { error: "No existe ese asiento.", codigo: 404 };
  if (a.estado !== "propuesta") return { error: `El asiento ya está ${a.estado}.`, codigo: 409 };
  const i = Number(indice), l = a.lineas[i];
  if (!l || (l.cuentaId && !/^contrapartida/.test(l.rol || ""))) return { error: "Esa línea no se puede cambiar aquí.", codigo: 400 };
  const sug = l.sugerencia || {};
  const cod = String(codigo || sug.codigo || "").trim(), nom = String(nombre || sug.nombre || "").trim(), tipo = tipoCuenta || sug.tipoCuenta || null;
  if (!cod) return { error: "Falta el código de la cuenta.", codigo: 400 };
  let cta = (await cuentasPorCodigo({ corridas, companiaId: a.compania_id, codigos: [cod] })).get(cod), creada = false;
  if (!cta) {
    if (!nom || !tipo) return { error: `La cuenta ${cod} no existe en el plan de ${a.compania}; para crearla hacen falta el nombre y el tipo.`, codigo: 400 };
    let cambio = db.cambios({ estado: "abiertos", limite: 200 }).find(c => c.tipo === "crear" && canon(c.instruccion.codigo) === canon(cod) && c.items.some(x => x.companiaId === a.compania_id && x.incluido));
    if (!cambio) {
      const p = await proponerCambio({ corridas, db, propuso: quien, instruccion: { tipo: "crear", codigo: cod, nuevoNombre: nom, tipoCuenta: tipo, companias: [a.compania_id],
        motivo: `Cuenta para el asiento #${a.id} (${a.referencia || "diferencial cambiario"}): la compañía no la tenía; es la que usan los demás clientes.` } });
      if (p.error) return { error: p.error, codigo: 400 };
      cambio = db.cambio(p.cambio.id);
      const it = cambio.items.find(x => x.companiaId === a.compania_id);
      if (!it || !it.incluido || !["listo", "revisar"].includes(it.estado)) { db.decidirCambio(cambio.id, "rechazada", quien, "No se puede crear en esa compañía"); return { error: `No se puede crear ${cod} en ${a.compania}: ${it?.motivo || it?.estado || "la compañía no está en el alcance"}.`, codigo: 400 }; }
    }
    if (cambio.estado === "propuesta") db.decidirCambio(cambio.id, "aprobada", quien, `Aprobada al usarla en el asiento #${a.id}`);
    if (!escrituraCuentas(corridas.cfg)) return { pendiente: true, cambioId: cambio.id, asiento: a,
      mensaje: `La cuenta ${cod} «${nom}» quedó aprobada para crearse en ${a.compania} (Cambios al plan de cuentas, #${cambio.id}). La Oficina todavía no puede crear cuentas en Odoo (PERMITIR_ESCRITURA_CUENTAS): cuando se habilite, ejecútela ahí y vuelva a tocar «Usar esta cuenta». Mientras tanto la línea sigue por definir.` };
    const ap = await aplicarCambio({ corridas, db, id: cambio.id, quien });
    if (ap.error || !ap.ok) return { error: ap.error || `No se pudo crear la cuenta en Odoo: ${ap.mensaje}`, codigo: ap.codigo || 502 };
    cta = (await cuentasPorCodigo({ corridas, companiaId: a.compania_id, codigos: [cod] })).get(cod); creada = true;
    if (!cta) return { error: `La cuenta ${cod} se creó pero no aparece al releer el plan de ${a.compania}: revísela en Odoo.`, codigo: 502 };
  }
  const lineas = a.lineas.map((x, k) => k !== i ? x : { ...x, cuentaId: cta.id, cuenta: `${cta.code} ${cta.name}`, editada: true,
    fuente: creada ? `creada y elegida por ${quien} (la misma que usan los demás clientes)` : `elegida por ${quien} (la misma que usan los demás clientes)` });
  db.editarAsiento(a.id, { lineas }, quien);
  return { asiento: db.asiento(a.id), creada, mensaje: creada ? `Cuenta ${cta.code} «${cta.name}» creada en ${a.compania} y puesta en el asiento.` : `Cuenta ${cta.code} «${cta.name}» puesta en el asiento.` };
}

// Error 47: el número de cada cuenta junto a su nombre. El código depende de la compañía (Odoo 18): se lee compañía por
// compañía, una sola vez cada diez minutos por ambiente. Si Odoo no responde, la lista sale igual, sin números.
const CODIGOS = new WeakMap();                           // corridas → Map compañía → { en, codigos: Map id → código }
export async function conCodigos({ corridas, lista, minutos = 10 }) {
  let porCia = CODIGOS.get(corridas);
  if (!porCia) { porCia = new Map(); CODIGOS.set(corridas, porCia); }
  const faltan = new Map();
  for (const a of lista) {
    const c = porCia.get(a.compania_id), ids = a.lineas.map(l => l.cuentaId).filter(Boolean);
    const vencido = !c || Date.now() - c.en > minutos * 60000;
    if (vencido || ids.some(id => !c.codigos.has(id))) faltan.set(a.compania_id, [...new Set([...(faltan.get(a.compania_id) || []), ...ids])]);
  }
  if (faltan.size) {
    let odoo = null;
    try { odoo = corridas.crearCliente({ meta: { escribe: false } }); } catch { odoo = null; }
    const pendientes = [...faltan];
    const leer = async ([cia, ids]) => {
      const previo = porCia.get(cia), codigos = previo && Date.now() - previo.en <= minutos * 60000 ? previo.codigos : new Map();
      try {
        for (const c of await odoo.leer("account.account", "search_read", [[["id", "in", ids]], ["code"]], { context: { allowed_company_ids: [cia] } })) codigos.set(c.id, c.code ? String(c.code) : "");
        for (const id of ids) if (!codigos.has(id)) codigos.set(id, "");
        porCia.set(cia, { en: Date.now(), codigos });
      } catch { /* sin Odoo: sin números esta vez */ }
    };
    if (odoo) for (let i = 0; i < pendientes.length; i += 6) await Promise.all(pendientes.slice(i, i + 6).map(leer));
  }
  return lista.map(a => {
    const c = porCia.get(a.compania_id)?.codigos;
    return c ? { ...a, lineas: a.lineas.map(l => (l.cuentaId && c.get(l.cuentaId) ? { ...l, codigo: c.get(l.cuentaId) } : l)) } : a;
  });
}
