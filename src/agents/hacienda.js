// AGENTE HACIENDA — solo lectura. Prepara, por compañía y periodo, el paquete de cada declaración
// de TRIBU-CR a partir de lo que hay en Odoo:
//   · 150 (IVA mensual): ventas y compras por tarifa, IVA cobrado y pagado, proporción, saldo anterior
//   · 270 (informativa): compras del mes sin comprobante electrónico, por proveedor
//   · 102 (renta anual): acumulado del año por tipo de cuenta, marcado «por validar»
// Pasa cada paquete por el juez de reglas y lo deja en la pestaña Hacienda de la app. No presenta
// nada: presentar es de una persona (con el plugin que llena el portal, si se quiere).
import { idDe, nombreDe, r2, rangoMes, ultimaFechaPorCompania, mesAEvaluar, leerCuentas } from "../lib/contable.js";
import { sumarMeses } from "../lib/meses.js";
import { readFileSync } from "node:fs";
import { clasificarImpuesto, paquete150, paqueteRenta, formularioRenta, RENTA, ejercicioFiscal, paquete270, juezDeReglas, claveDeclaracion, distribucionDeVentas, tipoDeFactor, tarifaAplicada, fichaParaPaquete, claseSinIva, distribucionDeFicha } from "../lib/hacienda.js";

export const meta = {
  id: "hacienda", nombre: "HACIENDA", puesto: "Prepara las declaraciones",
  modelo: "account.move.line", escribe: false
};
const VENTA = ["out_invoice", "out_refund"], COMPRA = ["in_invoice", "in_refund"];
const CAMPOS_ESTADO_MH = ["state_tributacion", "mh_status", "state_send_invoice", "estado_hacienda"];
const colones = x => Math.round(Number(x) || 0).toLocaleString("es-CR");

