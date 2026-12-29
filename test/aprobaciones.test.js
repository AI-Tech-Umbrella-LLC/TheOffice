// Aprobaciones → Asientos propuestos: lo que pidió Victor en el log del 27-dic (Errores 46–49 y 52–56).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { OdooSimulado } from "../src/odoo-simulado.js";
import { BaseDeDatos } from "../src/servicio/db.js";
import { Corridas } from "../src/servicio/corridas.js";
import * as asientos from "../src/servicio/asientos.js";
import * as cambiario from "../src/agents/cambiario.js";
import * as extractos from "../src/agents/extractos.js";
import { verificarPagos, extractosFaltantes } from "../src/lib/pagos-extracto.js";
import { estandarDiferencial } from "../src/lib/diferencial.js";
import { instancia } from "./simulado/asientos.js";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const silencio = () => {};
const armar = (datos, cfg = {}) => ({ cfg, crearCliente: ag => new OdooSimulado(datos, { permitirEscritura: ag.meta.escribe === true }) });
const mov = (fecha, descripcion, monto, n = 1) => ({ fecha, descripcion, referencia: "", monto, saldo: null, huella: `${fecha}|${monto}|${n}` });

test("Error 48: los pagos pendientes del cierre se buscan en los extractos — hallado toma fecha y banco del extracto; si no aparece o no hay extractos se propone igual, con su aviso", async () => {
  const raiz = mkdtempSync(join(tmpdir(), "aprob-"));
  writeFileSync(join(raiz, "sim.json"), JSON.stringify(instancia()));
  const db = new BaseDeDatos(":memory:");
  const corridas = new Corridas({ db, cfg: { ODOO_SIMULADO: "sim.json", CIERRE_MES: "2026-02", CIERRE_VENTANA: 2 }, raiz, raizProyecto: RAIZ });
  // Compañía Uno subió el extracto del BCR de marzo: ahí está el pago del IVA (₡60.000), pero no el de los salarios
  db.registrarExtracto({ companiaId: 1, compania: "Compañía Uno", diarioId: 11, diario: "Banco de Costa Rica", cuentaId: 110, moneda: "CRC", archivo: "bcr-marzo.csv", formato: "csv",
    desde: "2026-03-01", hasta: "2026-03-31", saldoInicial: null, saldoFinal: null, cuadra: null }, [mov("2026-03-15", "PAGO D-104 IVA FEBRERO", -60000), mov("2026-03-16", "DEPOSITO", 60000)], "prueba");
  await corridas.correr("cierre");
  const cola = db.asientos({ estado: "propuesta" });
  const iva = cola.find(a => a.clave === "cierre|1|iva"), sal = cola.find(a => a.clave === "cierre|1|101"), ccss = cola.find(a => a.clave === "cierre|2|102");

  assert.equal(iva.pago.estado, "hallado");
  assert.equal(iva.fecha, "2026-03-15", "la fecha es la del pago en el banco, no el último día del mes");
  const contra = iva.lineas.find(l => l.rol === "contrapartida");
  assert.deepEqual([contra.cuentaId, contra.credito, iva.diario_id], [110, 60000, 11], "el banco y el diario son los del extracto donde está el pago");
  assert.equal(iva.porDefinir, false, "antes quedaba «banco por definir»: ahora lo dice el extracto");
  assert.match(iva.aviso, /Pago hallado en el extracto de Banco de Costa Rica: 2026-03-15/);

  assert.equal(sal.pago.estado, "no-aparece", "hay extractos de la compañía y el pago no está: se propone igual");
  assert.match(sal.aviso, /No aparece una salida de ₡2\D000\D000 /);
  assert.match(sal.aviso, /confirme que de verdad no esté pagado/);
  assert.ok(!/créditos fiscales/.test(sal.aviso), "los salarios no se cancelan con créditos fiscales");
  assert.equal(sal.fecha, "2026-02-28");

  assert.equal(ccss.pago.estado, "sin-extractos");
  assert.match(ccss.aviso, /No hay extractos bancarios cargados de esta compañía/);

  // Un impuesto que no aparece en los extractos: el aviso ofrece verificar en la OVi con el plugin
  const v = verificarPagos([{ clave: "cierre|1|iva", companiaId: 1, compania: "Uno", mes: "2026-02", fecha: "2026-02-28", referencia: "Liquidación de IVA", motivo: "",
    lineas: [{ cuentaId: 103, debito: 500, credito: 0, rol: "puente" }, { cuentaId: 109, credito: 500, debito: 0, rol: "contrapartida" }] }],
    { extractos: db.extractos({ estado: "activo" }), lineas: db.lineasExtracto({ estados: ["pendiente"] }) });
  assert.match(v.asientos[0].aviso, /créditos fiscales o saldos a favor \(se puede verificar en la OVi \/ TRIBU-CR con el plugin de Hacienda\)/);
  assert.deepEqual(v.resumen, { hallados: 0, noAparecen: 1, sinExtractos: 0 });

  // Error 49: qué estados de cuenta faltan para verificar los pagos del periodo
  const bancos = [{ id: 10, nombre: "Banco Nacional", companiaId: 1 }, { id: 11, nombre: "Banco de Costa Rica", companiaId: 1 }, { id: 20, nombre: "BCR", companiaId: 2 }, { id: 21, nombre: "BAC", companiaId: 2 }];
  const f = extractosFaltantes(db.asientos({ estado: "propuesta", tipo: "cierre" }), bancos, db.extractos({ estado: "activo" }));
  assert.deepEqual(f.faltan.map(x => [x.compania, x.mes, x.bancos]), [["Compañía Dos", "2026-02", ["BCR", "BAC"]], ["Compañía Uno", "2026-02", ["Banco Nacional"]]]);
});

// Cuatro compañías: tres con sus cuentas de diferencial configuradas (dos usan 4.02.01, una 4.03.01) y la Cuatro sin nada.
function conDolares() {
  const USD = [2, "USD"], CRC = [3, "CRC"], C = n => [n, `Cía ${n}`];
  const cta = (id, code, name, account_type, cia, extra = {}) => ({ id, code, name, account_type, company_ids: [cia], deprecated: false, currency_id: false, ...extra });
  let id = 0;
  const l = (cia, cuenta, nombre, fecha, balance, me, extra = {}) => ({ id: ++id, company_id: C(cia), account_id: [cuenta, nombre], date: fecha, parent_state: "posted", balance, amount_currency: me, currency_id: USD, ...extra });
  const cfgDe = (n, g, p, d) => ({ id: n, name: `Cía ${n}`, currency_id: CRC, income_currency_exchange_account_id: g ? [g, "Ingreso por diferencial cambiario"] : false,
    expense_currency_exchange_account_id: p ? [p, "Gasto por diferencial cambiario"] : false, currency_exchange_journal_id: d ? [d, "Diferencias de cambio"] : false });
  return {
    "res.company": [cfgDe(1, 90, 91, 70), cfgDe(2, 92, 93, 71), cfgDe(3, 94, 95, 72), cfgDe(4, null, null, null)],
    "res.currency": [{ id: 2, name: "USD" }, { id: 3, name: "CRC" }],
    "res.currency.rate": [{ id: 1, currency_id: USD, company_id: false, name: "2026-02-27", rate: 1 / 500 }],
    "account.account": [
      cta(90, "4.02.01", "Ingreso por diferencial cambiario", "income_other", 1), cta(91, "5.06.01", "Gasto por diferencial cambiario", "expense", 1),
      cta(92, "4.02.01", "Ingreso por diferencial cambiario", "income_other", 2), cta(93, "5.06.01", "Gasto por diferencial cambiario", "expense", 2),
      cta(94, "4.03.01", "Ingreso por diferencial cambiario", "income_other", 3), cta(95, "5.06.01", "Gasto por diferencial cambiario", "expense", 3),
      // la Cuatro tiene la de gasto en su plan (sin configurar) y no tiene la de ingreso
      cta(96, "5.06.01", "Gasto por diferencial cambiario", "expense", 4),
      cta(10, "1.01.02", "Banco en dólares", "asset_cash", 4, { currency_id: USD }), cta(11, "1.01.03", "Banco en dólares dos", "asset_cash", 4, { currency_id: USD })],
    "account.journal": [{ id: 70, name: "Diferencias de cambio", type: "general", company_id: C(1) }, { id: 71, name: "Diferencias de cambio", type: "general", company_id: C(2) },
      { id: 72, name: "Diferencias de cambio", type: "general", company_id: C(3) }, { id: 73, name: "Diferencias de cambio", type: "general", company_id: C(4), default_account_id: false },
      { id: 80, name: "BAC dólares", type: "bank", company_id: C(4), default_account_id: [10, "1.01.02 Banco en dólares"], currency_id: USD },
      { id: 81, name: "BCR dólares", type: "bank", company_id: C(4), default_account_id: [11, "1.01.03 Banco en dólares dos"], currency_id: USD }],
    "account.move": [], "account.move.line": [
      l(4, 10, "Banco en dólares", "2026-02-10", 480000, 1000),      // $1.000 a 480 → a 500: +20.000 (ganancia)
      l(4, 11, "Banco en dólares dos", "2026-02-11", 1040000, 2000)], // $2.000 a 520 → a 500: −40.000 (pérdida)
    "taerp.fiscal.period": [{ id: 1, company_id: C(4), name: "2026", date_from: "2026-01-01", date_to: "2026-12-31", state: "open" }]
  };
}