export async function ejecutar({ odoo, cfg, log, db = null, args = [] }) {
  const t0 = Date.now();
  // --mes=AAAA-MM y --empresa=<id>: una corrida parcial (p. ej. para rectificar un periodo ya presentado de un
  // cliente sin mover el periodo de trabajo de la Oficina). Sin argumentos, el periodo de siempre y todas.
  const arg = n => { const a = (args || []).find(x => String(x).startsWith(`--${n}=`)); return a ? String(a).slice(n.length + 3) : null; };
  const mesPedido = arg("mes"), empresaPedida = arg("empresa") ? Number(arg("empresa")) : null;
  if (mesPedido && !/^\d{4}-(0[1-9]|1[0-2])$/.test(mesPedido)) throw new Error(`--mes tiene que ser AAAA-MM (vino «${mesPedido}»).`);
  await odoo.conectar();
  if (empresaPedida) {   // las lecturas de asientos y líneas se limitan a esa compañía (lo demás se lee igual)
    const base = odoo;
    odoo = new Proxy(base, { get(t, k) {
      if (k === "leerTodo") return (modelo, dominio, campos, opc) => base.leerTodo(modelo, ["account.move", "account.move.line"].includes(modelo) ? [...dominio, ["company_id", "=", empresaPedida]] : dominio, campos, opc);
      const v = Reflect.get(t, k); return typeof v === "function" ? v.bind(t) : v;
    } });
  }
  const ultimas = await ultimaFechaPorCompania(odoo);
  const mes = mesAEvaluar(cfg, mesPedido || cfg.HACIENDA_MES, ultimas);
  const anio = mes.slice(0, 4);
  const [d, h] = rangoMes(mes), [dA, hA] = rangoMes(sumarMeses(mes, -1));
  log(`Periodo ${mes}${empresaPedida ? ` · solo compañía ${empresaPedida}` : ""}`);
  const companias = new Map((await odoo.leer("res.company", "search_read", [empresaPedida ? [["id", "=", empresaPedida]] : [], ["name", "vat", "partner_id"]], {})).map(c => [c.id, c]));
  if (empresaPedida && !companias.size) throw new Error(`No existe la compañía ${empresaPedida} en Odoo.`);
  // Partes relacionadas (Error 31, revisión de Victor del 15-dic): las define la ficha de IVA de cada cliente
  // (particularidades.relacionadas: cédulas o ids de contacto). Ya no son «cualquier compañía de la instancia»:
  // la instancia es multicompañía y tiene clientes sin relación entre sí.
  const fichaDe = cia => (db && db.fichaIva ? db.fichaIva(cia) : null);
  const limpiaId = x => String(x).replace(/[^\dA-Za-z]/g, "");
  const relacionadasDe = cia => new Set((Array.isArray(fichaDe(cia)?.particularidades?.relacionadas) ? fichaDe(cia).particularidades.relacionadas : []).map(limpiaId).filter(Boolean));

  // --- Impuestos de Odoo → tarifas de Hacienda
  const impuestos = new Map();
  let camposImp = ["name", "amount", "amount_type", "type_tax_use", "company_id", "tax_rate_code", "code"];
  let listaImp;
  try { listaImp = await odoo.leerTodo("account.tax", [], camposImp, { context: { active_test: false } }); }
  catch { camposImp = camposImp.slice(0, 5); listaImp = await odoo.leerTodo("account.tax", [], camposImp, { context: { active_test: false } }); }   // sin la localización de TecnoDEM
  for (const t of listaImp) impuestos.set(t.id, { id: t.id, nombre: t.name, clase: clasificarImpuesto(t) });

  // --- Líneas del periodo: la base (líneas con impuestos) y el impuesto (líneas de impuesto)
  const tipoDoc = ["in", VENTA.concat(COMPRA)];
  const domBases = [["parent_state", "=", "posted"], ["date", ">=", d], ["date", "<", h], ["move_type", ...tipoDoc], ["tax_ids", "!=", false]];
  let camposBase = ["company_id", "move_id", "move_type", "tax_ids", "balance", "date", "partner_id", "name", "total_exonerate_cc", "exoneration_id"], bases, conExoneracion = true;
  try { bases = await odoo.leerTodo("account.move.line", domBases, camposBase); }
  catch { camposBase = camposBase.slice(0, 8); conExoneracion = false; bases = await odoo.leerTodo("account.move.line", domBases, camposBase); }   // sin la localización de TecnoDEM
  // Errores 32–33: líneas de factura SIN impuesto (base 0 de IVA que Odoo no clasifica): se agrupan por tercero y, si la
  // ficha del cliente tiene regla para ese proveedor o cliente, entran a la casilla que diga; si no, se piden.
  const domSinImp = [["parent_state", "=", "posted"], ["date", ">=", d], ["date", "<", h], ["move_type", ...tipoDoc], ["tax_ids", "=", false], ["tax_line_id", "=", false]];
  let sinImpuesto = [];
  try { sinImpuesto = await odoo.leerTodo("account.move.line", domSinImp, ["company_id", "move_id", "move_type", "balance", "partner_id", "account_id", "display_type", "name"]); } catch (e) { log(`Líneas sin impuesto: no se leyeron (${e.message})`); }
  const cuentasSI = await leerCuentas(odoo, sinImpuesto.map(l => idDe(l.account_id)));
  sinImpuesto = sinImpuesto.filter(l => {
    const c = cuentasSI.get(idDe(l.account_id)), dt = String(l.display_type || "product");
    return dt === "product" && c && !/receivable|payable|asset_cash|liability_credit_card/.test(c.tipo) && Math.abs(Number(l.balance) || 0) > 0.005;
  });
  // una línea sin tercero toma el del documento
  { const sinTercero = [...new Set(sinImpuesto.filter(l => !idDe(l.partner_id)).map(l => idDe(l.move_id)))];
    for (let i = 0; i < sinTercero.length; i += 1000) for (const m of await odoo.leer("account.move", "search_read", [[["id", "in", sinTercero.slice(i, i + 1000)]], ["partner_id"]], {})) for (const l of sinImpuesto) if (idDe(l.move_id) === m.id && !idDe(l.partner_id)) l.partner_id = m.partner_id; }
  const cedulaPartner = new Map();
  { const ids = [...new Set([...sinImpuesto, ...bases].map(l => idDe(l.partner_id)).filter(Boolean))];
    for (let i = 0; i < ids.length; i += 500) for (const pr of await odoo.leer("res.partner", "search_read", [[["id", "in", ids.slice(i, i + 500)]], ["vat", "name"]], { context: { active_test: false } })) cedulaPartner.set(pr.id, { cedula: String(pr.vat || "").replace(/\D/g, ""), nombre: pr.name }); }
  const reglaSinIva = (cia, partnerId, uso) => {
    const f = db && db.fichaIva ? db.fichaIva(cia) : null, r = f?.particularidades?.sinIva; if (!r) return null;
    const grupo = r[uso === "sale" ? "clientes" : "proveedores"] || {}, info = cedulaPartner.get(partnerId) || {};
    return grupo[String(partnerId)] || (info.cedula && grupo[info.cedula]) || grupo["*"] || null;
  };
  // (move_type no es un campo almacenado en las líneas: se leen, no se agrupan)
  // Las líneas de impuesto traen también las de exoneración de TecnoDEM (display_type «exo»): revierten
  // el IVA de una venta a un cliente exonerado (zona franca, art. 8…). Netas dan el débito real.
  const impLineas = await odoo.leerTodo("account.move.line", [["parent_state", "=", "posted"], ["date", ">=", d], ["date", "<", h], ["move_type", ...tipoDoc], ["tax_line_id", "!=", false]],
    ["company_id", "tax_line_id", "move_type", "balance", "display_type", "move_id"]);
  // Error 30: compras sin comprobante electrónico (sin clave de Hacienda: recibos, documentos con número corto)
  // no dan derecho a crédito y el contador no las declara en el 150. Se apartan: no entran a las casillas y el
  // juez las anota por compañía. Siguen yendo al 270 (compras sin comprobante) como siempre.
  const sinClave = await odoo.leerTodo("account.move", [["state", "=", "posted"], ["move_type", "in", COMPRA], ["date", ">=", d], ["date", "<", h], ["e_key", "=", false]], ["company_id", "partner_id", "amount_untaxed", "move_type", "name", "ref", "date", "invoice_date"]);
  const idsSinClave = new Set(sinClave.map(x => x.id));
  // Error 31: documentos que el contador marcó en la ficha como «no se declara por decisión del cliente» (con nota y
  // quién lo autorizó). No entran al 150 ni vuelven a salir como compra por confirmar; el juez los lista como información.
  const excluidas = new Map();   // move id → { cia, documento, proveedor, nota, autorizo, base, impuesto }
  {
    const porCia = new Map();
    for (const cia of companias.keys()) { const l = fichaDe(cia)?.particularidades?.excluidasPorCliente; if (Array.isArray(l) && l.length) porCia.set(cia, new Map(l.filter(e => e && e.documento).map(e => [String(e.documento).trim(), e]))); }
    const nombres = [...new Set([...porCia.values()].flatMap(m => [...m.keys()]))];
    if (nombres.length) for (const campo of ["name", "ref"]) for (const m of await odoo.leerTodo("account.move", [["state", "=", "posted"], ["move_type", "in", COMPRA], ["date", ">=", d], ["date", "<", h], [campo, "in", nombres]], ["company_id", "partner_id", "name", "ref"])) {
      const cia = idDe(m.company_id), e = porCia.get(cia)?.get(String(m[campo] || "").trim());
      if (e && !excluidas.has(m.id)) excluidas.set(m.id, { cia, documento: String(m.name || m.ref || m.id), proveedor: nombreDe(m.partner_id) || "sin proveedor", nota: e.nota || null, autorizo: e.autorizo || null, base: 0, impuesto: 0 });
    }
  }
  const sinComprobante = new Map();   // cia → { documentos, base, impuesto, ejemplos }
  const apartar = (cia, campo, monto, x) => {
    const r = sinComprobante.get(cia) || { documentos: new Set(), base: 0, impuesto: 0, ejemplos: [] };
    r[campo] += monto; if (x) { r.documentos.add(x.id); { const ej = `${String(x.name || x.ref || x.id)} (${nombreDe(x.partner_id) || "sin proveedor"})`; if (r.ejemplos.length < 5 && !r.ejemplos.includes(ej)) r.ejemplos.push(ej); } }
    sinComprobante.set(cia, r);
  };
  const movSinClave = new Map(sinClave.map(x => [x.id, x]));
  const porDocCompra = new Map();      // "cia|move" → base de compra con impuesto del documento (Error 31)
  const porDocIva = new Map();         // "cia|move" → IVA de la compra (Error 31: ¿cambia el resultado?)
  log(`${bases.length} líneas con impuesto, ${impLineas.length} líneas de IVA (${impLineas.filter(x => x.display_type === "exo").length} de exoneración)`);
  // Catálogo de exoneraciones (TecnoDEM), para saber cuál es y si está vencida
  const exoneraciones = new Map();
  if (conExoneracion) {
    const ids = [...new Set(bases.map(l => idDe(l.exoneration_id)).filter(Boolean))];
    if (ids.length) {
      try { for (const e of await odoo.leer("bdt.account.exoneration", "search_read", [[["id", "in", ids]], ["name", "document_number", "date_expirate", "average"]], {})) exoneraciones.set(e.id, e); }
      catch { /* sin el modelo de exoneraciones */ }
    }
  }
  const agregados = new Map();   // "cia|impuesto|uso" → agregado
  const ag = (cia, impId, uso) => {
    const k = `${cia}|${impId}|${uso}`;
    if (!agregados.has(k)) { const t = impuestos.get(impId); agregados.set(k, { companiaId: cia, impuestoId: impId, nombre: t?.nombre || `impuesto ${impId}`, clase: t?.clase || null, uso, base: 0, impuesto: 0, exoBase: 0, exoImpuesto: 0, docs: new Set(), docsExo: new Set() }); }
    return agregados.get(k);
  };
  // agregados «por regla de la ficha» (sin impuesto de Odoo detrás): uno por compañía, clase y uso
  const agRegla = (cia, clase, uso) => {
    const k = `${cia}|regla-${clase.tarifa}|${uso}`;
    if (!agregados.has(k)) agregados.set(k, { companiaId: cia, impuestoId: null, nombre: `${uso === "sale" ? "ventas" : "compras"} ${clase.etiqueta} (regla de la ficha)`, clase: { ...clase, porRegla: true }, uso, base: 0, impuesto: 0, exoBase: 0, exoImpuesto: 0, docs: new Set(), docsExo: new Set() });
    return agregados.get(k);
  };
  // Error 30 (corrección, revisión de Victor del 15-dic): no todo documento sin clave queda fuera del 150.
  //  · Importaciones: el IVA del DUA llega en el reintegro o la factura de la agencia aduanal, que en Odoo
  //    suele quedar sin clave. Si el documento es de una agencia aduanal (ficha: particularidades.agenciasAduanales,
  //    por id o cédula; o «aduan» en el nombre del proveedor) o menciona un DUA, y trae IVA (línea de impuesto de
  //    Odoo o una línea con «valor agregado»/«IVA» en la etiqueta), entra como crédito candidato y se marca para
  //    conciliar contra el DUA. El IVA que viene en una línea sin impuesto (cargado a costo) entra al 13 % y se
  //    avisa para reclasificarlo en Odoo.
  //  · Servicios del exterior con autorrepercusión: la FEC la emite el comprador; si en Odoo no tiene la clave
  //    registrada, no se aparta (el juez ya pide confirmar la FEC).
  const RE_DUA = /\bDUA\b/i, RE_AGENCIA = /aduan/i, RE_LINEA_IVA = /valor agregado|\bI\.?V\.?A\.?\b/i;
  const agenciasDe = cia => { const f = db && db.fichaIva ? db.fichaIva(cia) : null, a = f?.particularidades?.agenciasAduanales; return new Set((Array.isArray(a) ? a : []).map(x => String(x).replace(/[^\dA-Za-z]/g, ""))); };
  const otrosCargosDe = cia => { const f = db && db.fichaIva ? db.fichaIva(cia) : null; return Boolean(f?.particularidades?.otrosCargosAgenciaIva); };
  const esAgencia = (cia, pid) => { if (!pid) return false; const ag = agenciasDe(cia), info = cedulaPartner.get(pid) || {}; return ag.has(String(pid)) || (info.cedula && ag.has(info.cedula)) || RE_AGENCIA.test(String(info.nombre || "")); };
  const textoLinea = new Map();      // move id → etiquetas de líneas con impuesto (para buscar el número de DUA)
  const importaciones = new Map();          // move id → documento sin clave de importación con IVA
  const porCompania = new Map();            // cia → { documentos, iva, ivaEnCosto, cuentas, ejemplos, autorrepercusion }
  const resumenImp = cia => { if (!porCompania.has(cia)) porCompania.set(cia, { documentos: new Set(), iva: 0, ivaEnCosto: 0, cuentas: new Set(), ejemplos: [], autorrepercusion: new Set() }); return porCompania.get(cia); };
  {
    { const faltan = [...new Set(sinClave.map(x => idDe(x.partner_id)).filter(id => id && !cedulaPartner.has(id)))];
      for (let i = 0; i < faltan.length; i += 500) for (const pr of await odoo.leer("res.partner", "search_read", [[["id", "in", faltan.slice(i, i + 500)]], ["vat", "name"]], { context: { active_test: false } })) cedulaPartner.set(pr.id, { cedula: String(pr.vat || "").replace(/\D/g, ""), nombre: pr.name }); }
    const conIva = new Set([...impLineas.filter(g => Math.abs(Number(g.balance) || 0) > 0.005).map(g => idDe(g.move_id)), ...sinImpuesto.filter(l => RE_LINEA_IVA.test(String(l.name || ""))).map(l => idDe(l.move_id))]);
    for (const x of sinClave) {
      if (excluidas.has(x.id)) continue;   // lo que el cliente decidió no declarar (Error 31) no entra como crédito de importación
      const cia = idDe(x.company_id), pid = idDe(x.partner_id), info = cedulaPartner.get(pid) || {}, ag = agenciasDe(cia);
      const agencia = (pid && ag.has(String(pid))) || (info.cedula && ag.has(info.cedula)) || RE_AGENCIA.test(String(info.nombre || nombreDe(x.partner_id) || ""));
      const dua = RE_DUA.test(`${x.name || ""} ${x.ref || ""}`);
      if ((agencia || dua) && conIva.has(x.id)) { importaciones.set(x.id, x); const r = resumenImp(cia); r.documentos.add(x.id); { const ej = `${String(x.name || x.ref || x.id)} (${nombreDe(x.partner_id) || "sin proveedor"})`; if (r.ejemplos.length < 5 && !r.ejemplos.includes(ej)) r.ejemplos.push(ej); } }
    }
    for (const l of bases) {
      const mid = idDe(l.move_id); if (!idsSinClave.has(mid) || importaciones.has(mid)) continue;
      if ((l.tax_ids || []).some(t => impuestos.get(t)?.clase?.autorepercusion)) resumenImp(idDe(l.company_id)).autorrepercusion.add(mid);
    }
    for (const r of porCompania.values()) for (const mid of r.autorrepercusion) idsSinClave.delete(mid);
    for (const mid of importaciones.keys()) idsSinClave.delete(mid);
    for (const g of impLineas) if (importaciones.has(idDe(g.move_id))) resumenImp(idDe(g.company_id)).iva += Number(g.balance) || 0;
  }
  // «Otros cargos» de la agencia aduanal (revisión de Victor, 15-dic; ficha: particularidades.otrosCargosAgenciaIva).
  // En la factura electrónica de la agencia (con clave) el IVA pagado en el DUA viene como «otros cargos», sin impuesto
  // (o con tarifa 0 %). Con la marca en la ficha, toda línea sin IVA de un documento de la agencia es el IVA del DUA:
  // entra como crédito candidato al 13 % (base deducida: monto ÷ 13 %) y el documento se cruza con la lista de DUA.
  const otrosCargos = new Map();     // move id → monto de «otros cargos» (IVA del DUA) de documentos de la agencia
  const esLineaOtrosCargos = l => (l.tax_ids || []).every(t => (impuestos.get(t)?.clase?.tasa ?? 1) === 0);
  {
    const cand = [...sinImpuesto, ...bases.filter(esLineaOtrosCargos)].filter(l => !VENTA.includes(l.move_type) && !idsSinClave.has(idDe(l.move_id)) && otrosCargosDe(idDe(l.company_id)));
    const faltan = [...new Set(cand.map(l => idDe(l.partner_id)).filter(id => id && !cedulaPartner.has(id)))];
    for (let i = 0; i < faltan.length; i += 500) for (const pr of await odoo.leer("res.partner", "search_read", [[["id", "in", faltan.slice(i, i + 500)]], ["vat", "name"]], { context: { active_test: false } })) cedulaPartner.set(pr.id, { cedula: String(pr.vat || "").replace(/[^\dA-Za-z]/g, ""), nombre: pr.name || "" });
    const lineas = cand.filter(l => esAgencia(idDe(l.company_id), idDe(l.partner_id)));
    for (const l of lineas) { const mid = idDe(l.move_id); otrosCargos.set(mid, (otrosCargos.get(mid) || 0) + (Number(l.balance) || 0)); textoLinea.set(mid, `${textoLinea.get(mid) || ""} ${l.name || ""}`); }
    const nuevos = [...otrosCargos.keys()].filter(mid => !importaciones.has(mid) && Math.abs(otrosCargos.get(mid)) > 0.005);
    for (let i = 0; i < nuevos.length; i += 1000) for (const m of await odoo.leer("account.move", "search_read", [[["id", "in", nuevos.slice(i, i + 1000)]], ["name", "ref", "date", "invoice_date", "partner_id", "company_id"]], {})) {
      importaciones.set(m.id, { ...m, otrosCargos: true }); const r = resumenImp(idDe(m.company_id)); r.documentos.add(m.id);
      { const ej = `${String(m.name || m.ref || m.id)} (${nombreDe(m.partner_id) || "sin proveedor"}, otros cargos)`; if (r.ejemplos.length < 5 && !r.ejemplos.includes(ej)) r.ejemplos.push(ej); }
    }
    for (const mid of otrosCargos.keys()) if (!importaciones.has(mid)) otrosCargos.delete(mid);
  }
  // Arrastre de DUA (revisión de Victor, 15-dic): cada documento de la agencia con IVA se cruza con la lista de DUA del
  // cliente (db.duas). El crédito va en el mes del documento de la agencia, no en el del DUA. Respaldado → se anota el
  // documento y el mes del crédito; documento sin DUA en la lista → aviso; DUA sin documento → pendiente (pasa al mes
  // siguiente, y se avisa si lleva mucho). Si el documento aparece después de presentado el mes que tomó el crédito, se
  // pide rectificar. La fecha contable (date) debe ser la del documento de la agencia (invoice_date): si no, se avisa.
  const duas = new Map();            // cia → { respaldados, sinDua, pendientes, rectificar, fechasDistintas }
  const ivaDoc = new Map();          // move id → IVA del documento de importación (impuesto de Odoo + línea sin impuesto)
  for (const g of impLineas) if (importaciones.has(idDe(g.move_id)) && !otrosCargos.has(idDe(g.move_id))) ivaDoc.set(idDe(g.move_id), (ivaDoc.get(idDe(g.move_id)) || 0) + (Number(g.balance) || 0));
  for (const [mid, v] of otrosCargos) ivaDoc.set(mid, (ivaDoc.get(mid) || 0) + v);   // factura de la agencia con clave: el IVA del DUA es solo «otros cargos» (el de sus honorarios no)
  for (const l of sinImpuesto) if (importaciones.has(idDe(l.move_id)) && !otrosCargos.has(idDe(l.move_id)) && RE_LINEA_IVA.test(String(l.name || ""))) ivaDoc.set(idDe(l.move_id), (ivaDoc.get(idDe(l.move_id)) || 0) + (Number(l.balance) || 0));
  if (db && db.duas) {
    const textoDoc = new Map();      // move id → texto donde buscar el número de DUA (nombre, referencia, etiquetas de líneas)
    for (const x of importaciones.values()) textoDoc.set(x.id, `${x.name || ""} ${x.ref || ""}`);
    for (const l of sinImpuesto) if (importaciones.has(idDe(l.move_id))) textoDoc.set(idDe(l.move_id), `${textoDoc.get(idDe(l.move_id)) || ""} ${l.name || ""}`);
    for (const [mid, t] of textoLinea) if (importaciones.has(mid)) textoDoc.set(mid, `${textoDoc.get(mid) || ""} ${t}`);
    const norm = t => String(t || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
    const presentada = (cia, per) => { try { const dec = db.declaraciones ? db.declaraciones({ companiaId: cia, impuesto: "150", periodo: per })[0] : null; return dec && dec.estado === "presentada"; } catch { return false; } };
    const ciasImp = new Set([...importaciones.values()].map(x => idDe(x.company_id)));
    for (const cia of ciasImp) {
      const r = { respaldados: [], sinDua: [], pendientes: [], rectificar: [], fechasDistintas: [] };
      const lista = db.duas({ companiaId: cia }).filter(d => d.estado !== "cerrado");
      const docs = [...importaciones.values()].filter(x => idDe(x.company_id) === cia);
      for (const x of docs) {
        const fechaDoc = String(x.invoice_date || x.date || "").slice(0, 10), fechaCont = String(x.date || "").slice(0, 10), mesDoc = fechaDoc.slice(0, 7);
        const iva = r2(ivaDoc.get(x.id) || 0), texto = norm(textoDoc.get(x.id));
        if (fechaDoc && fechaCont && fechaDoc.slice(0, 7) !== fechaCont.slice(0, 7)) r.fechasDistintas.push({ documento: String(x.name || x.ref || x.id), fechaDocumento: fechaDoc, fechaContable: fechaCont });
        const dua = lista.find(d => d.numero_norm.length >= 6 && texto.includes(d.numero_norm));
        if (!dua) { r.sinDua.push({ documento: String(x.name || x.ref || x.id), proveedor: nombreDe(x.partner_id) || null, fecha: fechaDoc, iva }); continue; }
        const mesCredito = mesDoc || mes;
        if (dua.estado === "pendiente" || dua.documento_id !== x.id) db.respaldarDua(dua.id, { documentoId: x.id, documento: String(x.name || x.ref || x.id), documentoFecha: fechaDoc, documentoIva: iva, mesCredito });
        r.respaldados.push({ dua: dua.numero, fechaDua: dua.fecha, ivaLista: dua.iva, documento: String(x.name || x.ref || x.id), fecha: fechaDoc, iva, mesCredito, mesOrigen: dua.mes_origen });
        // el DUA venía de una lista anterior y el mes que toma el crédito ya se presentó: rectificar
        if (mesCredito < mes && presentada(cia, mesCredito)) r.rectificar.push({ dua: dua.numero, documento: String(x.name || x.ref || x.id), mesCredito, iva });
      }
      for (const d of db.duas({ companiaId: cia, estado: "pendiente" })) r.pendientes.push({ dua: d.numero, fecha: d.fecha, iva: d.iva, mesOrigen: d.mes_origen, meses: Math.max(0, (Number(mes.slice(0, 4)) - Number(d.mes_origen.slice(0, 4))) * 12 + Number(mes.slice(5, 7)) - Number(d.mes_origen.slice(5, 7))) });
      duas.set(cia, r);
    }
    // compañías con DUA pendientes pero sin documentos de agencia este mes: igual se listan
    for (const d of db.duas({ estado: "pendiente" })) if (!duas.has(d.compania_id)) duas.set(d.compania_id, { respaldados: [], sinDua: [], rectificar: [], fechasDistintas: [], pendientes: db.duas({ companiaId: d.compania_id, estado: "pendiente" }).map(x => ({ dua: x.numero, fecha: x.fecha, iva: x.iva, mesOrigen: x.mes_origen, meses: Math.max(0, (Number(mes.slice(0, 4)) - Number(x.mes_origen.slice(0, 4))) * 12 + Number(mes.slice(5, 7)) - Number(x.mes_origen.slice(5, 7))) })) });
  }
  const agIvaEnCosto = cia => {
    const k = `${cia}|iva-importacion|purchase`;
    if (!agregados.has(k)) agregados.set(k, { companiaId: cia, impuestoId: null, nombre: "IVA de importación (DUA) sin impuesto de Odoo (base deducida: IVA ÷ 13 %)", clase: { tarifa: "13", tasa: 13, etiqueta: "13%", derecho: true, noAcreditable: false, uso: "purchase", porImportacion: true }, uso: "purchase", base: 0, impuesto: 0, exoBase: 0, exoImpuesto: 0, docs: new Set(), docsExo: new Set() });
    return agregados.get(k);
  };
  const sinIvaSinClasificar = new Map();   // cia → { compras: Map(partner → {…}), ventas: Map }
  for (const l of sinImpuesto) {
    const uso = VENTA.includes(l.move_type) ? "sale" : "purchase", signo = uso === "sale" ? -1 : 1, cia = idDe(l.company_id), pid = idDe(l.partner_id);
    if (uso === "purchase" && idsSinClave.has(idDe(l.move_id))) continue;     // sin comprobante: ya apartada (Error 30)
    if (uso === "purchase" && excluidas.has(idDe(l.move_id))) continue;     // no se declara por decisión del cliente (Error 31)
    if (uso === "purchase" && importaciones.has(idDe(l.move_id))) {             // importación (Error 30): solo cuenta su línea de IVA
      if (otrosCargos.has(idDe(l.move_id))) { const iva = Number(l.balance) || 0, a = agIvaEnCosto(cia), r = resumenImp(cia); a.impuesto += iva; a.base += iva / 0.13; a.docs.add(idDe(l.move_id)); r.iva += iva; r.otrosCargos = r2((r.otrosCargos || 0) + iva); }
      else if (RE_LINEA_IVA.test(String(l.name || ""))) { const iva = Number(l.balance) || 0, a = agIvaEnCosto(cia), r = resumenImp(cia); a.impuesto += iva; a.base += iva / 0.13; a.docs.add(idDe(l.move_id)); r.iva += iva; r.ivaEnCosto += iva; r.cuentas.add(nombreDe(l.account_id) || "cuenta sin nombre"); }
      continue;
    }
    const regla = reglaSinIva(cia, pid, uso), clase = regla ? claseSinIva(regla, uso) : null;
    if (clase) { const a = agRegla(cia, clase, uso); if (clase.exonerado) { a.exoBase += signo * (Number(l.balance) || 0); a.docsExo.add(idDe(l.move_id)); } else { a.base += signo * (Number(l.balance) || 0); a.docs.add(idDe(l.move_id)); } continue; }
    const s = sinIvaSinClasificar.get(cia) || { compras: new Map(), ventas: new Map() }, g = uso === "sale" ? s.ventas : s.compras;
    const info = cedulaPartner.get(pid) || {}, e = g.get(pid || 0) || { partnerId: pid || null, nombre: info.nombre || nombreDe(l.partner_id) || "sin tercero", cedula: info.cedula || null, documentos: new Set(), base: 0 };
    e.base += signo * (Number(l.balance) || 0); e.documentos.add(idDe(l.move_id)); g.set(pid || 0, e); sinIvaSinClasificar.set(cia, s);
  }
  const vencidas = new Map(), exoUsadas = new Map();   // por compañía
  for (const l of bases) {
    const uso = VENTA.includes(l.move_type) ? "sale" : "purchase", signo = uso === "sale" ? -1 : 1, cia = idDe(l.company_id);
    if (uso === "purchase" && excluidas.has(idDe(l.move_id))) { excluidas.get(idDe(l.move_id)).base += signo * (Number(l.balance) || 0); continue; }
    if (uso === "purchase" && idsSinClave.has(idDe(l.move_id))) { apartar(cia, "base", signo * (Number(l.balance) || 0), movSinClave.get(idDe(l.move_id))); continue; }
    if (uso === "purchase") { const k = `${cia}|${idDe(l.move_id)}`; porDocCompra.set(k, (porDocCompra.get(k) || 0) + signo * (Number(l.balance) || 0)); }
    if (uso === "purchase" && otrosCargos.has(idDe(l.move_id)) && esLineaOtrosCargos(l)) {    // «otros cargos» de la agencia = IVA del DUA (ficha)
      const iva = signo * (Number(l.balance) || 0), a = agIvaEnCosto(cia), r = resumenImp(cia);
      a.impuesto += iva; a.base += iva / 0.13; a.docs.add(idDe(l.move_id)); r.iva += iva; r.otrosCargos = r2((r.otrosCargos || 0) + iva);
      continue;
    }
    const exoImp = Number(l.total_exonerate_cc) || 0;
    for (const impId of l.tax_ids || []) {
      // Error 33: un impuesto del 0 % (exento/no sujeto) que el contador clasifica distinto para este tercero
      const cl = impuestos.get(impId)?.clase, regla = cl && cl.tasa === 0 && !cl.excluido ? reglaSinIva(cia, idDe(l.partner_id), uso) : null, claseR = regla ? claseSinIva(regla, uso) : null;
      const a = claseR ? agRegla(cia, claseR, uso) : ag(cia, impId, uso); a.base += signo * (Number(l.balance) || 0); a.docs.add(idDe(l.move_id));
      // la parte exonerada: el IVA que no se cobró y la base que lo generaba (IVA exonerado ÷ tasa)
      if (exoImp && a.clase && a.clase.tasa > 0) { a.exoImpuesto += exoImp; a.exoBase += exoImp / (a.clase.tasa / 100); a.docsExo.add(idDe(l.move_id)); }
    }
    if (exoImp) {
      const e = exoneraciones.get(idDe(l.exoneration_id));
      const etiqueta = e ? `${e.name}${e.document_number ? ` (${e.document_number})` : ""}` : nombreDe(l.exoneration_id) || "exoneración sin detalle";
      if (!exoUsadas.has(cia)) exoUsadas.set(cia, new Set()); exoUsadas.get(cia).add(etiqueta);
      if (e && e.date_expirate && String(e.date_expirate).slice(0, 10) < String(l.date).slice(0, 10)) { if (!vencidas.has(cia)) vencidas.set(cia, new Set()); vencidas.get(cia).add(`${etiqueta} venció el ${String(e.date_expirate).slice(0, 10)}`); }
    }
  }
  for (const g of impLineas) {
    const uso = VENTA.includes(g.move_type) ? "sale" : "purchase", signo = uso === "sale" ? -1 : 1;
    if (uso === "purchase" && excluidas.has(idDe(g.move_id))) { excluidas.get(idDe(g.move_id)).impuesto += signo * (Number(g.balance) || 0); continue; }
    if (uso === "purchase") { const k = `${idDe(g.company_id)}|${idDe(g.move_id)}`; porDocIva.set(k, (porDocIva.get(k) || 0) + signo * (Number(g.balance) || 0)); }
    if (uso === "purchase" && idsSinClave.has(idDe(g.move_id))) { apartar(idDe(g.company_id), "impuesto", signo * (Number(g.balance) || 0), null); continue; }
    ag(idDe(g.company_id), idDe(g.tax_line_id), uso).impuesto += signo * (Number(g.balance) || 0);
  }
  // Error 31: compras grandes de partes relacionadas o inusuales. Una sola factura que es buena parte de las
  // compras del mes (HACIENDA_COMPRA_INUSUAL_PCT, 50 % por omisión, y al menos ₡1 000 000), o cualquier compra
  // relevante a una compañía del mismo grupo, se marca antes de tomarla como crédito: el contador decide.
  const pctInusual = Math.max(10, Number(cfg.HACIENDA_COMPRA_INUSUAL_PCT) || 50), minimoInusual = Number(cfg.HACIENDA_COMPRA_INUSUAL_MINIMO) || 1000000;
  const comprasInusuales = new Map();   // cia → [{ documento, proveedor, base, porcentaje, motivo }]
  {
    const totalCia = new Map();
    for (const [k, v] of porDocCompra) { const cia = Number(k.split("|")[0]); totalCia.set(cia, (totalCia.get(cia) || 0) + v); }
    const idsDoc = [...porDocCompra.keys()].map(k => Number(k.split("|")[1]));
    const docs = new Map();
    for (let i = 0; i < idsDoc.length; i += 1000) for (const m of await odoo.leer("account.move", "search_read", [[["id", "in", idsDoc.slice(i, i + 1000)]], ["name", "ref", "partner_id", "company_id"]], {})) docs.set(m.id, m);
    const idsPart = [...new Set([...docs.values()].map(m => idDe(m.partner_id)).filter(Boolean))];
    const cedulaDe = new Map();
    for (let i = 0; i < idsPart.length; i += 500) for (const p of await odoo.leer("res.partner", "search_read", [[["id", "in", idsPart.slice(i, i + 500)]], ["vat"]], { context: { active_test: false } })) cedulaDe.set(p.id, String(p.vat || "").replace(/\D/g, ""));
    for (const [k, base] of porDocCompra) {
      const [ciaS, movS] = k.split("|"), cia = Number(ciaS), m = docs.get(Number(movS)); if (!m || base <= 0) continue;
      const total = totalCia.get(cia) || 0, pct = total > 0 ? base / total * 100 : 0, pid = idDe(m.partner_id);
      const rel = relacionadasDe(cia), relacionada = Boolean(pid && (rel.has(String(pid)) || (cedulaDe.get(pid) && rel.has(cedulaDe.get(pid)))));
      const grande = pct >= pctInusual && base >= minimoInusual;
      if (!relacionada && !grande) continue;
      if (relacionada && base < 100000) continue;
      const motivo = [relacionada ? "parte relacionada (ficha del cliente)" : null, grande ? `${Math.round(pct)} % de las compras del mes` : null].filter(Boolean).join("; ");
      if (!comprasInusuales.has(cia)) comprasInusuales.set(cia, []);
      comprasInusuales.get(cia).push({ documento: String(m.name || m.ref || m.id), proveedor: nombreDe(m.partner_id) || "sin proveedor", base: r2(base), iva: r2(porDocIva.get(k) || 0), porcentaje: Math.round(pct), motivo, relacionada, grande });
    }
    for (const l of comprasInusuales.values()) l.sort((a, b) => b.base - a.base);
  }

  // Ventas del año anterior por compañía: con ellas el portal reparte el crédito (proporción provisional
  // desde enero 2026). Y en diciembre, las del año que cierra: el factor del año siguiente, para
  // revisarlo antes de que el portal lo aplique.
  const anioAnterior = String(Number(anio) - 1);
  const ciasMov = [...new Set([...agregados.values()].map(a => a.companiaId))];
  const ventasDe = async (desde, hasta) => {
    const por = new Map();
    if (!ciasMov.length) return por;
    let lineas;
    const dom = [["parent_state", "=", "posted"], ["date", ">=", desde], ["date", "<", hasta], ["move_type", "in", VENTA], ["tax_ids", "!=", false], ["company_id", "in", ciasMov]];
    try { lineas = await odoo.leerTodo("account.move.line", dom, ["company_id", "move_type", "tax_ids", "balance", "total_exonerate_cc"]); }
    catch { lineas = await odoo.leerTodo("account.move.line", dom, ["company_id", "move_type", "tax_ids", "balance"]); }
    for (const l of lineas) {
      const cia = idDe(l.company_id), exoImp = Number(l.total_exonerate_cc) || 0;
      const m = por.get(cia) || new Map();
      for (const impId of l.tax_ids || []) {
        const t = impuestos.get(impId); if (!t?.clase || t.clase.excluido) continue;
        const a = m.get(impId) || { impuestoId: impId, nombre: t.nombre, tarifa: t.clase.tarifa, tasa: t.clase.tasa, derecho: t.clase.derecho, uso: "sale", base: 0, exoBase: 0 };
        a.base += -(Number(l.balance) || 0);
        if (exoImp && t.clase.tasa > 0) a.exoBase += exoImp / (t.clase.tasa / 100);
        m.set(impId, a);
      }
      por.set(cia, m);
    }
    return por;
  };
  const ventasAnioAnterior = await ventasDe(`${anioAnterior}-01-01`, `${anio}-01-01`);
  const ventasAnioActual = mes.endsWith("-12") ? await ventasDe(`${anio}-01-01`, `${Number(anio) + 1}-01-01`) : null;
  log(`Ventas del año anterior (${anioAnterior}) leídas para ${ventasAnioAnterior.size} compañías${ventasAnioActual ? `; diciembre: también las de ${anio} para el factor de ${Number(anio) + 1}` : ""}`);

  // mes anterior, solo totales de IVA por compañía (para la regla de variación)
  const anterior = new Map();
  for (const g of await odoo.leerTodo("account.move.line", [["parent_state", "=", "posted"], ["date", ">=", dA], ["date", "<", hA], ["move_type", ...tipoDoc], ["tax_line_id", "!=", false]], ["company_id", "move_type", "balance"])) {
    const cia = idDe(g.company_id), x = anterior.get(cia) || { debito: 0, credito: 0 };
    if (VENTA.includes(g.move_type)) x.debito += -(Number(g.balance) || 0); else x.credito += Number(g.balance) || 0;
    anterior.set(cia, x);
  }

  // Error 27 / 28: ventas registradas fuera de facturas. Algunos clientes registran las ventas del mes en un
  // asiento manual del diario («Registro de ingresos por ventas de <mes>»): ingreso al haber y «IVA por pagar»
  // al haber. Se leen esos asientos, se deduce la tarifa (IVA ÷ base) y, si la compañía no tiene ventas en
  // facturas, entran al 150 como ventas por asiento resumen; si la tarifa no se deduce, queda en rojo. Lo que
  // no se reconoce sigue contando como «ingresos fuera de facturas» (Error 28). Los asientos manuales que tocan
  // el IVA sin ingresos (ajustes de IVA no acreditable, por ejemplo) se listan para que el contador los vea.
  const leerVentasPorAsiento = async (desde, hasta, soloCias = null) => {
  const ingresosFuera = new Map(), ventasPorAsiento = new Map(), ajustesIva = new Map();
  try {
    const lineasEntry = await odoo.leerTodo("account.move.line", [["parent_state", "=", "posted"], ["date", ">=", desde], ["date", "<", hasta], ["move_type", "=", "entry"], ...(soloCias ? [["company_id", "in", soloCias]] : [])], ["company_id", "move_id", "account_id", "balance"]);
    const cuentasE = await leerCuentas(odoo, lineasEntry.map(l => idDe(l.account_id)));
    const esIngreso = c => c && c.tipo === "income";
    const esIvaPagar = c => c && /^liability/.test(c.tipo) && /\biva\b|impuesto (al|de) valor agregado|d[eé]bito fiscal/i.test(c.nombre) && !/acredit|cr[eé]dito|soportad|compras|reten/i.test(c.nombre);
    const esIvaCredito = c => c && /^asset/.test(c.tipo) && /\biva\b|cr[eé]dito fiscal/i.test(c.nombre) && /acredit|cr[eé]dito|soportad|compras/i.test(c.nombre);
    const porMove = new Map();
    for (const l of lineasEntry) {
      const k = `${idDe(l.company_id)}|${idDe(l.move_id)}`, c = cuentasE.get(idDe(l.account_id)), bal = Number(l.balance) || 0;
      const m = porMove.get(k) || { cia: idDe(l.company_id), move: idDe(l.move_id), nombre: nombreDe(l.move_id), ingreso: 0, ivaPagar: 0, ivaCredito: 0 };
      if (esIngreso(c)) m.ingreso += -bal; else if (esIvaPagar(c)) m.ivaPagar += -bal; else if (esIvaCredito(c)) m.ivaCredito += bal;
      porMove.set(k, m);
    }
    const TARIFAS_VENTA = [["13", 13], ["4", 4], ["2", 2], ["1", 1], ["05", 0.5]];
    for (const m of porMove.values()) {
      if (m.ingreso > 0.005) {
        ingresosFuera.set(m.cia, r2((ingresosFuera.get(m.cia) || 0) + m.ingreso));
        const ratio = m.ivaPagar > 0 ? m.ivaPagar / m.ingreso * 100 : 0;
        const t = m.ivaPagar > 0 ? TARIFAS_VENTA.find(([, tasa]) => Math.abs(ratio - tasa) <= Math.max(0.3, tasa * 0.02)) : null;
        if (!ventasPorAsiento.has(m.cia)) ventasPorAsiento.set(m.cia, []);
        // sin tarifa única: si todo el IVA fuera al 13 %, cuánto sería gravado y cuánto sin IVA (mezcla típica: 13 % + exentas)
        const base13 = !t && m.ivaPagar > 0 ? r2(m.ivaPagar / 0.13) : null, sinIva = base13 != null && base13 <= m.ingreso ? r2(m.ingreso - base13) : null;
        ventasPorAsiento.get(m.cia).push({ asiento: m.nombre, base: r2(m.ingreso), iva: r2(m.ivaPagar), tarifa: t ? t[0] : null, tasa: t ? t[1] : null, ratio: r2(ratio), ...(sinIva != null ? { siTodoAl13: { gravadas: base13, sinIva } } : {}) });
      } else if (Math.abs(m.ivaPagar) > 0.005 || Math.abs(m.ivaCredito) > 0.005) {
        if (!ajustesIva.has(m.cia)) ajustesIva.set(m.cia, []);
        ajustesIva.get(m.cia).push({ asiento: m.nombre, ivaPagar: r2(-m.ivaPagar), ivaCredito: r2(m.ivaCredito) });
      }
    }
  } catch (e) { log(`Ventas por asiento: no se pudieron leer (${e.message}); la regla de cero ventas queda solo con compras`); }
  return { ingresosFuera, ventasPorAsiento, ajustesIva };
  };
  const { ingresosFuera, ventasPorAsiento, ajustesIva } = await leerVentasPorAsiento(d, h);
  // Error 83 (log del 30-dic): quien registra sus ventas por asiento no tiene ventas «en facturas» del año anterior, y el
  // factor de crédito salía en 100 % por «sin ventas conocidas». Se leen también sus ventas por asiento del año anterior.
  const sinFacturasAntes = [...new Set([...ciasMov, ...ingresosFuera.keys()])].filter(cia => !ventasAnioAnterior.has(cia));
  const asientosAnioAnterior = sinFacturasAntes.length ? (await leerVentasPorAsiento(`${anioAnterior}-01-01`, `${anio}-01-01`, sinFacturasAntes)).ventasPorAsiento : new Map();

  // --- Señales del periodo por compañía: borradores, notas sin ligar, estado en Hacienda
  const porCia = (filas, f) => { const m = new Map(); for (const x of filas) { const cia = idDe(x.company_id); m.set(cia, (m.get(cia) || 0) + f(x)); } return m; };
  const borradores = porCia(await odoo.leer("account.move", "read_group", [[["state", "=", "draft"], ["move_type", ...tipoDoc], ["date", ">=", d], ["date", "<", h]], [], ["company_id"]], { lazy: false }), x => x.__count);
  const notas = porCia(await odoo.leer("account.move", "read_group", [[["state", "=", "posted"], ["move_type", "in", ["in_refund", "out_refund"]], ["reversed_entry_id", "=", false], ["date", ">=", d], ["date", "<", h]], [], ["company_id"]], { lazy: false }), x => x.__count);
  let campoMH = null, rechazados = new Map(), sinAceptar = new Map(); const estadosVistos = new Set();
  for (const campo of CAMPOS_ESTADO_MH) {
    try {
      const g = await odoo.leer("account.move", "read_group", [[["state", "=", "posted"], ["move_type", ...tipoDoc], ["date", ">=", d], ["date", "<", h]], [], ["company_id", "move_type", campo]], { lazy: false });
      if (!g.length || g.every(x => x[campo] === undefined || x[campo] === false)) continue;
      campoMH = campo;
      for (const x of g) {
        const v = String(x[campo] || "").toLowerCase(), cia = idDe(x.company_id);
        if (/rechaz/.test(v)) rechazados.set(cia, (rechazados.get(cia) || 0) + x.__count);
        else if (x.move_type === "in_invoice" && !/acept|accept/.test(v)) { sinAceptar.set(cia, (sinAceptar.get(cia) || 0) + x.__count); estadosVistos.add(v || "-"); }
      }
      break;
    } catch { /* ese campo no existe en esta instancia */ }
  }
  log(campoMH ? `Estado en Hacienda leído de ${campoMH}` : "Sin campo de estado en Hacienda en esta instancia");

  // --- 270: compras del mes sin comprobante electrónico (las mismas que se apartaron del 150)
  const idsProv = [...new Set(sinClave.filter(x => x.move_type === "in_invoice").map(x => idDe(x.partner_id)).filter(Boolean))];
  const proveedores = new Map();
  for (let i = 0; i < idsProv.length; i += 500) for (const p of await odoo.leer("res.partner", "search_read", [[["id", "in", idsProv.slice(i, i + 500)]], ["name", "vat"]], { context: { active_test: false } })) proveedores.set(p.id, p);

  // --- Renta: qué formulario le toca a cada compañía (Error 65 del log del 27-dic). Como en Odoo: por el tipo de
  // identificación del contribuyente (res.partner.type_vat del contacto de la compañía); la ficha del cliente manda.
  const tipoVat = new Map();
  try {
    const socios = [...companias.values()].map(c => idDe(c.partner_id)).filter(Boolean);
    const leidos = socios.length ? await odoo.leer("res.partner", "search_read", [[["id", "in", socios]], ["type_vat"]], { context: { active_test: false } }) : [];
    const porSocio = new Map(leidos.map(p => [p.id, p.type_vat || null]));
    for (const c of companias.values()) tipoVat.set(c.id, porSocio.get(idDe(c.partner_id)) || null);
  } catch (e) { log(`Sin leer el tipo de identificación de las compañías (${e.message}): el formulario de renta sale del largo de la cédula`); }

  // --- Renta (101, 102 o 103): acumulado del EJERCICIO FISCAL de cada compañía hasta el mes de trabajo, por cuenta.
  // Error 75 (log del 30-dic): no todas cierran en diciembre. El mes de cierre sale de la ficha del cliente y, si no lo
  // dice, de Odoo (res.company.fiscalyear_last_month); 12 por omisión. Error 73: se suma solo hasta el último día del mes
  // de trabajo (antes sumaba todo el año calendario, incluidos los meses posteriores al corte).
  const cierreOdoo = new Map();
  try { for (const c of await odoo.leer("res.company", "search_read", [[["id", "in", [...companias.keys()]]], ["fiscalyear_last_month"]], {})) cierreOdoo.set(c.id, Number(c.fiscalyear_last_month) || null); }
  catch (e) { log(`Sin leer el mes de cierre fiscal de las compañías (${e.message}): se supone diciembre salvo lo que diga la ficha`); }
  const ejercicioDe = cia => { const f = Number(fichaDe(cia)?.particularidades?.cierreFiscal) || null, o = cierreOdoo.get(cia) || null; return { ...ejercicioFiscal(mes, f || o || 12), origen: f ? "ficha del cliente" : o ? "Odoo" : "por omisión" }; };
  const porCierre = new Map();
  for (const cia of companias.keys()) { const e = ejercicioDe(cia); porCierre.set(e.mesCierre, [...(porCierre.get(e.mesCierre) || []), cia]); }
  const RESULTADOS_RENTA = ["income", "income_other", "expense", "expense_direct_cost", "expense_depreciation"];
  const anual = [], apuntesEjercicio = new Map(), borradorEjercicio = new Map();
  for (const [m, cias] of porCierre) {
    const e = ejercicioFiscal(mes, m), rango = [["date", ">=", e.desde], ["date", "<=", e.hasta], ["company_id", "in", cias]];
    anual.push(...await odoo.leer("account.move.line", "read_group", [[["parent_state", "=", "posted"], ...rango, ["account_id.account_type", "in", RESULTADOS_RENTA]], ["balance:sum"], ["company_id", "account_id"]], { lazy: false }));
    // Error 74: para decir qué compañías con movimientos se quedaron sin declaración de renta, y por qué
    try {
      for (const x of await odoo.leer("account.move.line", "read_group", [[["parent_state", "=", "posted"], ...rango], ["balance:sum"], ["company_id"]], { lazy: false })) apuntesEjercicio.set(idDe(x.company_id), x.__count || 0);
      for (const x of await odoo.leer("account.move.line", "read_group", [[["parent_state", "=", "draft"], ...rango, ["account_id.account_type", "in", RESULTADOS_RENTA]], ["balance:sum"], ["company_id"]], { lazy: false })) borradorEjercicio.set(idDe(x.company_id), x.__count || 0);
    } catch (e2) { log(`Sin contar los movimientos del ejercicio: ${e2.message}`); }
  }
  // Tabla de tramos de personas físicas por periodo (Error 70): la Oficina calcula el impuesto del 101 con ella.
  let tablasRenta = {};
  try { tablasRenta = JSON.parse(readFileSync(new URL("../../data/referencia/renta-tramos.json", import.meta.url), "utf8")).periodos || {}; } catch (e) { log(`Sin tabla de tramos de renta: ${e.message}`); }
  const cuentas = await leerCuentas(odoo, anual.map(x => idDe(x.account_id)));

  // --- Armar los paquetes
  const ajustesDe = (cia, imp, per) => (db && db.ajustesDeclaracion ? db.ajustesDeclaracion(claveDeclaracion(cia, imp, per)) : null) || {};
  const paquetes = [], sinClasificar = new Map(), sinDeclaracion = [], companiasExcluidas = [], sinRenta = [];
  const ciasConMovimiento = new Set([...agregados.values()].map(a => a.companiaId));
  for (const [cia, c] of companias) {
    const nombre = c.name;
    // Compañía excluida en la ficha (revisión de Victor, 15-dic: compañías de prueba o basura en Odoo, o clientes que la
    // firma no declara): no se prepara ninguna declaración ni se lista como «sin declaración».
    { const f = db && db.fichaIva ? db.fichaIva(cia) : null; if (f?.particularidades?.excluida) { companiasExcluidas.push({ companiaId: cia, compania: nombre, motivo: f.particularidades.excluida === true ? null : String(f.particularidades.excluida) }); continue; } }
    // 150
    const mios = [...agregados.values()].filter(a => a.companiaId === cia);
    const lista = [], desconocidos = [], exentasComo01 = [], especiales = [];
    for (const a of mios) {
      if (a.clase && a.clase.excluido) continue;                                   // selectivo, cemento…: no van en el 150
      if (!a.clase) { if (Math.abs(a.base) + Math.abs(a.impuesto) > 0.005) desconocidos.push(a.nombre); continue; }
      if (a.clase.exentoComo01 && a.uso === "sale" && Math.abs(a.base) > 0.005) exentasComo01.push(a.nombre);
      if (a.clase.especial && Math.abs(a.base) + Math.abs(a.impuesto) > 0.005) especiales.push(`${a.nombre} (${a.clase.especial})`);
      lista.push({ impuestoId: a.impuestoId, nombre: a.nombre, tarifa: a.clase.tarifa, tasa: a.clase.tasa, derecho: a.clase.derecho, noAcreditable: a.clase.noAcreditable, autorepercusion: Boolean(a.clase.autorepercusion), uso: a.uso, base: r2(a.base), impuesto: r2(a.impuesto), documentos: a.docs.size,
        exoBase: r2(a.exoBase), exoImpuesto: r2(a.exoImpuesto), documentosExonerados: a.docsExo.size });
    }
    if (desconocidos.length) sinClasificar.set(cia, desconocidos);
    // Error 27: sin ventas en facturas, las ventas por asiento resumen con tarifa deducida entran al 150
    const conFacturasDeVenta = lista.some(a => a.uso === "sale" && Math.abs(a.base) > 0.005);
    const vpa = ventasPorAsiento.get(cia) || [];
    const reconocidas = [], sinTarifa = [];
    if (!conFacturasDeVenta) for (const v of vpa) (v.tarifa ? reconocidas : sinTarifa).push(v);
    for (const [tarifa, grupo] of Object.entries(reconocidas.reduce((m, v) => { (m[v.tarifa] = m[v.tarifa] || []).push(v); return m; }, {}))) {
      const base = r2(grupo.reduce((t, v) => t + v.base, 0)), impuesto = r2(grupo.reduce((t, v) => t + v.iva, 0));
      lista.push({ impuestoId: null, nombre: `ventas por asiento resumen (${grupo[0].tasa} %)`, tarifa, tasa: grupo[0].tasa, derecho: true, noAcreditable: false, autorepercusion: false, uso: "sale", base, impuesto, documentos: grupo.length, exoBase: 0, exoImpuesto: 0, documentosExonerados: 0, porAsiento: true });
    }
    const ingresosNoReconocidos = r2((ingresosFuera.get(cia) || 0) - reconocidas.reduce((t, v) => t + v.base, 0));
    const aj = ajustesDe(cia, "150", mes);
    const previa = db && db.declaracionAnterior ? db.declaracionAnterior(cia, "150", mes) : null;
    const ficha = fichaParaPaquete(db && db.fichaIva ? db.fichaIva(cia) : null);
    const vsi = ficha?.ventasSinIva || {};
    // Error 34: la ficha puede traer las ventas del año anterior por tarifa (dictadas por el contador); mandan sobre Odoo
    const vaaFicha = ficha?.particularidades?.ventasAnioAnterior;
    const distFicha = vaaFicha && (!vaaFicha.anio || String(vaaFicha.anio) === anioAnterior) ? distribucionDeFicha(vaaFicha, vsi) : null;
    let distAnt = distFicha || (ventasAnioAnterior.has(cia) ? distribucionDeVentas([...ventasAnioAnterior.get(cia).values()], anioAnterior, vsi) : null);
    // Error 83: sin ventas en facturas el año anterior, valen las registradas por asiento si a todas se les deduce la
    // tarifa; si a alguna no, el factor queda pendiente de definir (no se supone 100 %).
    const vAnt = asientosAnioAnterior.get(cia) || [];
    let ventasAnteriorSinTarifa = false;
    if (!(distAnt && distAnt.total) && vAnt.length) {
      if (vAnt.every(v => v.tarifa)) {
        const porT = new Map(); for (const v of vAnt) porT.set(v.tarifa, (porT.get(v.tarifa) || 0) + v.base);
        const dA = distribucionDeVentas([...porT].map(([tarifa, base]) => ({ uso: "sale", tarifa, base, exoBase: 0 })), anioAnterior, vsi);
        if (dA.total > 0) distAnt = { ...dA, fuente: "asientos" };
      } else ventasAnteriorSinTarifa = true;
    }
    // Error 36: práctica del contador: ventas exentas fijas que no están en Odoo (p. ej. ₡100 para activar la proporción)
    const vef = Number(ficha?.particularidades?.ventasExentasFijas) || 0;
    if (vef > 0) lista.push({ impuestoId: null, nombre: "ventas exentas fijas (práctica del contador, ficha)", tarifa: "ex", tasa: 0, derecho: false, noAcreditable: false, autorepercusion: false, uso: "sale", base: vef, impuesto: 0, documentos: 0, exoBase: 0, exoImpuesto: 0, documentosExonerados: 0, porFicha: true });
    let factorSiguiente = null;
    if (ventasAnioActual) {
      const d = ventasAnioActual.has(cia) ? distribucionDeVentas([...ventasAnioActual.get(cia).values()], anio, vsi) : null;
      if (d && d.total) factorSiguiente = { anio: String(Number(anio) + 1), conVentasDe: anio, tipo: tipoDeFactor(d), tarifa13: tarifaAplicada(13, d), factor: r2(tarifaAplicada(13, d) / 13 * 100), distribucion: d };
    }
    // el saldo a favor vigente: el que diga la ficha (libro de saldos), si no el de la declaración anterior en la Oficina
    const saldoFicha = ficha && ficha.saldoConfirmadoEn && (!previa || ficha.saldoConfirmadoEn >= previa.periodo) ? ficha.saldoFavor : null;
    const p150 = paquete150({ compania: nombre, companiaId: cia, periodo: mes, agregados: lista, extra: {
      proporcion: aj.proporcion ?? null, ficha, distribucion: distAnt, factorSiguiente,
      saldoAFavorAnterior: aj.saldoAnterior ?? saldoFicha ?? previa?.favor ?? 0,
      fuenteSaldoAnterior: aj.saldoAnterior != null ? "indicado a mano" : saldoFicha != null ? `ficha del cliente: ${ficha.saldoFuente || "libro de saldos"} (confirmado a ${ficha.saldoConfirmadoEn})` : previa ? `declaración ${previa.periodo} en la Oficina (sin confirmar contra la Cuenta Tributaria)` : null,
      anterior: anterior.get(cia) || null, borradores: borradores.get(cia) || 0, notasSinLigar: notas.get(cia) || 0, rechazadosHacienda: rechazados.get(cia) || 0, comprasSinAceptar: sinAceptar.get(cia) || 0,
      ingresosFueraDeFacturas: ingresosNoReconocidos > 0.005 ? ingresosNoReconocidos : 0,
      ventasConocidasSinTarifa: ventasAnteriorSinTarifa || sinTarifa.length > 0 || ingresosNoReconocidos > 0.005 || undefined,
      ventasPorAsiento: reconocidas, ventasPorAsientoSinTarifa: sinTarifa, ventasPorAsientoConFacturas: conFacturasDeVenta ? vpa : [], ajustesIva: ajustesIva.get(cia) || [],
      comprasInusuales: comprasInusuales.get(cia) || [],
      excluidasPorCliente: [...excluidas.values()].filter(e => e.cia === cia).map(e => ({ documento: e.documento, proveedor: e.proveedor, nota: e.nota, autorizo: e.autorizo, base: r2(e.base), impuesto: r2(e.impuesto) })),
      destinoCompras: ficha?.particularidades?.destinoCompras || "no", ventasExentasFijas: vef || 0,
      sinIvaSinClasificar: (() => { const s = sinIvaSinClasificar.get(cia); const f = m => [...m.values()].filter(e => Math.abs(e.base) > 0.005).map(e => ({ ...e, base: r2(e.base), documentos: e.documentos.size })).sort((a, b) => b.base - a.base); return s ? { compras: f(s.compras), ventas: f(s.ventas) } : { compras: [], ventas: [] }; })(),
      duas: duas.get(cia) || null,
      importacionesSinClave: porCompania.has(cia) && (porCompania.get(cia).documentos.size || porCompania.get(cia).autorrepercusion.size) ? (r => ({ documentos: r.documentos.size, iva: r2(r.iva), ivaEnCosto: r2(r.ivaEnCosto), otrosCargos: r2(r.otrosCargos || 0), cuentas: [...r.cuentas], ejemplos: r.ejemplos, autorrepercusion: r.autorrepercusion.size }))(porCompania.get(cia)) : null,
      comprasSinComprobante: sinComprobante.has(cia) ? { documentos: sinComprobante.get(cia).documentos.size, base: r2(sinComprobante.get(cia).base), impuesto: r2(sinComprobante.get(cia).impuesto), ejemplos: sinComprobante.get(cia).ejemplos } : null,
      sinClasificar: desconocidos, exentasComo01, especiales, campoEstadoHacienda: campoMH, estadosSinAceptar: [...estadosVistos].join(", "),
      exoneraciones: [...(exoUsadas.get(cia) || [])], exoneracionesVencidas: [...(vencidas.get(cia) || [])] } });
    p150.fuentes = lista;                 // para recalcular con otros ajustes sin volver a Odoo
    p150.juez = juezDeReglas(p150);
    // Con movimiento, con declaración anterior en la Oficina o con ficha de IVA (inscrita): se prepara, aunque
    // vaya en cero (el IVA en cero también se declara). Sin nada de eso, se lista como «sin declaración».
    // (Error 28) también si solo hay ingresos en asientos del diario: así sale en rojo y no como «sin declaración».
    if (ciasConMovimiento.has(cia) || ingresosFuera.has(cia) || reconocidas.length || previa || (ficha && ficha.fuente !== "resumen")) paquetes.push(p150);
    else sinDeclaracion.push({ companiaId: cia, compania: nombre });
    // 270
    const compras = new Map();
    for (const x of sinClave.filter(x => idDe(x.company_id) === cia && x.move_type === "in_invoice")) {
      const pid = idDe(x.partner_id) || 0, pr = proveedores.get(pid), k = compras.get(pid) || { partnerId: pid || null, proveedor: pr?.name || nombreDe(x.partner_id) || "(sin proveedor)", cedula: pr?.vat || null, monto: 0, documentos: 0 };
      k.monto += Number(x.amount_untaxed) || 0; k.documentos++; compras.set(pid, k);
    }
    if (compras.size) { const p270 = paquete270({ compania: nombre, companiaId: cia, periodo: mes, compras: [...compras.values()] }); p270.juez = juezDeReglas(p270); paquetes.push(p270); }
    // Renta (acumulado del ejercicio fiscal hasta el mes de trabajo), en el formulario que le toca al contribuyente
    const ej = ejercicioDe(cia), anioRenta = ej.periodo;
    const saldos = anual.filter(x => idDe(x.company_id) === cia).map(x => { const ct = cuentas.get(idDe(x.account_id)); const bal = Number(x.balance) || 0;
      return { tipo: ct?.tipo, cuentaId: idDe(x.account_id), cuenta: ct?.nombre || String(idDe(x.account_id)), monto: /^income/.test(ct?.tipo || "") ? -bal : bal }; });
    if (saldos.length) {
      const fr = formularioRenta({ tipoVat: tipoVat.get(cia), cedula: companias.get(cia)?.vat, ficha: fichaDe(cia)?.particularidades?.formularioRenta });
      // los ajustes que una persona fijó siguen valiendo si el formulario cambió (estaban bajo el formulario anterior)
      const aj2 = [fr.impuesto, ...RENTA.filter(x => x !== fr.impuesto)].map(imp => ajustesDe(cia, imp, anioRenta)).find(a => Object.keys(a).length) || {};
      const tabla = fr.impuesto === "101" ? tablasRenta[anioRenta] : null;
      const noDed = saldos.filter(s => /^expense/.test(s.tipo || "") && /no deducible/i.test(s.cuenta)).map(s => ({ cuenta: s.cuenta, cuentaId: s.cuentaId, monto: s.monto }));
      const p102 = paqueteRenta({ impuesto: fr.impuesto, compania: nombre, companiaId: cia, periodo: anioRenta, saldos, extra: { tarifa: aj2.tarifa ?? (fr.impuesto === "102" ? 30 : undefined), creditos: aj2.creditos ?? 0,
        ...(fr.impuesto === "101" ? { tramos: tabla?.fisicas || null, tramosPeriodo: anioRenta, tramosFuente: tabla?.fuente || null } : {}),
        ejercicio: { desde: ej.desde, hasta: ej.hasta, cierra: ej.cierra, mesCierre: ej.mesCierre, origen: ej.origen }, formularioMotivo: fr.motivo, formularioOrigen: fr.origen, ...(fr.dudoso ? { formularioDudoso: true } : {}), pagosParciales: aj2.pagosParciales ?? 0, retenciones: aj2.retenciones ?? 0, noDeducibles: aj2.noDeducibles ?? noDed, hastaMes: mes, parcial: ej.parcial } });
      p102.fuentes = saldos; p102.juez = juezDeReglas(p102); paquetes.push(p102);
    } else if ((apuntesEjercicio.get(cia) || 0) > 0) {
      // Error 74: tiene movimientos en el ejercicio y no sale en ningún formulario de renta: se dice por qué
      const borr = borradorEjercicio.get(cia) || 0;
      sinRenta.push({ companiaId: cia, compania: nombre, apuntes: apuntesEjercicio.get(cia), ejercicio: `${ej.desde} a ${ej.hasta}`,
        motivo: borr ? `sus ingresos y gastos del ejercicio están en ${borr} apuntes en borrador (sin publicar): la renta solo suma lo publicado`
          : `tiene ${apuntesEjercicio.get(cia)} apuntes publicados en el ejercicio, pero ninguno en cuentas de ingresos, costos o gastos: revise en Odoo el tipo de las cuentas donde registra sus ingresos` });
    }
  }

  const de = imp => paquetes.filter(p => p.impuesto === imp);
  const renta = paquetes.filter(p => RENTA.includes(p.impuesto));
  const totales = { periodo: mes, parcial: Boolean(mesPedido || empresaPedida) || undefined, companias: companias.size - companiasExcluidas.length, excluidas: companiasExcluidas.length, declaraciones150: de("150").length, declaraciones270: de("270").length, declaraciones102: de("102").length, declaraciones101: de("101").length, declaraciones103: de("103").length,
    ivaAPagar: r2(de("150").reduce((t, p) => t + p.totales.pagar, 0)), saldosAFavor: r2(de("150").reduce((t, p) => t + p.totales.favor, 0)),
    rojo: paquetes.filter(p => p.juez.semaforo === "rojo").length, amarillo: paquetes.filter(p => p.juez.semaforo === "amarillo").length, verde: paquetes.filter(p => p.juez.semaforo === "verde").length,
    sinClasificar: sinClasificar.size };
  const alertas = [];
  const sem150 = s => de("150").filter(p => p.juez.semaforo === s).length;
  if (de("150").length) alertas.push({ nivel: "info", texto: `${de("150").length} declaraciones de IVA de ${mes} preparadas: ₡${colones(totales.ivaAPagar)} a pagar en total; ${sem150("verde")} en verde, ${sem150("amarillo")} en amarillo, ${sem150("rojo")} en rojo${de("270").length || renta.length ? ` (más ${de("270").length} informativas 270 y ${renta.length} acumulados de renta: ${RENTA.filter(f => de(f).length).map(f => `${de(f).length} en el ${f}`).join(", ") || "ninguno"})` : ""}. Están en la pestaña Hacienda.`,
    detalle: de("150").filter(p => p.totales.pagar > 0).sort((a, b) => b.totales.pagar - a.totales.pagar).slice(0, 8).map(p => `${p.compania}: ₡${colones(p.totales.pagar)} (${p.juez.semaforo})`) });
  if (sinClasificar.size) alertas.push({ nivel: "alto", texto: `${sinClasificar.size} compañías usan impuestos que no se reconocen como tarifa de IVA: hay que revisarlos antes de declarar.`, detalle: [...sinClasificar.entries()].slice(0, 8).map(([cia, xs]) => `${companias.get(cia)?.name}: ${xs.slice(0, 3).join(", ")}`) });
  const rojos = paquetes.filter(p => p.juez.semaforo === "rojo");
  if (rojos.length) alertas.push({ nivel: "alto", texto: `${rojos.length} declaraciones en rojo: el juez de reglas las frena.`, detalle: rojos.slice(0, 8).map(p => `${p.compania} ${p.formulario}: ${p.juez.observaciones.find(o => o.nivel === "critico")?.texto || ""}`) });
  if (companiasExcluidas.length) alertas.push({ nivel: "info", texto: `${companiasExcluidas.length} compañía${companiasExcluidas.length === 1 ? "" : "s"} excluida${companiasExcluidas.length === 1 ? "" : "s"} en la ficha (no se prepara nada): ${companiasExcluidas.slice(0, 8).map(x => x.compania + (x.motivo ? ` (${x.motivo})` : "")).join(", ")}${companiasExcluidas.length > 8 ? "…" : ""}. Para volver a incluir una, quite la marca en su ficha.`, detalle: [] });
  if (sinRenta.length) alertas.push({ nivel: "alto", texto: `${sinRenta.length} compañías con movimientos en su ejercicio fiscal se quedaron sin declaración de renta (ni 101, ni 102, ni 103).`,
    detalle: sinRenta.slice(0, 12).map(x => `${x.compania}: ${x.motivo}`) });
  if (sinDeclaracion.length) alertas.push({ nivel: "info", texto: `${sinDeclaracion.length} compañías sin IVA en ${mes} y sin ficha de IVA: no se preparó declaración. Si están inscritas en IVA, declaran en cero: créeles la ficha (pestaña Hacienda) y la próxima corrida las prepara.`, detalle: sinDeclaracion.slice(0, 10).map(x => x.compania) });
  if (!campoMH) alertas.push({ nivel: "info", texto: "Esta instancia no expone el estado de aceptación en Hacienda por documento: el juez no puede revisar rechazos ni compras sin aceptar.", detalle: [] });
  if (!alertas.length) alertas.push({ nivel: "ok", texto: `Sin movimiento en ${mes}.`, detalle: [] });

  return {
    agente: meta.nombre, titulo: `Declaraciones de ${mes}`, corrida: new Date().toISOString(), segundos: Math.round((Date.now() - t0) / 100) / 10, llamadasOdoo: odoo.llamadas,
    mes, totales, sinDeclaracion, sinRenta, excluidas: companiasExcluidas, paquetes, resumen: paquetes.map(p => ({ impuesto: p.impuesto, compania: p.compania, companiaId: p.companiaId, periodo: p.periodo, semaforo: p.juez.semaforo, pagar: p.totales.pagar ?? null, favor: p.totales.favor ?? null })), alertas
  };
}