test("Error 46: al diferencial sin cuentas se le sugiere la de los demás clientes (número y nombre) y se usa o se crea desde el mismo asiento, sin ir a Odoo", async () => {
  const datos = conDolares(), db = new BaseDeDatos(":memory:");
  const r = await cambiario.ejecutar({ odoo: new OdooSimulado(datos), cfg: { CAMBIARIO_MES: "2026-02", ODOO_SIMULADO: "x" }, log: silencio });
  const a0 = r.asientosSugeridos.find(a => a.companiaId === 4);
  const g = a0.lineas.find(l => l.rol === "contrapartida"), p = a0.lineas.find(l => l.rol === "contrapartida-perdida");
  assert.equal(g.cuentaId, null); assert.equal(p.cuentaId, null);
  assert.deepEqual(g.sugerencia, { codigo: "4.02.01", nombre: "Ingreso por diferencial cambiario", tipoCuenta: "income_other", usadaPor: 2, de: 3, existe: null }, "la que usa la mayoría; la compañía no la tiene");
  assert.deepEqual(p.sugerencia.existe, { id: 96, codigo: "5.06.01", nombre: "Gasto por diferencial cambiario" }, "la de pérdida ya está en su plan: basta un clic");
  assert.match(g.fuente, /Sugerida: crear 4\.02\.01 «Ingreso por diferencial cambiario», como la tienen 2 de 3 clientes/);
  assert.equal(a0.diarioId, 73, "sin diario configurado se propone el suyo que se llama como el de los demás");
  assert.match(a0.aviso, /no tiene diario de diferencias de cambio configurado/);
  // con un solo cliente de referencia no hay «estructura de los demás»
  assert.equal(estandarDiferencial([datos["res.company"][0]], new Map([[90, { codigo: "4.02.01", nombre: "x", tipo: "income_other" }]])).ganancia, null);

  db.sincronizarAsientos(1, r.asientosSugeridos, { origen: "cambiario", reemplazarAnteriores: true });
  const id = db.asientos().find(a => a.compania_id === 4).id, iG = a0.lineas.indexOf(g), iP = a0.lineas.indexOf(p);

  // la de pérdida existe: se pone y listo
  let x = await asientos.usarSugerida({ corridas: armar(datos), db, id, indice: iP, quien: "victor" });
  assert.equal(x.creada, false); assert.equal(x.asiento.lineas[iP].cuentaId, 96);
  // la de ganancia no existe y la Oficina no puede crear cuentas: queda aprobada en «Cambios al plan de cuentas» y la línea sigue por definir
  x = await asientos.usarSugerida({ corridas: armar(datos), db, id, indice: iG, quien: "victor" });
  assert.equal(x.pendiente, true); assert.match(x.mensaje, /PERMITIR_ESCRITURA_CUENTAS/);
  const cambio = db.cambio(x.cambioId);
  assert.deepEqual([cambio.tipo, cambio.estado, cambio.instruccion.codigo, cambio.items.length, cambio.items[0].companiaId], ["crear", "aprobada", "4.02.01", 1, 4], "solo en esa compañía");
  assert.equal(db.asiento(id).lineas[iG].cuentaId, null);
  assert.equal(datos["account.account"].some(c => c.code === "4.02.01" && c.company_ids.includes(4)), false, "sin permiso no se escribió nada en Odoo");
  // con el permiso: se crea en Odoo, se verifica y entra al asiento; no se duplica el cambio
  x = await asientos.usarSugerida({ corridas: armar(datos, { PERMITIR_ESCRITURA_CUENTAS: "si" }), db, id, indice: iG, quien: "victor" });
  assert.equal(x.creada, true, JSON.stringify(x));
  const nueva = datos["account.account"].find(c => c.code === "4.02.01" && c.company_ids.includes(4));
  assert.deepEqual([nueva.name, nueva.account_type], ["Ingreso por diferencial cambiario", "income_other"]);
  assert.equal(x.asiento.lineas[iG].cuentaId, nueva.id); assert.equal(x.asiento.porDefinir, false);
  assert.equal(db.cambios({ estado: "todos" }).length, 1);
  assert.equal(db.cambio(cambio.id).estado, "aplicada");

  // el mes siguiente no vuelve a preguntar: toma la que la persona eligió
  db.decidirAsiento(id, "aprobada", "victor");
  const marzo = { ...a0, clave: "cambiario|4|2026-03", mes: "2026-03", fecha: "2026-03-31", reversa: "2026-04-01" };
  db.sincronizarAsientos(2, [marzo], { origen: "cambiario", reemplazarAnteriores: true });
  const m = db.asientos({ estado: "propuesta" }).find(a => a.mes === "2026-03");
  assert.deepEqual(m.lineas.filter(l => /^contrapartida/.test(l.rol)).map(l => l.cuentaId).sort(), [96, nueva.id].sort());
  assert.match(m.lineas[iG].fuente, /la misma que eligió victor/);
});

test("Error 53 y 54: una transferencia entre dos cuentas propias en dólares lleva US$ y su equivalente en colones al tipo de cambio de Odoo; «registrarlo como se propone» la crea en Odoo", async () => {
  const datos = conDolares(), db = new BaseDeDatos(":memory:");
  datos["res.currency.rate"].push({ id: 2, currency_id: [2, "USD"], company_id: false, name: "2026-03-09", rate: 1 / 512 });
  datos["account.move.line"] = [];
  const ext = (diarioId, diario, cuentaId, movs) => db.registrarExtracto({ companiaId: 4, compania: "Cía 4", diarioId, diario, cuentaId, moneda: "USD", archivo: `${diario}.csv`, formato: "csv",
    desde: "2026-03-01", hasta: "2026-03-31", saldoInicial: null, saldoFinal: null, cuadra: null }, movs, "prueba");
  ext(80, "BAC dólares", 10, [mov("2026-03-10", "TRANSFERENCIA A CUENTA BCR", -1000)]);
  ext(81, "BCR dólares", 11, [mov("2026-03-10", "TRANSFERENCIA RECIBIDA BAC", 1000)]);
  const r = await extractos.ejecutar({ odoo: new OdooSimulado(datos), cfg: {}, log: silencio, db });
  assert.equal(r.asientosSugeridos.length, 1, "antes las cuentas en dólares no proponían nada (o salían con ₡)");
  const t = r.asientosSugeridos[0];
  assert.deepEqual(t.lineas.map(l => [l.cuentaId, l.debito, l.credito, l.monedaId, l.moneda, l.montoMoneda]), [[11, 512000, 0, 2, "USD", 1000], [10, 0, 512000, 2, "USD", -1000]]);
  assert.match(t.motivo, /por US\$1\D000,00, que al tipo de cambio 512,00 \(Odoo, 2026-03-09\) son ₡512\D000,00/);
  assert.match(t.aviso, /Revise el tipo de cambio antes de aprobar/);
  assert.equal(r.bancos.every(b => b.moneda === "USD"), true);
  assert.equal(extractos.signoDe("USD"), "US$"); assert.equal(extractos.signoDe(null), "₡"); assert.equal(extractos.signoDe("EUR"), "€");

  db.sincronizarAsientos(1, r.asientosSugeridos, { origen: "extractos" });
  const a = db.asientos()[0];
  assert.equal(a.tipo, "extractos-transferencia");
  // Error 54: sin permiso de escritura no crea nada y lo dice; con permiso, aprueba y crea en un paso
  let x = await asientos.registrar({ corridas: armar(datos), db, id: a.id, quien: "victor" });
  assert.equal(x.codigo, 403); assert.match(x.error, /PERMITIR_ESCRITURA_ASIENTOS/); assert.equal(db.asiento(a.id).estado, "propuesta");
  x = await asientos.registrar({ corridas: armar(datos, { PERMITIR_ESCRITURA_ASIENTOS: "si" }), db, id: a.id, quien: "victor" });
  assert.equal(x.ok, true, JSON.stringify(x));
  assert.equal(db.asiento(a.id).estado, "aplicada"); assert.equal(db.asiento(a.id).decidio, "victor");
  const creadas = datos["account.move.line"].filter(l => l.move_id[0] === x.moveId);
  assert.deepEqual(creadas.map(l => [l.account_id[0], l.debit, l.credit, l.currency_id, l.amount_currency]), [[11, 512000, 0, 2, 1000], [10, 0, 512000, 2, -1000]], "el asiento va a Odoo con su moneda y su monto en dólares");
  // el registro en un paso es solo para los tipos simples del extracto
  const manual = db.proponerAsiento({ origen: "manual", companiaId: 4, compania: "Cía 4", fecha: "2026-03-10", diarioId: 73, diario: "Diferencias de cambio", referencia: "x",
    lineas: [{ cuentaId: 96, cuenta: "Gasto", debito: 10, credito: 0 }, { cuentaId: 10, cuenta: "Banco", debito: 0, credito: 10 }] }, "victor");
  x = await asientos.registrar({ corridas: armar(datos, { PERMITIR_ESCRITURA_ASIENTOS: "si" }), db, id: manual.id, quien: "victor" });
  assert.equal(x.codigo, 400); assert.match(x.error, /transferencias propias, intereses y cargos/);
});

test("Errores 47, 52, 55 y 56: número de cuenta en cada línea, filtros por tipo, compañía y número, varios a la vez, y los obsoletos explicados y aparte", async () => {
  const datos = instancia(), db = new BaseDeDatos(":memory:"), corridas = armar(datos);
  const sug = (clave, cia, compania, lineas, extra = {}) => ({ clave, origen: "cierre", mes: "2026-02", companiaId: cia, compania, fecha: "2026-02-28", diarioId: cia === 1 ? 10 : 20, diario: "Banco", referencia: `Pago ${clave}`, motivo: "m", lineas, ...extra });
  const par = (cuenta, banco, monto) => [{ cuentaId: cuenta, cuenta: "A pagar", debito: monto, credito: 0, rol: "puente" }, { cuentaId: banco, cuenta: banco ? "Banco" : "(banco por definir)", debito: 0, credito: monto, rol: "contrapartida" }];
  db.sincronizarAsientos(1, [sug("cierre|1|101", 1, "Compañía Uno", par(101, 109, 1000)), sug("cierre|1|102", 1, "Compañía Uno", par(102, null, 500)), sug("cierre|2|102", 2, "Compañía Dos", par(102, 110, 300))]);
  db.sincronizarAsientos(2, [{ ...sug("extracto|cargos|20|2026-02|abc", 2, "Compañía Dos", par(120, 110, 50)), origen: "extractos" }], { origen: "extractos" });

  // Error 47: cada línea trae el número de su cuenta, leído en su compañía
  const lista = await asientos.conCodigos({ corridas, lista: db.asientos({ estado: "abiertos" }) });
  assert.deepEqual(lista.find(a => a.clave === "cierre|1|101").lineas.map(l => l.codigo), ["2.01.026", "1.01.001.002"]);
  assert.equal(lista.find(a => a.clave === "cierre|1|102").lineas[1].codigo, undefined, "la línea por definir no tiene número");

  // Error 52: tipo de asiento, compañía y número
  assert.deepEqual(db.asientos({ estado: "abiertos", tipo: "cierre" }).map(a => a.clave), ["cierre|2|102", "cierre|1|101", "cierre|1|102"]);
  assert.deepEqual(db.asientos({ estado: "abiertos", tipo: "extractos" }).map(a => a.tipo), ["extractos-cargos"]);
  assert.equal(db.asientos({ estado: "abiertos", tipo: "extractos-cargos" }).length, 1);
  assert.equal(db.asientos({ estado: "abiertos", tipo: "extractos-transferencia" }).length, 0);
  assert.equal(db.asientos({ estado: "abiertos", tipo: "cierre", companiaId: 2 }).length, 1);
  const ids = db.asientos({ estado: "abiertos" }).map(a => a.id).sort((a, b) => a - b), [a1, a2, a3, a4] = ids;
  assert.deepEqual(db.asientos({ estado: "todos", numero: `#${a2}` }).map(a => a.id), [a2]);
  db.marcarAsiento(a4, "aplicada", { moveId: 77, moveName: "MISC/2026/0042" });
  assert.deepEqual(db.asientos({ estado: "todos", numero: "0042" }).map(a => a.id), [a4]);

  // Error 55: varios a la vez — fecha, cuenta, aprobar y rechazar; cada uno informa lo suyo
  let x = await asientos.enLote({ corridas, db, ids: [a1, a2, a3], accion: "fecha", fecha: "2026-03-05", quien: "victor" });
  assert.deepEqual([x.bien, x.mal], [3, 0]); assert.equal(db.asiento(a1).fecha, "2026-03-05");
  x = await asientos.enLote({ corridas, db, ids: [a1, a2, a3], accion: "aprobar", quien: "victor" });
  assert.deepEqual([x.bien, x.mal], [1, 2], x.mensaje);
  assert.match(x.resultados.find(r => r.id === a2).error, /falta la cuenta/, "el que tiene el banco por definir no se aprueba");
  assert.match(x.resultados.find(r => r.id === a3).error, /periodo fiscal/, "ni el de la compañía con el periodo cerrado");
  assert.match(x.mensaje, /1 de 3 aprobados\. 2 no:/);
  x = await asientos.enLote({ corridas, db, ids: [a2], accion: "cuenta", codigo: "1.01.001.003", quien: "victor" });
  assert.equal(x.bien, 1); assert.equal(db.asiento(a2).lineas[1].cuentaId, 110); assert.equal(db.asiento(a2).porDefinir, false);
  x = await asientos.enLote({ corridas, db, ids: [a2, a3, 9999], accion: "rechazar", motivo: "pagado por otra cuenta", quien: "victor" });
  assert.deepEqual([x.bien, x.mal], [2, 1]); assert.equal(db.asiento(a3).estado, "rechazada"); assert.equal(db.asiento(a3).nota, "pagado por otra cuenta");
  assert.match((await asientos.enLote({ corridas, db, ids: [], accion: "aprobar", quien: "v" })).error, /No hay asientos seleccionados/);
  assert.match((await asientos.enLote({ corridas, db, ids: [a1], accion: "fecha", fecha: "5/3/2026", quien: "v" })).error, /Fecha inválida/);
  assert.ok(db.auditoria().some(u => u.accion === "lote:aprobar"));

  // Error 56: lo que deja de salir queda obsoleto con su explicación, fuera de «por decidir» y al final de «todos»
  db.sincronizarAsientos(3, [sug("cierre|1|103", 1, "Compañía Uno", par(103, 109, 70))]);
  db.sincronizarAsientos(4, []);
  const obs = db.asientos({ estado: "obsoleta" });
  assert.equal(obs.length, 1);
  assert.match(obs[0].nota, /^Obsoleto desde el \d{4}-\d{2}-\d{2}: en esa corrida la cuenta ya no arrastraba saldo/);
  assert.equal(db.asientos({ estado: "propuesta" }).some(a => a.estado === "obsoleta"), false);
  assert.equal(db.asientos({ estado: "abiertos" }).some(a => a.estado === "obsoleta"), false);
  assert.equal(db.asientos({ estado: "todos" }).at(-1).estado, "obsoleta", "en «todos» van al final, no mezclados");
});
