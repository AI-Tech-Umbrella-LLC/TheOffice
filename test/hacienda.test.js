// Declaraciones de Hacienda (TRIBU-CR): paquete del IVA (150) por tarifa, 270 e informativo de renta,
// juez de reglas y de IA, ciclo preparada → cargada → aprobada → presentada, notificación.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { OdooSimulado } from "../src/odoo-simulado.js";
import { BaseDeDatos } from "../src/servicio/db.js";
import { Corridas } from "../src/servicio/corridas.js";
import { crearApi } from "../src/servicio/api.js";
import * as agente from "../src/agents/hacienda.js";
import * as hacienda from "../src/servicio/hacienda.js";
import * as cierreMes from "../src/servicio/cierreMes.js";
import { clasificarImpuesto, paquete150, juezDeReglas, comparar } from "../src/lib/hacienda.js";
import { DirectorCore } from "../src/director.js";

const idDeMov = l => (Array.isArray(l.move_id) ? l.move_id[0] : l.move_id);
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
const C1 = [1, "Ceiba"];
const T13V = [1, "IVA 13% ventas"], T13C = [2, "IVA 13% compras"], TEX = [3, "IVA con tarifa 10 - Exento"], TNA = [4, "IVA 13% no acreditable"], TRARO = [5, "Impuesto raro"];
function instancia() {
  let id = 0;
  const mv = (tipo, fecha, extra = {}) => ({ id: ++id, company_id: C1, move_type: tipo, state: "posted", date: fecha, invoice_date: fecha, partner_id: [10, "Proveedor Uno"], e_key: "5" + String(id).padStart(49, "0"), amount_untaxed: 0, reversed_entry_id: false, ...extra });
  const ln = (move, tax_ids, balance, extra = {}) => ({ id: 100 + id++, company_id: C1, move_id: [move.id, `M${move.id}`], move_type: move.move_type, date: move.date, parent_state: move.state, tax_ids, balance, tax_line_id: false, account_id: [700, "4-01 Ventas"], ...extra });
  const tl = (move, tax, balance) => ({ id: 100 + id++, company_id: C1, move_id: [move.id, `M${move.id}`], move_type: move.move_type, date: move.date, parent_state: move.state, tax_ids: [], balance, tax_line_id: tax, account_id: [210, "2-01 IVA por pagar"] });
  const v1 = mv("out_invoice", "2026-02-05"), v2 = mv("out_invoice", "2026-02-10"), nc = mv("out_refund", "2026-02-20", { reversed_entry_id: [v1.id, "x"] }), c1 = mv("in_invoice", "2026-02-12"), c2 = mv("in_invoice", "2026-02-15"), c3 = mv("in_invoice", "2026-02-18", { e_key: false, amount_untaxed: 50000 });
  const vEne = mv("out_invoice", "2026-01-10");
  const borr = mv("in_invoice", "2026-02-25", { state: "draft" });
  return {
    "res.company": [{ id: 1, name: "Ceiba", vat: "3101000001" }],
    "account.tax": [{ id: 1, name: "IVA 13% ventas", amount: 13, amount_type: "percent", type_tax_use: "sale", company_id: C1 }, { id: 2, name: "IVA 13% compras", amount: 13, amount_type: "percent", type_tax_use: "purchase", company_id: C1 },
      { id: 3, name: "IVA con tarifa 10 - Exento", amount: 0, amount_type: "percent", type_tax_use: "sale", company_id: C1 }, { id: 4, name: "IVA 13% no acreditable", amount: 13, amount_type: "percent", type_tax_use: "purchase", company_id: C1 },
      { id: 5, name: "Impuesto raro", amount: 7, amount_type: "percent", type_tax_use: "sale", company_id: C1 }],
    "account.account": [{ id: 700, name: "Ventas", account_type: "income" }, { id: 600, name: "Gastos generales", account_type: "expense" }, { id: 601, name: "Multas no deducibles", account_type: "expense" }, { id: 210, name: "IVA por pagar", account_type: "liability_current" }],
    "account.move": [v1, v2, nc, c1, c2, c3, vEne, borr],
    "account.move.line": [
      ln(v1, [1], -1000000), tl(v1, T13V, -130000),                 // venta 13%
      ln(v2, [3], -200000),                                           // venta exenta
      ln(nc, [1], 100000), tl(nc, T13V, 13000),                       // nota de crédito: resta
      ln(c1, [2], 400000, { account_id: [600, "Gastos"] }), tl(c1, T13C, 52000),   // compra 13%
      ln(c2, [4], 100000, { account_id: [600, "Gastos"] }), tl(c2, TNA, 13000),    // no acreditable
      ln(c3, [2], 50000, { account_id: [600, "Gastos"] }), tl(c3, T13C, 6500),      // sin clave (Error 30): no entra al 150, va al 270
      ln(vEne, [1], -100000), tl(vEne, T13V, -13000),                 // enero (mes anterior)
      { id: 900, company_id: C1, move_id: [c1.id, "x"], move_type: "in_invoice", date: "2026-02-12", parent_state: "posted", tax_ids: [], balance: 30000, tax_line_id: false, account_id: [601, "Multas no deducibles"] }
    ],
    "res.partner": [{ id: 10, name: "Proveedor Uno", vat: "3102000002" }]
  };
}

test("Tarifas: por el código del nombre o por el porcentaje; el no acreditable se marca", () => {
  assert.equal(clasificarImpuesto({ name: "IVA con tarifa 08 - 13%", amount: 13, type_tax_use: "sale" }).tarifa, "13");
  assert.deepEqual([clasificarImpuesto({ name: "IVA 4%", amount: 4 }).tarifa, clasificarImpuesto({ name: "IVA con tarifa 11", amount: 0 }).derecho, clasificarImpuesto({ name: "Exento", amount: 0 }).tarifa], ["4", false, "ex"]);
  assert.equal(clasificarImpuesto({ name: "IVA 13% no acreditable", amount: 13, type_tax_use: "purchase" }).noAcreditable, true);
  assert.equal(clasificarImpuesto({ name: "Impuesto raro", amount: 7 }), null);
  // la localización de TecnoDEM: el código de tarifa manda sobre el nombre y el porcentaje
  assert.equal(clasificarImpuesto({ name: "8% Compras", amount: 8, type_tax_use: "purchase", tax_rate_code: "07", code: "01" }).tarifa, "t8");
  assert.equal(clasificarImpuesto({ name: "13%", amount: 13, tax_rate_code: "00", code: "01" }).tarifa, "13", "sin código de tarifa, por el porcentaje");
  assert.equal(clasificarImpuesto({ name: "IVA 0 % (codigo 11) Compras", amount: 0, type_tax_use: "purchase" }).derecho, false);
  assert.deepEqual(clasificarImpuesto({ name: "Selectivo de Consumo", amount: 10, code: "02" }), { excluido: "selectivo de consumo" });
  assert.equal(clasificarImpuesto({ name: "Exento", amount: 0, tax_rate_code: "01", code: "01" }).exentoComo01, true);
  assert.equal(clasificarImpuesto({ name: "08-IVA Régimen de Bienes Usados (Factor) 13,0%", amount: 13, tax_rate_code: "08", code: "08", type_tax_use: "purchase" }).especial, "bienes usados");
});

test("Paquete 150: ventas y compras por tarifa, notas que restan, proporción, saldo anterior y determinación", () => {
  const p = paquete150({ compania: "Ceiba", companiaId: 1, periodo: "2026-02", agregados: [
    { impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 900000, impuesto: 117000, documentos: 2 },
    { impuestoId: 3, nombre: "exento", tarifa: "ex", tasa: 0, derecho: false, uso: "sale", base: 100000, impuesto: 0, documentos: 1 },
    { impuestoId: 2, nombre: "13% c", tarifa: "13", tasa: 13, derecho: true, uso: "purchase", base: 400000, impuesto: 52000, documentos: 1 },
    { impuestoId: 4, nombre: "13% na", tarifa: "13", tasa: 13, derecho: true, noAcreditable: true, uso: "purchase", base: 100000, impuesto: 13000, documentos: 1 }
  ], extra: { saldoAFavorAnterior: 2000 } });
  const c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.v13, 900000); assert.equal(c.vex, 100000); assert.equal(c.vtot, 1000000); assert.equal(c.dtot, 117000);
  assert.equal(c.s13, 52000, "el no acreditable no entra al crédito"); assert.equal(c.sna, 13000);
  assert.equal(c.prop, 90, "10% de ventas sin derecho → proporción 90%");
  assert.equal(c.cf, 46800); assert.equal(c.saf, 2000); assert.equal(c.pagar, 68200); assert.equal(c.favor, 0);
  const j = juezDeReglas(p);
  assert.equal(j.semaforo, "amarillo", "la proporción calculada y no confirmada pide revisión");
  assert.ok(j.observaciones.some(o => o.regla === "prorrata"));
  const p2 = paquete150({ compania: "Ceiba", companiaId: 1, periodo: "2026-02", agregados: p.fuentes || [], extra: { proporcion: 100 } });
  assert.equal(juezDeReglas(p2).semaforo, "verde");
  assert.deepEqual(comparar(p, { v13: 900000, dtot: 117001, pagar: 70000 }).map(d => d.casilla), ["pagar"], "1 colón de diferencia se tolera; 1 800 no");
});

test("El agente arma las tres declaraciones desde Odoo y el juez marca lo que hay que mirar", async () => {
  const odoo = new OdooSimulado(instancia());
  const r = await agente.ejecutar({ odoo, cfg: { HACIENDA_MES: "2026-02" }, log: () => {} });
  assert.equal(odoo.escrituras, 0);
  const p150 = r.paquetes.find(p => p.impuesto === "150"), p270 = r.paquetes.find(p => p.impuesto === "270"), p102 = r.paquetes.find(p => p.impuesto === "102");
  const c = Object.fromEntries(p150.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.v13, 900000, "1 000 000 menos la nota de 100 000"); assert.equal(c.d13, 117000); assert.equal(c.vex, 200000);
  assert.equal(c.c13, 500000, "la compra sin comprobante electrónico (50 000) no entra"); assert.equal(c.s13, 52000); assert.equal(c.sna, 13000);
  assert.deepEqual({ ...p150.extra.comprasSinComprobante, ejemplos: undefined }, { documentos: 1, base: 50000, impuesto: 6500, ejemplos: undefined }, "Error 30: se aparta y se cuenta");
  assert.ok(p150.juez.observaciones.some(o => o.regla === "sin-comprobante" && /50.000 de base/.test(o.texto) && /270/.test(o.texto)));
  assert.equal(p150.extra.borradores, 1);
  assert.deepEqual(p150.extra.anterior, { debito: 13000, credito: 0 });
  assert.equal(p150.juez.semaforo, "amarillo");
  assert.ok(p150.juez.observaciones.some(o => o.regla === "borradores"));
  assert.ok(p150.juez.observaciones.some(o => o.regla === "variacion"), "117 000 contra 13 000 es más de 50 %");
  assert.equal(p270.totales.total, 50000); assert.equal(p270.filas[0].cedula, "3102000002");
  const c102 = Object.fromEntries(p102.casillas.map(x => [x.id, x.monto]));
  assert.equal(c102.ing, 1200000, "acumulado del año: incluye enero"); assert.equal(c102.nd, 30000, "la cuenta «no deducible» se separa"); assert.equal(c102.gas, 550000, "la compra sin comprobante sí es gasto en renta");
  assert.equal(p102.porValidar, true);
  assert.equal(r.totales.declaraciones150, 1);
});

test("Errores 27 y 28: las ventas del mes en un asiento resumen entran al 150 con la tarifa deducida; sin tarifa deducible, rojo; con facturas además, se avisa", async () => {
  const datos = instancia();
  const C2 = [2, "Compañía B"], C3 = [3, "Compañía C"];
  datos["res.company"].push({ id: 2, name: "Compañía B", vat: "3101000003" }, { id: 3, name: "Compañía C", vat: "3101000004" });
  datos["account.account"].push({ id: 800, name: "Caja", account_type: "asset_cash" }, { id: 211, name: "IVA acreditable", account_type: "asset_current" }, { id: 602, name: "IVA no acreditable (gasto)", account_type: "expense" });
  const asiento = (cia, move, nombre, id, account_id, balance) => ({ id, company_id: cia, move_id: [move, nombre], move_type: "entry", date: "2026-02-28", parent_state: "posted", tax_ids: [], balance, tax_line_id: false, account_id });
  const mv = (cia, id, name) => ({ id, company_id: cia, move_type: "entry", state: "posted", date: "2026-02-28", partner_id: false, e_key: false, amount_untaxed: 0, reversed_entry_id: false, name });
  // B: ventas del mes en un asiento resumen al 13 % (104 000 / 800 000) + un ajuste de IVA no acreditable
  datos["account.move"].push(mv(C2, 50, "Registro de ingresos por ventas de febrero"), mv(C2, 51, "Ajuste de IVA no acreditable"));
  datos["account.move.line"].push(asiento(C2, 50, "Registro de ingresos por ventas de febrero", 950, [700, "Ventas"], -800000), asiento(C2, 50, "Registro de ingresos por ventas de febrero", 951, [210, "IVA por pagar"], -104000), asiento(C2, 50, "Registro de ingresos por ventas de febrero", 952, [800, "Caja"], 904000),
    asiento(C2, 51, "Ajuste de IVA no acreditable", 953, [211, "IVA acreditable"], -5000), asiento(C2, 51, "Ajuste de IVA no acreditable", 954, [602, "IVA no acreditable (gasto)"], 5000));
  // C: ingresos en asiento con un IVA que no calza con ninguna tarifa (10 %)
  datos["account.move"].push(mv(C3, 60, "Ventas de febrero"));
  datos["account.move.line"].push(asiento(C3, 60, "Ventas de febrero", 960, [700, "Ventas"], -500000), asiento(C3, 60, "Ventas de febrero", 961, [210, "IVA por pagar"], -50000), asiento(C3, 60, "Ventas de febrero", 962, [800, "Caja"], 550000));
  // Ceiba (con facturas) tiene además un asiento con ingresos: no entra, se avisa
  datos["account.move"].push(mv(C1, 70, "Reclasificación de ingresos"));
  datos["account.move.line"].push(asiento(C1, 70, "Reclasificación de ingresos", 970, [700, "Ventas"], -30000), asiento(C1, 70, "Reclasificación de ingresos", 971, [800, "Caja"], 30000));
  const r = await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {} });
  const pB = r.paquetes.find(p => p.impuesto === "150" && p.companiaId === 2);
  assert.ok(pB, "la compañía B tiene declaración 150 aunque no tenga facturas");
  const cB = Object.fromEntries(pB.casillas.map(x => [x.id, x.monto]));
  assert.equal(cB.v13, 800000, "Error 27: las ventas del asiento resumen entran al 13 %"); assert.equal(cB.d13, 104000);
  assert.equal(pB.extra.ingresosFueraDeFacturas, 0, "ya reconocidas: no cuentan como ingresos fuera de facturas");
  assert.deepEqual(pB.extra.ventasPorAsiento.map(v => [v.asiento, v.base, v.tarifa]), [["Registro de ingresos por ventas de febrero", 800000, "13"]]);
  assert.equal(pB.juez.semaforo, "amarillo", "reconocidas con observación, no en rojo");
  assert.ok(pB.juez.observaciones.some(o => o.regla === "ventas-por-asiento"));
  assert.ok(!pB.juez.observaciones.some(o => o.regla === "ventas-fuera-de-facturas"));
  assert.deepEqual(pB.extra.ajustesIva.map(a => [a.asiento, a.ivaCredito]), [["Ajuste de IVA no acreditable", -5000]]);
  assert.ok(pB.juez.observaciones.some(o => o.regla === "ajustes-iva" && /no acreditable/.test(o.texto)));
  const pC = r.paquetes.find(p => p.impuesto === "150" && p.companiaId === 3);
  // Error 83 (log del 30-dic): C tiene ventas (por asiento) y no se les deduce la tarifa: el factor queda pendiente, no en 100 %
  const propC = pC.casillas.find(x => x.id === "prop");
  assert.deepEqual([propC.pendiente, propC.monto], [true, 0]); assert.match(propC.fuente, /pendiente de definir/);
  assert.ok(pC.juez.observaciones.some(o => o.regla === "factor" && o.nivel === "critico" && /no supone 100 %/.test(o.texto)));
  // y B, sin facturas el año anterior pero con sus ventas de ese año por asiento al 13 %, toma el factor de ahí
  const d83 = JSON.parse(JSON.stringify(datos));
  const en2025 = x => ({ ...x, date: "2025-06-30" });
  d83["account.move"].push(en2025(mv(C2, 55, "Registro de ingresos por ventas de 2025")));
  d83["account.move.line"].push(en2025(asiento(C2, 55, "Registro de ingresos por ventas de 2025", 955, [700, "Ventas"], -1000000)), en2025(asiento(C2, 55, "Registro de ingresos por ventas de 2025", 956, [210, "IVA por pagar"], -130000)),
    en2025(asiento(C2, 55, "Registro de ingresos por ventas de 2025", 957, [800, "Caja"], 1130000)));
  const r83 = await agente.ejecutar({ odoo: new OdooSimulado(d83), cfg: { HACIENDA_MES: "2026-02" }, log: () => {} });
  const propB = r83.paquetes.find(p => p.impuesto === "150" && p.companiaId === 2).casillas.find(x => x.id === "prop");
  assert.match(propB.fuente, /ventas de 2025 \(registradas por asiento\)/); assert.equal(propB.pendiente, undefined);
  const cC = Object.fromEntries(pC.casillas.map(x => [x.id, x.monto]));
  assert.ok(!cC.v13, "sin tarifa deducible, no se inventa una casilla");
  assert.equal(pC.extra.ingresosFueraDeFacturas, 500000); assert.equal(pC.extra.ventasPorAsientoSinTarifa.length, 1);
  assert.equal(pC.juez.semaforo, "rojo");
  assert.ok(pC.juez.observaciones.some(o => o.regla === "ventas-asiento-sin-tarifa") && pC.juez.observaciones.some(o => o.regla === "ventas-fuera-de-facturas"), "Error 28 sigue frenando");
  assert.deepEqual(pC.extra.ventasPorAsientoSinTarifa[0].siTodoAl13, { gravadas: 384615.38, sinIva: 115384.62 }, "propone el reparto si todo el IVA fuera al 13 %");
  assert.ok(!r.sinDeclaracion.some(x => x.companiaId === 2 || x.companiaId === 3));
  const pA = r.paquetes.find(p => p.impuesto === "150" && p.companiaId === 1);
  const cA = Object.fromEntries(pA.casillas.map(x => [x.id, x.monto]));
  assert.equal(cA.v13, 900000, "con facturas, el asiento no entra: no se duplica");
  assert.ok(pA.juez.observaciones.some(o => o.regla === "ventas-asiento-y-facturas" && /30.000/.test(o.texto)));
  assert.ok(!pA.juez.observaciones.some(o => o.regla === "ventas-fuera-de-facturas"), "la compañía con facturas de venta no cambia");
});

test("Error 31: las relacionadas salen de la ficha; rojo si la compra es inusualmente grande o cambia el resultado, amarillo si es de una relacionada y no lo cambia; lo que el cliente decide no declarar sale del 150 y no vuelve a frenar", async () => {
  const datos = instancia();
  const C2 = [2, "Compañía B"];
  const companias = [{ id: 1, name: "Ceiba" }, { id: 2, name: "Compañía B" }];
  datos["res.company"].push({ id: 2, name: "Compañía B", vat: "3101000003", partner_id: [20, "Compañía B"] });
  datos["res.company"][0].partner_id = [21, "Ceiba"];
  datos["res.partner"].push({ id: 20, name: "Compañía B", vat: "3101000003" }, { id: 21, name: "Ceiba", vat: "3101000001" }, { id: 30, name: "Proveedor Grande", vat: "3102000009" }, { id: 31, name: "Relacionada Dos", vat: "3101000005" });
  // Ceiba compra ₡150 000 a la Compañía B y ₡5 000 000 a un proveedor que es el 88 % del mes
  const mvP = (id, partner, extra = {}) => ({ id, company_id: C1, move_type: "in_invoice", state: "posted", date: "2026-02-20", invoice_date: "2026-02-20", partner_id: partner, e_key: "5" + String(id).padStart(49, "0"), amount_untaxed: 0, reversed_entry_id: false, name: `F-${id}`, ...extra });
  const ln = (move, base, iva) => [
    { id: 1000 + move.id, company_id: C1, move_id: [move.id, move.name], move_type: "in_invoice", date: move.date, parent_state: "posted", tax_ids: [2], balance: base, tax_line_id: false, account_id: [600, "Gastos"] },
    { id: 2000 + move.id, company_id: C1, move_id: [move.id, move.name], move_type: "in_invoice", date: move.date, parent_state: "posted", tax_ids: [], balance: iva, tax_line_id: [2, "IVA 13% compras"], account_id: [210, "IVA"] }];
  const rel = mvP(60, [20, "Compañía B"]), grande = mvP(61, [30, "Proveedor Grande"]);
  datos["account.move"].push(rel, grande);
  datos["account.move.line"].push(...ln(rel, 150000, 19500), ...ln(grande, 5000000, 650000));
  const correr = async (db, cfg = {}) => (await agente.ejecutar({ odoo: new OdooSimulado(structuredClone(datos)), cfg: { HACIENDA_MES: "2026-02", ...cfg }, log: () => {}, db })).paquetes.find(p => p.impuesto === "150" && p.companiaId === 1);
  // sin ficha: ser otra compañía de la misma instancia ya no la hace relacionada; la grande sí se frena
  let p = await correr(null);
  assert.deepEqual(p.extra.comprasInusuales.map(c => [c.documento, c.motivo]), [["F-61", "88 % de las compras del mes"]]);
  assert.equal(p.juez.semaforo, "rojo");
  // con la Compañía B como relacionada en la ficha: la grande en rojo, la relacionada (no cambia el resultado) en amarillo
  const db = new BaseDeDatos(":memory:");
  assert.match(hacienda.guardarFicha({ db, companiaId: 1, datos: { excluidas_por_cliente: [{ documento: "F-61", nota: "sin autorización" }] }, quien: "victor", companias }).error, /autorizo/);
  hacienda.guardarFicha({ db, companiaId: 1, datos: { relacionadas: "3-101-000003, 3-101-000005" }, quien: "victor", companias });
  p = await correr(db);
  assert.deepEqual(p.extra.comprasInusuales.map(c => [c.documento, c.motivo]), [["F-61", "88 % de las compras del mes"], ["F-60", "parte relacionada (ficha del cliente)"]]);
  assert.equal(p.juez.semaforo, "rojo");
  assert.ok(p.juez.observaciones.some(o => o.regla === "compra-inusual" && /Proveedor Grande/.test(o.texto) && !/Compañía B/.test(o.texto)));
  assert.ok(p.juez.observaciones.some(o => o.regla === "compra-relacionada" && o.nivel === "alto" && /Compañía B/.test(o.texto)));
  // con el umbral más alto la grande deja de marcarse; la relacionada que no cambia el resultado queda en amarillo
  p = await correr(db, { HACIENDA_COMPRA_INUSUAL_PCT: "95" });
  assert.ok(!p.juez.observaciones.some(o => o.regla === "compra-inusual"));
  assert.ok(p.juez.observaciones.some(o => o.regla === "compra-relacionada"));
  // una relacionada que voltea el resultado (de impuesto a pagar a saldo a favor) va en rojo
  const datos2 = structuredClone(datos);
  datos2["account.move"] = datos2["account.move"].filter(m => m.id !== 61);
  datos2["account.move.line"] = datos2["account.move.line"].filter(l => idDeMov(l) !== 61);
  const volteo = mvP(62, [31, "Relacionada Dos"]);
  datos2["account.move"].push(volteo); datos2["account.move.line"].push(...ln(volteo, 1000000, 130000));
  const p2 = (await agente.ejecutar({ odoo: new OdooSimulado(datos2), cfg: { HACIENDA_MES: "2026-02", HACIENDA_COMPRA_INUSUAL_PCT: "95" }, log: () => {}, db })).paquetes.find(x => x.impuesto === "150" && x.companiaId === 1);
  assert.ok(p2.juez.observaciones.some(o => o.regla === "compra-inusual" && /Relacionada Dos/.test(o.texto) && /cambia el resultado/.test(o.texto)));
  assert.ok(p2.juez.observaciones.some(o => o.regla === "compra-relacionada" && /Compañía B/.test(o.texto)), "la de ₡19 500 sola no cambia el resultado");
  // el contador marca la grande como «no se declara por decisión del cliente»: sale del 150 y no vuelve a frenar
  const f = hacienda.guardarFicha({ db, companiaId: 1, datos: { excluidas_por_cliente: [{ documento: "F-61", nota: "El cliente asume el riesgo", autorizo: "gerente del cliente" }] }, quien: "victor", companias });
  assert.equal(f.ficha.particularidades.excluidasPorCliente[0].registro, "victor");
  assert.deepEqual(f.ficha.particularidades.relacionadas, ["3101000003", "3101000005"], "las relacionadas se conservan");
  p = await correr(db);
  const c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.c13, 500000 + 150000, "la compra excluida no entra a las casillas");
  assert.deepEqual(p.extra.comprasInusuales.map(x => x.documento), ["F-60"]);
  assert.deepEqual(p.extra.excluidasPorCliente.map(e => [e.documento, e.impuesto, e.autorizo]), [["F-61", 650000, "gerente del cliente"]]);
  assert.ok(p.juez.observaciones.some(o => o.regla === "excluida-por-cliente" && o.nivel === "info" && /asume el riesgo/.test(o.texto)));
  assert.ok(!p.juez.observaciones.some(o => o.regla === "compra-inusual"));
});

test("Exoneraciones (TecnoDEM): la venta a zona franca sale de la tarifa y va a «autorizadas sin impuesto»; el débito cuadra; la exoneración vencida frena", async () => {
  const datos = instancia();
  const C2 = [2, "Lirio"];
  datos["res.company"].push({ id: 2, name: "Lirio", vat: "3101000002" });
  datos["account.tax"].push({ id: 6, name: "Ventas gravadas LE", amount: 13, amount_type: "percent", type_tax_use: "sale", company_id: C2, tax_rate_code: "08", code: "01" },
    { id: 7, name: "13% Compras", amount: 13, amount_type: "percent", type_tax_use: "purchase", company_id: C2, tax_rate_code: "08", code: "01" });
  datos["bdt.account.exoneration"] = [{ id: 1, name: "Zona Franca 4.4", document_number: "9635", date_expirate: false, average: 13 }, { id: 2, name: "Exoneración vencida", document_number: "AL-1", date_expirate: "2026-01-31 00:00:00", average: 13 },
    { id: 3, name: "Exo parcial 9 de 13", document_number: "9518", date_expirate: false, average: 9 }];
  const mv = (id, tipo, fecha) => ({ id, company_id: C2, move_type: tipo, state: "posted", date: fecha, invoice_date: fecha, partner_id: [11, "Cliente ZF"], e_key: "5" + String(id).padStart(49, "0"), amount_untaxed: 0, reversed_entry_id: false });
  const base = (id, m, tax, balance, extra = {}) => ({ id, company_id: C2, move_id: [m.id, `M${m.id}`], move_type: m.move_type, date: m.date, parent_state: "posted", tax_ids: [tax], balance, tax_line_id: false, account_id: [700, "Ventas"], total_exonerate_cc: 0, exoneration_id: false, ...extra });
  const imp = (id, m, tax, balance, display_type = "tax") => ({ id, company_id: C2, move_id: [m.id, `M${m.id}`], move_type: m.move_type, date: m.date, parent_state: "posted", tax_ids: [], balance, tax_line_id: [tax, "t"], account_id: [210, "IVA"], display_type });
  const vZF = mv(50, "out_invoice", "2026-02-03"), vNormal = mv(51, "out_invoice", "2026-02-04"), vVencida = mv(52, "out_invoice", "2026-02-20"), cParcial = mv(53, "in_invoice", "2026-02-10");
  datos["account.move"].push(vZF, vNormal, vVencida, cParcial);
  datos["account.move.line"].push(
    base(500, vZF, 6, -2000000, { total_exonerate_cc: 260000, exoneration_id: [1, "Zona Franca 4.4"] }), imp(501, vZF, 6, -260000), imp(502, vZF, 6, 260000, "exo"),   // exonerada al 100 %
    base(503, vNormal, 6, -1000000), imp(504, vNormal, 6, -130000),                                                                                             // gravada normal
    base(505, vVencida, 6, -100000, { total_exonerate_cc: 13000, exoneration_id: [2, "Exoneración vencida"] }), imp(506, vVencida, 6, -13000), imp(507, vVencida, 6, 13000, "exo"),
    base(508, cParcial, 7, 400000, { account_id: [600, "Gastos"], total_exonerate_cc: 36000, exoneration_id: [3, "Exo parcial"] }), imp(509, cParcial, 7, 52000), imp(510, cParcial, 7, -36000, "exo")   // paga 4 de 13 puntos
  );
  const r = await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {} });
  const p = r.paquetes.find(x => x.impuesto === "150" && x.companiaId === 2);
  const c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.v13, 1000000, "la base exonerada (2 000 000 + 100 000) sale de la tarifa 13 %");
  assert.equal(c.vexo, 2100000); assert.equal(c.dexo, 273000);
  assert.equal(c.d13, 130000, "el débito es el neto de las líneas: solo la venta normal");
  assert.equal(c.vtot, 3100000);
  assert.equal(c.c13, Math.round(400000 - 36000 / 0.13), "la compra con exoneración parcial: la parte exonerada (9 de 13 puntos) sale de la base gravada");
  assert.equal(c.s13, 16000); assert.equal(c.cexo, Math.round(36000 / 0.13));
  assert.ok(!p.juez.observaciones.some(o => o.regla === "cuadre"), "base × 13 % cuadra con el débito una vez separado lo exonerado");
  assert.ok(p.juez.observaciones.some(o => o.regla === "exoneracion" && /Zona Franca 4\.4 \(9635\)/.test(o.texto)));
  const vencida = p.juez.observaciones.find(o => o.regla === "exoneracion-vencida");
  assert.ok(vencida && /venció el 2026-01-31/.test(vencida.texto)); assert.equal(p.juez.semaforo, "rojo");
  assert.equal(p.totales.ventasExoneradas, 2100000);
  // la compañía sin exoneraciones no se entera
  const p1 = r.paquetes.find(x => x.impuesto === "150" && x.companiaId === 1);
  assert.ok(!p1.casillas.some(x => x.id === "vexo"));
  assert.ok(!p1.juez.observaciones.some(o => /exoneracion/.test(o.regla)));
});

function servicio(extraCfg = {}) {
  const raiz = mkdtempSync(join(tmpdir(), "hacienda-"));
  const inst = instancia();
  writeFileSync(join(raiz, "sim.json"), JSON.stringify(inst));
  mkdirSync(join(raiz, "data"), { recursive: true });
  writeFileSync(join(raiz, "data", "companias.json"), JSON.stringify((inst["res.company"] || []).map(c => ({ id: c.id, name: c.name }))));
  const db = new BaseDeDatos(":memory:");
  const cfg = { ODOO_SIMULADO: "sim.json", HACIENDA_MES: "2026-02", ...extraCfg };
  return { raiz, db, cfg, corridas: new Corridas({ db, cfg, raiz, raizProyecto: RAIZ }) };
}

test("Ciclo: corrida → ajuste de proporción → carga del plugin con diferencias → aprobar → presentar; la corrida siguiente respeta lo decidido", async () => {
  const { db, corridas, cfg } = servicio();
  const { resumen, resultado } = await corridas.correr("hacienda");
  assert.deepEqual(resumen.declaraciones, { nuevas: 3, actualizadas: 0, desactualizadas: 0 });
  assert.equal(resultado.paquetes, undefined, "los paquetes viven en la tabla, no en la corrida");
  const d = db.declaraciones({ impuesto: "150" })[0];
  assert.equal(d.estado, "preparada");
  // la persona confirma la prorrata: 100 %
  const aj = hacienda.ajustar({ db, id: d.id, ajustes: { proporcion: "100" }, quien: "victor" });
  assert.equal(aj.paquete.totales.credito, 52000);
  assert.ok(!aj.juez.observaciones.some(o => o.regla === "prorrata"));
  // la corrida siguiente vuelve a armar con el ajuste guardado
  await corridas.correr("hacienda");
  const d2 = db.declaracion(d.id);
  assert.equal(d2.paquete.totales.proporcion, 100);
  assert.equal(d2.estado, "preparada");
  // el plugin carga: una casilla quedó distinta
  const carga = hacienda.registrarCarga({ db, id: d.id, cuerpo: { campos: { v13: 900000, dtot: 117000, pagar: 60000 }, prellenado: { v13: 950000 }, capturas: ["150-ceiba-2026-02.png"], borradorGuardado: true }, quien: "plugin" });
  assert.equal(carga.diferencias.length, 1);
  assert.equal(carga.difPrellenado.length, 1);
  assert.equal(carga.semaforo, "rojo", "una casilla distinta en el portal frena");
  assert.equal(db.declaracion(d.id).estado, "cargada");
  // corregida: segunda carga limpia
  const carga2 = hacienda.registrarCarga({ db, id: d.id, cuerpo: { campos: { v13: 900000, dtot: 117000, pagar: 65000 }, borradorGuardado: true }, quien: "plugin" });
  assert.equal(carga2.diferencias.length, 0);
  assert.notEqual(db.declaracion(d.id).juez.semaforo, "rojo");
  assert.ok(db.decidirDeclaracion(d.id, "aprobada", "victor", null));
  assert.ok(!db.presentarDeclaracion(999, { numero: "x" }, "victor"));
  assert.ok(db.presentarDeclaracion(d.id, { numero: "1502026000123" }, "victor"));
  assert.equal(db.declaracion(d.id).estado, "presentada");
  // la corrida siguiente no toca lo presentado, pero si las cifras cambian lo marca
  await corridas.correr("hacienda");
  assert.equal(db.declaracion(d.id).estado, "presentada");
  assert.equal(db.declaracion(d.id).desactualizada, 0);
  // cierre de mes
  const item = cierreMes.lista(db, { mes: "2026-02", companias: [{ id: 1, name: "Ceiba" }] }).companias[0].items.find(i => i.id === "hacienda");
  assert.equal(item.estado, "ok");
  // el mes siguiente arrastra el saldo a favor de una declaración aprobada
  db.correr("UPDATE declaraciones SET paquete=json_set(paquete,'$.totales.favor',5000) WHERE id=?", d.id);
  assert.deepEqual(db.declaracionAnterior(1, "150", "2026-03"), { periodo: "2026-02", favor: 5000 });
  // notificación: queda como borrador en Correos
  const n = hacienda.notificar({ db, periodo: "2026-02", para: "victor@contadores.example", quien: "memo" });
  assert.equal(n.declaraciones, 1);
  const [correo] = db.correos({ estado: "borrador" });
  assert.equal(correo.frente, "hacienda:2026-02");
  assert.match(db.correo(correo.id).html, /Ceiba/);
  assert.ok(db.declaracion(d.id).notificada_en);
});

test("El flujo del periodo dice qué hace el agente, qué el juez, qué el plugin y qué una persona, y en qué va cada paso", async () => {
  const { db, corridas } = servicio();
  await corridas.correr("hacienda");
  const lista = db.declaraciones({ periodo: "2026-02" });
  let f = hacienda.flujo(lista, { juezIA: false, plugin: null });
  const de = id => f.find(p => p.id === id);
  assert.equal(de("preparar").estado, "hecho"); assert.match(de("preparar").detalle, /1 declaraciones de IVA/);
  assert.equal(de("juez").estado, "hecho"); assert.match(de("juez").detalle, /1 en amarillo/);
  assert.equal(de("ia").estado, "no-disponible"); assert.equal(de("cargar").estado, "pendiente"); assert.match(de("cargar").detalle, /plugin nunca conectado/);
  assert.equal(de("presentar").quien.includes("siempre una persona"), true);
  const d = lista.find(x => x.impuesto === "150");
  hacienda.registrarCarga({ db, id: d.id, cuerpo: { campos: { pagar: 0 }, borradorGuardado: true }, quien: "plugin" });
  db.decidirDeclaracion(d.id, "aprobada", "victor", null); db.presentarDeclaracion(d.id, { numero: "1" }, "victor");
  f = hacienda.flujo(db.declaraciones({ periodo: "2026-02" }), { juezIA: true, plugin: { cuando: new Date().toISOString(), quien: "plugin (Victor)" } });
  assert.equal(de("cargar").estado, "hecho"); assert.match(de("cargar").detalle, /plugin conectado/);
  assert.equal(de("comparar").estado, "atencion", "la carga tuvo diferencias");
  assert.equal(de("aprobar").estado, "hecho"); assert.equal(de("presentar").estado, "hecho"); assert.equal(de("registrar").estado, "hecho");
  assert.equal(de("ia").estado, "pendiente");
});

test("El juez de IA no cambia cifras: agrega observaciones y solo puede empeorar el semáforo", async () => {
  const { db, corridas } = servicio({ CLAUDE_API_KEY: "sk-prueba" });
  await corridas.correr("hacienda");
  const d = db.declaraciones({ impuesto: "150" })[0];
  const fetchFalso = async (url, op) => {
    const cuerpo = JSON.parse(op.body);
    assert.equal(cuerpo.messages[0].role, "user");
    assert.ok(JSON.parse(cuerpo.messages[0].content).casillas.length > 5);
    return { ok: true, json: async () => ({ content: [{ type: "text", text: 'Aquí va: {"semaforo":"rojo","resumen":"Las compras son la mitad de las ventas sin IVA de servicios: raro.","observaciones":[{"nivel":"critico","texto":"Sin compras de servicios en un mes con ventas altas."}]}' }] }) };
  };
  const r = await hacienda.juezIA({ db, cfg: { CLAUDE_API_KEY: "sk-prueba" }, id: d.id, quien: "memo", fetchImpl: fetchFalso });
  assert.equal(r.juez.semaforo, "rojo");
  assert.ok(r.juez.observaciones.some(o => o.regla === "ia"));
  assert.equal(db.declaracion(d.id).estado, "revisada");
  assert.equal(db.declaracion(d.id).paquete.totales.pagar, d.paquete.totales.pagar, "las cifras no cambian");
  const sin = await hacienda.juezIA({ db, cfg: {}, id: d.id, quien: "memo" });
  assert.match(sin.error, /CLAUDE_API_KEY/);
});

test("API: pendientes para el plugin, aprobar en rojo exige nota, presentar solo aprobadas, rutas con sesión", async () => {
  const { db, corridas, cfg, raiz } = servicio({ SERVICIO_TOKEN: "secreto" });
  await corridas.correr("hacienda");
  const api = crearApi({ db, corridas, programador: null, cfg, raiz, raizProyecto: RAIZ });
  await new Promise(ok => api.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${api.address().port}`;
  const get = p => fetch(base + p, { headers: { Authorization: "Bearer secreto" } }).then(r => r.json());
  const post = (p, cuerpo) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer secreto", "X-Quien": "memo" }, body: JSON.stringify(cuerpo) });
  try {
    const lista = await get("/api/hacienda");
    assert.equal(lista.periodo, "2026-02");
    assert.equal(lista.declaraciones.length, 3);
    const pend = await get("/api/hacienda/pendientes");
    assert.equal(pend.declaraciones.length, 1, "solo el 150 (amarillo, no rojo) está para cargar");
    assert.ok(pend.declaraciones[0].casillas.every(c => c.rastro === undefined));
    const id = pend.declaraciones[0].id;
    const det = await get(`/api/hacienda/${id}`);
    assert.ok(det.paquete.casillas.some(c => c.rastro && c.rastro.length));
    // rojo → no se aprueba sin nota
    const r1 = await post(`/api/hacienda/${id}/cargada`, { campos: { pagar: 1 }, borradorGuardado: true });
    assert.equal((await r1.json()).semaforo, "rojo");
    assert.equal((await post(`/api/hacienda/${id}/aprobar`, {})).status, 400);
    assert.equal((await post(`/api/hacienda/${id}/presentada`, { numero: "1" })).status, 409);
    assert.equal((await post(`/api/hacienda/${id}/aprobar`, { aunEnRojo: true, nota: "revisado a mano con Victor" })).status, 200);
    assert.equal((await post(`/api/hacienda/${id}/presentada`, { numero: "1502026000123" })).status, 200);
    assert.equal((await get(`/api/hacienda/${id}`)).estado, "presentada");
    const n = await post("/api/hacienda/notificar", { periodo: "2026-02", para: "victor@contadores.example" });
    assert.equal(n.status, 200);
    const { RUTAS_CON_SESION } = await import("../src/servicio/seguridad.js");
    assert.ok(RUTAS_CON_SESION.some(re => re.test("/api/hacienda/5/aprobar")) && RUTAS_CON_SESION.some(re => re.test("/api/hacienda/5/presentada")));
    assert.ok(RUTAS_CON_SESION.some(re => re.test("/api/hacienda/5/rectificar")) && RUTAS_CON_SESION.some(re => re.test("/api/hacienda/5/autorizar")), "rectificar y autorizar exigen sesión personal desde afuera");
    // rectificar por la API y autorizar sin sesión personal: la Oficina lo rechaza (403) aunque venga con el token de servicio
    const rr = await post(`/api/hacienda/${id}/rectificar`, { motivo: "prueba" });
    assert.equal(rr.status, 200); const rect = await rr.json();
    assert.equal((await post(`/api/hacienda/${rect.id}/autorizar`, { nota: "x" })).status, 403);
    assert.equal((await get(`/api/hacienda/${id}`)).rectificativas.length, 1);
    assert.equal((await get("/api/hacienda/pendientes")).declaraciones.some(x => x.id === rect.id), false, "sin autorizaciones el plugin no la ve");
  } finally { api.close(); }
});

test("El Director lleva las preguntas de declaraciones al agente Hacienda", () => {
  const roster = JSON.parse(readFileSync(join(RAIZ, "data", "roster.json"), "utf8"));
  assert.equal(DirectorCore.decidir("prepará las declaraciones de IVA de febrero", roster, []).agente.id, "hacienda");
  assert.equal(DirectorCore.decidir("qué declaraciones están en rojo", roster, []).agente.id, "hacienda");
});

test("El servidor MCP del plugin habla con la Oficina: lista pendientes, registra la carga y la presentación", async () => {
  const { spawn } = await import("node:child_process");
  const { db, corridas, cfg, raiz } = servicio({ SERVICIO_TOKEN: "secreto" });
  await corridas.correr("hacienda");
  const api = crearApi({ db, corridas, programador: null, cfg, raiz, raizProyecto: RAIZ });
  await new Promise(ok => api.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${api.address().port}`;
  const hijo = spawn(process.execPath, [join(RAIZ, "plugin", "oficina-hacienda", "servidor", "index.js")], { env: { ...process.env, OFICINA_URL: url, OFICINA_TOKEN: "secreto", OFICINA_QUIEN: "plugin (prueba)" } });
  const respuestas = []; let buf = "";
  hijo.stdout.on("data", d => { buf += d; const partes = buf.split("\n"); buf = partes.pop(); for (const l of partes) if (l.trim()) respuestas.push(JSON.parse(l)); });
  const pedir = (id, method, params) => { hijo.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); return new Promise(ok => { const t = setInterval(() => { const r = respuestas.find(x => x.id === id); if (r) { clearInterval(t); ok(r); } }, 20); }); };
  try {
    const ini = await pedir(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "prueba" } });
    assert.equal(ini.result.serverInfo.name, "oficina-hacienda");
    hijo.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const lista = await pedir(2, "tools/list", {});
    assert.deepEqual(lista.result.tools.map(t => t.name), ["declaraciones_pendientes", "declaracion", "registrar_carga", "registrar_presentacion", "ficha_iva", "guardar_ficha_iva", "duas", "importar_duas", "cerrar_dua", "diagnostico_conexion", "estado_oficina", "hallazgos", "cierre_de_mes", "companias", "reglas_firma", "preguntar_director"]);
    // v0.4: la Oficina en solo lectura desde el Claude de quien declara
    const est = JSON.parse((await pedir(20, "tools/call", { name: "estado_oficina", arguments: {} })).result.content[0].text);
    assert.ok(est.conexiones && est.conexiones.odoo && est.ultimasCorridas && est.ultimasCorridas.hacienda, JSON.stringify(est).slice(0, 300));
    const dg = JSON.parse((await pedir(40, "tools/call", { name: "diagnostico_conexion", arguments: {} })).result.content[0].text);
    assert.ok(dg.ca && typeof dg.ca.modo === "string" && dg.conToken && dg.conToken.ok, "diagnóstico: certificados cargados y la Oficina responde: " + JSON.stringify(dg));
    assert.equal(dg.certificado, undefined, "sin https no hay certificado que leer");
    const hzc = est.ultimasCorridas.hacienda;
    assert.ok(hzc.totales && Array.isArray(hzc.alertas) && hzc.alertas.every(a => a.texto && !("detalle" in a)), "las corridas van resumidas: alertas sin detalle");
    assert.ok(JSON.stringify(est).length < 8000, "estado_oficina es corto: " + JSON.stringify(est).length);
    const hz = JSON.parse((await pedir(21, "tools/call", { name: "hallazgos", arguments: { agente: "hacienda", maximo: 1 } })).result.content[0].text);
    assert.ok(Array.isArray(hz.alertas) && hz.resumen.length === 1 && hz.resumen_total >= 1 && hz.totales, "listas recortadas con su total: " + Object.keys(hz).join(","));
    const cias = JSON.parse((await pedir(22, "tools/call", { name: "companias", arguments: { buscar: "ceiba" } })).result.content[0].text);
    assert.equal(cias.length, 1); assert.equal(cias[0].nombre, "Ceiba");
    const cm = JSON.parse((await pedir(23, "tools/call", { name: "cierre_de_mes", arguments: { compania: cias[0].id } })).result.content[0].text);
    assert.ok(cm.companias && cm.companias.length === 1 && cm.companias[0].items.length > 10, JSON.stringify(cm).slice(0, 200));
    const gf = JSON.parse((await pedir(26, "tools/call", { name: "guardar_ficha_iva", arguments: { compania: 1, nombre_ovi: "CEIBA S.A.", factor: 90, factor_tipo: "prorrata", factor_anio: "2025", saldo_favor: 1000, saldo_confirmado_en: "2026-01" } })).result.content[0].text);
    assert.equal(gf.ok, true); assert.equal(gf.ficha.nombre_ovi, "CEIBA S.A.");
    const fi = JSON.parse((await pedir(27, "tools/call", { name: "ficha_iva", arguments: { compania: 1 } })).result.content[0].text);
    assert.equal(fi.factor, 90); assert.equal(fi.saldo_favor, 1000);
    const pend2 = JSON.parse((await pedir(28, "tools/call", { name: "declaraciones_pendientes", arguments: { compania: 1 } })).result.content[0].text);
    assert.ok(pend2.declaraciones.every(x => x.companiaId === 1) && pend2.declaraciones.every(x => x.nombreOvi === "CEIBA S.A."), "filtra por compañía y trae el nombre del portal");
    const reglas = JSON.parse((await pedir(24, "tools/call", { name: "reglas_firma", arguments: {} })).result.content[0].text);
    assert.match(reglas.texto, /5\.04\.02\.04/); assert.equal(reglas.fuente, "repo");
    const dir = await pedir(25, "tools/call", { name: "preguntar_director", arguments: { mensaje: "¿cómo va?" } });
    assert.equal(dir.result.isError, true, "sin Director configurado la Oficina responde 503 y el plugin lo dice");
    assert.match(dir.result.content[0].text, /Director no está configurado/);
    assert.ok(lista.result.tools.find(t => t.name === "preguntar_director").description.includes("Solo lee"));
    const pend = JSON.parse((await pedir(3, "tools/call", { name: "declaraciones_pendientes", arguments: {} })).result.content[0].text);
    assert.equal(pend.declaraciones.length, 1);
    const id = pend.declaraciones[0].id;
    const carga = JSON.parse((await pedir(4, "tools/call", { name: "registrar_carga", arguments: { id, campos: { pagar: pend.declaraciones[0].totales.pagar }, borradorGuardado: true, capturas: ["150-ceiba-2026-02.png"] } })).result.content[0].text);
    assert.equal(carga.estado, "cargada"); assert.equal(carga.diferencias.length, 0);
    const noAprobada = await pedir(5, "tools/call", { name: "registrar_presentacion", arguments: { id, numero: "1" } });
    assert.equal(noAprobada.result.isError, true, "sin aprobación no se registra presentación");
    db.decidirDeclaracion(id, "aprobada", "victor");
    const ok = JSON.parse((await pedir(6, "tools/call", { name: "registrar_presentacion", arguments: { id, numero: "1502026000123" } })).result.content[0].text);
    assert.equal(ok.ok, true);
    assert.equal(db.declaracion(id).estado, "presentada");
    assert.equal(db.auditoria(5).find(a => a.accion === "cargar").quien, "plugin (prueba)");
    // La Oficina sabe que el plugin se conectó (chip verde en la pestaña Hacienda) y ofrece su descarga empaquetada
    const estado = await (await fetch(`${url}/api/estado`, { headers: { Authorization: "Bearer secreto" } })).json();
    assert.equal(estado.plugin.visto.quien, "plugin (prueba)"); assert.match(estado.plugin.visto.version, /^oficina-hacienda\/\d+\.\d+\.\d+$/); assert.equal(estado.plugin.version, JSON.parse(readFileSync(join(RAIZ, "plugin", "oficina-hacienda", ".claude-plugin", "plugin.json"), "utf8")).version);
    const descarga = await fetch(`${url}${estado.plugin.descarga}`, { headers: { Authorization: "Bearer secreto" } });
    assert.equal(descarga.status, 200); assert.equal(descarga.headers.get("content-type"), "application/zip"); assert.match(descarga.headers.get("content-disposition"), /oficina-hacienda\.plugin/);
    const { leerZip } = await import("../src/lib/archivos.js");
    const nombres = leerZip(Buffer.from(await descarga.arrayBuffer())).map(a => a.nombre).sort();
    assert.ok(nombres.includes(".claude-plugin/plugin.json") && nombres.includes(".mcp.json") && nombres.includes("servidor/index.js") && nombres.includes("skills/declarar-iva/SKILL.md") && nombres.includes("skills/oficina/SKILL.md"), nombres.join(", "));
    assert.equal((await fetch(`${url}${estado.plugin.descarga}`)).status, 401, "sin entrar no se descarga");
  } finally { hijo.kill(); api.close(); }
});

test("El servidor MCP toma la dirección de la Oficina del archivo oficina-hacienda.json cuando la app no le pasa las variables", async () => {
  const { spawn } = await import("node:child_process");
  const { db, corridas, cfg, raiz } = servicio({ SERVICIO_TOKEN: "secreto" });
  await corridas.correr("hacienda");
  const api = crearApi({ db, corridas, programador: null, cfg, raiz, raizProyecto: RAIZ });
  await new Promise(ok => api.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${api.address().port}`;
  const casa = mkdtempSync(join(tmpdir(), "casa-"));
  writeFileSync(join(casa, "oficina-hacienda.json"), JSON.stringify({ url, token: "secreto", quien: "plugin (archivo)" }));
  // Variables sin expandir, como las deja Cowork cuando no las conoce: se ignoran y manda el archivo
  const hijo = spawn(process.execPath, [join(RAIZ, "plugin", "oficina-hacienda", "servidor", "index.js")], { env: { ...process.env, HOME: casa, USERPROFILE: casa, OFICINA_URL: "${OFICINA_URL}", OFICINA_TOKEN: "${OFICINA_TOKEN}", OFICINA_QUIEN: "${OFICINA_QUIEN}" } });
  const respuestas = []; let buf = "";
  hijo.stdout.on("data", d => { buf += d; const partes = buf.split("\n"); buf = partes.pop(); for (const l of partes) if (l.trim()) respuestas.push(JSON.parse(l)); });
  const pedir = (id, method, params) => { hijo.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); return new Promise(ok => { const t = setInterval(() => { const r = respuestas.find(x => x.id === id); if (r) { clearInterval(t); ok(r); } }, 20); }); };
  try {
    await pedir(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "prueba" } });
    const e = JSON.parse((await pedir(2, "tools/call", { name: "estado_oficina", arguments: {} })).result.content[0].text);
    assert.equal(e.url, url); assert.equal(e.quien, "plugin (archivo)"); assert.match(e.configuracion.url, /oficina-hacienda\.json$/); assert.match(e.configuracion.token, /oficina-hacienda\.json$/);
    assert.equal(e.declaraciones, 3);
  } finally { hijo.kill(); api.close(); }
});

// --- Lo que aportó la propuesta de Victor (30 nov 2026): el crédito como lo calcula el portal, la ficha por cliente, el saldo como control y el carril alterno ---
test("El crédito esperado se calcula como el portal: prorrata, tarifa reducida (2/13) y ventas con derecho pleno; la ficha lo sobreescribe", () => {
  const compras13 = { impuestoId: 2, nombre: "13% c", tarifa: "13", tasa: 13, derecho: true, uso: "purchase", base: 1000000, impuesto: 130000, documentos: 3 };
  // Aurora: vende solo al 2 %; el portal acredita 2 % de las compras al 13 % (factor 2/13 = 15,38 %)
  const aurora = paquete150({ compania: "Aurora", companiaId: 11, periodo: "2026-09", agregados: [{ impuestoId: 9, nombre: "2% v", tarifa: "2", tasa: 2, derecho: true, uso: "sale", base: 5000000, impuesto: 100000, documentos: 10 }, compras13], extra: {} });
  const ca = Object.fromEntries(aurora.casillas.map(x => [x.id, x]));
  assert.equal(ca.cf.monto, 20000); assert.equal(ca.prop.monto, 15.38); assert.equal(ca.prop.tipo, "tarifa reducida"); assert.equal(ca.gu.monto, 110000, "lo que no se acredita es gasto para utilidades");
  assert.equal(ca.det.monto, 80000, "débito 100 000 − crédito 20 000, como lo muestra el portal");
  // prorrata con las ventas del año anterior (60 % al 13 %, 40 % exentas sin derecho) aunque este mes solo venda al 13 %
  const dist = { anio: "2025", total: 10000000, partes: [{ tipo: "tarifa", tasa: 13, monto: 6000000, share: 0.6 }, { tipo: "sin", tasa: 0, monto: 4000000, share: 0.4 }] };
  const pro = paquete150({ compania: "FTD", companiaId: 12, periodo: "2026-09", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 2000000, impuesto: 260000, documentos: 2 }, compras13], extra: { distribucion: dist } });
  const cp = Object.fromEntries(pro.casillas.map(x => [x.id, x]));
  assert.equal(cp.cf.monto, 78000, "1 000 000 × 13 % × 60 %"); assert.equal(cp.prop.monto, 60); assert.equal(cp.prop.tipo, "prorrata"); assert.match(cp.prop.fuente, /ventas de 2025/);
  // exportador: ventas al 0 % con derecho pleno → crédito pleno
  const exp = paquete150({ compania: "IDS", companiaId: 13, periodo: "2026-09", agregados: [{ impuestoId: 7, nombre: "0% exportación", tarifa: "0cd", tasa: 0, derecho: true, uso: "sale", base: 3000000, impuesto: 0, documentos: 4 }, compras13], extra: {} });
  assert.equal(exp.totales.credito, 130000); assert.equal(exp.totales.proporcion, 100); assert.equal(exp.totales.tipoFactor, "pleno");
  // derecho pleno con IVA soportado redondeado línea por línea en Odoo (129 985 por 1 000 000 al 13 %): el
  // crédito «como el portal» es 130 000 y el factor daba 100,01 %; es 100 y el juez no lo frena
  const redondeo = paquete150({ compania: "IDS", companiaId: 13, periodo: "2026-09", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 2000000, impuesto: 260000, documentos: 2 }, { ...compras13, impuesto: 129985 }], extra: {} });
  assert.equal(redondeo.totales.proporcion, 100); assert.ok(!juezDeReglas(redondeo).observaciones.some(o => o.regla === "factor"));
  // factor en 100,01 (log 8-dic y revisión de Victor del 15-dic): con derecho pleno, un mes de pocas compras pequeñas
  // se aleja de 100 porque el IVA pagado va en colones enteros (₡1,43 → ₡1) y el crédito no: daba 143 % y alerta roja; sigue siendo 100
  const chico = paquete150({ compania: "A", companiaId: 13, periodo: "2026-09", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 2000000, impuesto: 260000, documentos: 2 }, { ...compras13, base: 11, impuesto: 1.43 }], extra: {} });
  assert.equal(chico.totales.proporcion, 100); assert.ok(!juezDeReglas(chico).observaciones.some(o => o.regla === "factor"));
  const fichaMal = paquete150({ compania: "IDS", companiaId: 13, periodo: "2026-09", agregados: [compras13], extra: { ficha: { factor: 100.3, factorAnio: "2025" } } });
  assert.ok(juezDeReglas(fichaMal).observaciones.some(o => o.regla === "factor" && /fuera de 0–100/.test(o.texto)), "un factor de ficha mayor a 100 sí se frena");
  // la ficha dice que las exentas de este cliente SÍ dan derecho a crédito → deja de ser prorrata
  const conFicha = paquete150({ compania: "X", companiaId: 14, periodo: "2026-09", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 600000, impuesto: 78000, documentos: 1 }, { impuestoId: 3, nombre: "exento", tarifa: "ex", tasa: 0, derecho: false, uso: "sale", base: 400000, impuesto: 0, documentos: 1 }, compras13],
    extra: { ficha: { ventasSinIva: { ex: "con" } } } });
  assert.equal(conFicha.totales.credito, 130000); assert.ok(conFicha.casillas.find(c => c.id === "vex").derecho === true && conFicha.casillas.find(c => c.id === "vex").segunFicha);
  // factor fijado en la ficha (33,5 %, con año) manda sobre el cálculo
  const fijo = paquete150({ compania: "FTD", companiaId: 12, periodo: "2026-09", agregados: [compras13], extra: { ficha: { factor: 33.5, factorTipo: "prorrata", factorAnio: "2025" } } });
  assert.equal(fijo.totales.credito, 43550); assert.match(fijo.casillas.find(c => c.id === "prop").fuente, /ficha del cliente \(2025\)/);
  assert.ok(!juezDeReglas(fijo).observaciones.some(o => o.regla === "prorrata"), "con factor de ficha no pide confirmar");
  const sinAnio = paquete150({ compania: "FTD", companiaId: 12, periodo: "2026-09", agregados: [compras13], extra: { ficha: { factor: 33.5 } } });
  assert.ok(juezDeReglas(sinAnio).observaciones.some(o => o.regla === "factor" && /sin el año/.test(o.texto)));
  // sin ventas de ningún lado y con compras: el portal mandaría todo a gasto; se avisa
  const sinVentas = paquete150({ compania: "Y", companiaId: 15, periodo: "2026-09", agregados: [compras13], extra: {} });
  assert.ok(juezDeReglas(sinVentas).observaciones.some(o => o.regla === "sin-ventas"));
  // Error 28: cero ventas en facturas con compras normales → rojo (posibles ventas fuera de facturas)
  const j28 = juezDeReglas(sinVentas);
  assert.equal(j28.semaforo, "rojo", "cero ventas con compras no puede quedar en amarillo");
  assert.ok(j28.observaciones.some(o => o.regla === "ventas-fuera-de-facturas" && o.nivel === "critico" && /posibles ventas registradas fuera de facturas/.test(o.texto)));
  // Error 28: sin compras, pero con ingresos del mes en asientos del diario (asiento resumen) → rojo
  const soloAsiento = paquete150({ compania: "B", companiaId: 16, periodo: "2026-09", agregados: [], extra: { ingresosFueraDeFacturas: 1500000 } });
  const jA = juezDeReglas(soloAsiento);
  assert.equal(jA.semaforo, "rojo");
  assert.ok(jA.observaciones.some(o => o.regla === "ventas-fuera-de-facturas" && /1\D?500\D?000/.test(o.texto)), "cita el monto de ingresos en asientos");
  assert.ok(!jA.observaciones.some(o => o.regla === "actividad"), "no dice que va en cero si hay ingresos en asientos");
  // sin ventas, sin compras y sin ingresos en asientos: sigue siendo la declaración en cero (info), no rojo
  const enCero = paquete150({ compania: "Z", companiaId: 17, periodo: "2026-09", agregados: [], extra: {} });
  assert.ok(!juezDeReglas(enCero).observaciones.some(o => o.regla === "ventas-fuera-de-facturas"));
  assert.ok(juezDeReglas(enCero).observaciones.some(o => o.regla === "actividad"));
  // con ventas en facturas, ingresos adicionales en asientos no disparan la regla
  const conVentas = paquete150({ compania: "W", companiaId: 18, periodo: "2026-09", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 500000, impuesto: 65000, documentos: 1 }, compras13], extra: { ingresosFueraDeFacturas: 20000 } });
  assert.ok(!juezDeReglas(conVentas).observaciones.some(o => o.regla === "ventas-fuera-de-facturas"));
  // ventas negativas (notas mayores que las ventas): alto
  const neg = paquete150({ compania: "IDS", companiaId: 13, periodo: "2026-10", agregados: [{ impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: -200000, impuesto: -26000, documentos: 3 }], extra: {} });
  assert.ok(juezDeReglas(neg).observaciones.some(o => o.regla === "ventas-negativas"));
});

test("El saldo a favor es control, no casilla: det es el del portal, pagar/favor son lo esperado tras compensar, y comparar tolera ₡5 en lo que el portal calcula", () => {
  const p = paquete150({ compania: "Ceiba", companiaId: 1, periodo: "2026-02", agregados: [
    { impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 1000000, impuesto: 130000, documentos: 2 },
    { impuestoId: 2, nombre: "13% c", tarifa: "13", tasa: 13, derecho: true, uso: "purchase", base: 400000, impuesto: 52000, documentos: 1 }
  ], extra: { saldoAFavorAnterior: 100000, fuenteSaldoAnterior: "ficha del cliente" } });
  const c = Object.fromEntries(p.casillas.map(x => [x.id, x]));
  assert.equal(c.det.monto, 78000, "débito − crédito: lo que muestra el portal, sin el saldo");
  assert.equal(c.saf.informativo, true); assert.equal(c.pagar.monto, 0); assert.equal(c.favor.monto, 22000, "100 000 de saldo menos 78 000 del periodo");
  assert.equal(c.favorPeriodo.monto, 0);
  assert.ok(juezDeReglas(p).observaciones.some(o => o.regla === "saldo" && /no se digita/.test(o.texto)));
  // el portal calculó el crédito con 4 colones de diferencia: se tolera; 40 no
  assert.deepEqual(comparar(p, { cf: 51996, det: 78004 }).map(d => d.casilla), []);
  assert.deepEqual(comparar(p, { cf: 51960 }).map(d => d.casilla), ["cf"]);
});

test("Ficha de IVA por cliente, carril alterno (resumen CSV) y presentación con el saldo de la Cuenta Tributaria", async () => {
  const { db, corridas, cfg, raiz } = servicio();
  const companias = [{ id: 1, name: "Ceiba" }];
  // la ficha: factor fijo, exentas con derecho, nombre en el portal, saldo confirmado
  const f = hacienda.guardarFicha({ db, companiaId: 1, datos: { nombre_ovi: "CEIBA SOCIEDAD ANONIMA", factor: 90, factor_tipo: "prorrata", factor_anio: "2025", ventas_sin_iva: { ex: "con" }, saldo_favor: 5000, saldo_confirmado_en: "2026-01", saldo_fuente: "Cuenta Tributaria" }, quien: "victor", companias });
  assert.equal(f.error, undefined, f.error); assert.equal(f.ficha.factor, 90);
  assert.match((hacienda.guardarFicha({ db, companiaId: 1, datos: { factor: 150 }, quien: "v", companias }) || {}).error, /0 y 100/);
  // la corrida toma la ficha: factor 90 y saldo 5 000 (confirmado después de cualquier declaración previa)
  await corridas.correr("hacienda");
  const d = db.declaraciones({ periodo: "2026-02", impuesto: "150" })[0];
  assert.equal(d.paquete.totales.proporcion, 90); assert.equal(d.paquete.totales.credito, 46800); assert.equal(d.paquete.totales.saldoAnterior, 5000); assert.match(d.paquete.extra.fuenteSaldoAnterior, /ficha del cliente/);
  assert.equal(d.paquete.extra.ficha.nombreOvi, "CEIBA SOCIEDAD ANONIMA");
  assert.equal(hacienda.resumen(d).nombreOvi, "CEIBA SOCIEDAD ANONIMA");
  // cambiar la ficha recalcula la declaración abierta sin volver a Odoo
  const g = hacienda.guardarFicha({ db, companiaId: 1, datos: { factor: null }, quien: "victor", companias });
  assert.equal(g.recalculadas, 1); assert.notEqual(db.declaracion(d.id).paquete.totales.proporcion, 90);
  // carril alterno: un cliente de Odoo sin movimiento en el mes y otro que no está en Odoo
  const csv = "Compañía;Periodo;Ventas 13;Ventas exentas;Compras 13;Compras 2\nCondominio Belén;2026-02;1.500.000;200.000;600.000;100.000\nCeiba;2026-03;100.000;;50.000;\n";
  const prueba = hacienda.importarResumen({ db, texto: csv, quien: "asistente", companias, probar: true });
  assert.equal(prueba.validas, 2); assert.equal(prueba.creadas, 0); assert.deepEqual(prueba.vista.map(v => [v.compania, v.enOdoo, v.ventas, v.compras]), [["Condominio Belén", false, 1700000, 700000], ["Ceiba", true, 100000, 50000]]);
  const imp = hacienda.importarResumen({ db, texto: csv, quien: "asistente", companias });
  assert.equal(imp.creadas, 2, JSON.stringify(imp.errores));
  const belen = db.declaraciones({ periodo: "2026-02", impuesto: "150" }).find(x => x.compania === "Condominio Belén");
  assert.ok(belen.compania_id >= 900000, "cliente externo con id propio"); assert.equal(belen.paquete.extra.fuente, "resumen");
  const cb = Object.fromEntries(belen.paquete.casillas.map(x => [x.id, x.monto]));
  assert.equal(cb.v13, 1500000); assert.equal(cb.d13, 195000); assert.equal(cb.c2, 100000); assert.equal(cb.s2, 2000); assert.equal(cb.vex, 200000);
  assert.equal(db.fichaIva(belen.compania_id).fuente, "resumen");
  // la corrida de Odoo no pisa lo subido a mano
  await corridas.correr("hacienda");
  assert.equal(db.declaraciones({ periodo: "2026-02", impuesto: "150" }).find(x => x.compania === "Condominio Belén").paquete.extra.fuente, "resumen");
  // presentar con lo que dijo el portal: el saldo de la Cuenta Tributaria pasa al libro de saldos (la ficha) y lo que no calza se avisa
  db.decidirDeclaracion(belen.id, "aprobada", "victor", null);
  const pres = hacienda.registrarPresentacion({ db, id: belen.id, cuerpo: { numero: "IVA012026020100…", saldoCuentaTributaria: 0, retenciones: 12000, impuestoPeriodo: belen.paquete.totales.determinado }, quien: "victor" });
  assert.equal(pres.ok, true); assert.ok(pres.avisos.some(a => /Retenciones/.test(a)));
  assert.equal(db.fichaIva(belen.compania_id).saldo_favor, 0); assert.equal(db.fichaIva(belen.compania_id).saldo_confirmado_en, "2026-02");
  assert.equal(db.declaracion(belen.id).presentacion.retenciones, 12000);
  const noAprobada = hacienda.registrarPresentacion({ db, id: d.id, cuerpo: { numero: "x" }, quien: "v" });
  assert.equal(noAprobada.codigo, 409);
  // el listado de fichas junta ficha, último paquete y factor calculado
  const lista = hacienda.fichasConFactor({ db, companias });
  const ceiba = lista.find(x => x.companiaId === 1);
  assert.equal(ceiba.ficha.nombre_ovi, "CEIBA SOCIEDAD ANONIMA"); assert.ok(ceiba.calculado && ceiba.calculado.periodo);
  assert.ok(lista.find(x => x.compania === "Condominio Belén"));
});

test("En diciembre el agente calcula el factor del año siguiente con las ventas del año que cierra", async () => {
  const datos = instancia();
  const dic = { id: 5001, company_id: C1, move_type: "out_invoice", state: "posted", date: "2026-12-05", invoice_date: "2026-12-05", partner_id: [10, "P"], e_key: "5".padEnd(50, "1"), amount_untaxed: 0, reversed_entry_id: false };
  datos["account.move"].push(dic);
  datos["account.move.line"].push({ id: 5002, company_id: C1, move_id: [dic.id, "M"], move_type: "out_invoice", date: dic.date, parent_state: "posted", tax_ids: [1], balance: -100000, tax_line_id: false, account_id: [700, "Ventas"] },
    { id: 5003, company_id: C1, move_id: [dic.id, "M"], move_type: "out_invoice", date: dic.date, parent_state: "posted", tax_ids: [], balance: -13000, tax_line_id: T13V, account_id: [210, "IVA"] });
  const r = await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-12" }, log: () => {} });
  const p = r.paquetes.find(x => x.impuesto === "150");
  const fs = p.extra.factorSiguiente;
  // ventas 2026: 13 % → 1 000 000 (feb, neto de la nota) + 100 000 (ene) + 100 000 (dic) = 1 100 000… y exentas 200 000 → prorrata ≈ 84,6 %
  assert.equal(fs.anio, "2027"); assert.equal(fs.conVentasDe, "2026"); assert.equal(fs.tipo, "prorrata");
  assert.ok(fs.factor > 80 && fs.factor < 90, String(fs.factor));
  assert.ok(!p.extra.distribucion || p.extra.distribucion.anio === "2025", "la del año anterior (2025) no tiene ventas en el simulado");
});

test("Error 29: #637 del portal suma exentas y Transitorio 0 %; el comparador contrasta cex contra cex + c0cd", () => {
  const p = paquete150({ compania: "A", companiaId: 1, periodo: "2026-09", agregados: [
    { impuestoId: 1, nombre: "13% v", tarifa: "13", tasa: 13, derecho: true, uso: "sale", base: 1000000, impuesto: 130000, documentos: 2 },
    { impuestoId: 2, nombre: "13% c", tarifa: "13", tasa: 13, derecho: true, uso: "purchase", base: 200000, impuesto: 26000, documentos: 1 },
    { impuestoId: 3, nombre: "exento c", tarifa: "ex", tasa: 0, derecho: false, uso: "purchase", base: 30000, impuesto: 0, documentos: 1 },
    { impuestoId: 4, nombre: "Transitorio 0%", tarifa: "0cd", tasa: 0, derecho: true, uso: "purchase", base: 20000, impuesto: 0, documentos: 1 }
  ], extra: {} });
  const c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.cex, 30000); assert.equal(c.c0cd, 20000);
  // el plugin lee #637 = 50 000 y lo reporta como cex: no es diferencia
  assert.deepEqual(comparar(p, { cex: 50000 }), []);
  // si de verdad difiere, la diferencia se calcula contra la suma y lo dice
  const d = comparar(p, { cex: 53000 });
  assert.equal(d.length, 1); assert.equal(d[0].paquete, 50000); assert.equal(d[0].diferencia, 3000); assert.match(d[0].nota, /c0cd/);
  // si el plugin trae c0cd aparte, cada casilla se compara sola
  assert.deepEqual(comparar(p, { cex: 30000, c0cd: 20000 }), []);
});

test("Errores 32 y 33: compras y ventas sin IVA sin clasificar se piden por tercero; con la regla en la ficha entran a su casilla, y un «exento» de Odoo se declara como diga la ficha", async () => {
  const inst = instancia();
  // una compra sin ningún impuesto a una gasolinera y otra a un condominio; una venta sin impuesto a un cliente
  inst["res.partner"].push({ id: 40, name: "Gasolinera", vat: "3101000040" }, { id: 41, name: "Condominio", vat: "3101000041" }, { id: 42, name: "Cliente sin IVA", vat: "3101000042" });
  const mv = (id, tipo, partner) => ({ id, company_id: C1, move_type: tipo, state: "posted", date: "2026-02-22", invoice_date: "2026-02-22", partner_id: partner, e_key: "5" + String(id).padStart(49, "0"), amount_untaxed: 0, reversed_entry_id: false, name: `D-${id}` });
  const ln = (move, balance, account = [600, "Gastos"]) => ({ id: 3000 + move.id, company_id: C1, move_id: [move.id, move.name], move_type: move.move_type, date: move.date, parent_state: "posted", tax_ids: [], balance, tax_line_id: false, partner_id: move.partner_id, account_id: account, display_type: "product" });
  const gas = mv(80, "in_invoice", [40, "Gasolinera"]), condo = mv(81, "in_invoice", [41, "Condominio"]), vta = mv(82, "out_invoice", [42, "Cliente sin IVA"]);
  inst["account.move"].push(gas, condo, vta);
  inst["account.move.line"].push(ln(gas, 120000), ln(condo, 80000), ln(vta, -300000, [700, "Ventas"]),
    // la contrapartida (cuenta por pagar) no cuenta
    { id: 3999, company_id: C1, move_id: [80, "D-80"], move_type: "in_invoice", date: "2026-02-22", parent_state: "posted", tax_ids: [], balance: -120000, tax_line_id: false, partner_id: [40, "Gasolinera"], account_id: [2100, "Proveedores"], display_type: "payment_term" });
  inst["account.account"].push({ id: 2100, name: "Proveedores", account_type: "liability_payable" });
  // la venta exenta de v2 (200 000) es a un cliente que el contador declara como «no sujeta»
  inst["account.move"].find(m => m.id === 2).partner_id = [42, "Cliente sin IVA"];
  inst["account.move.line"].filter(l => l.move_id && l.move_id[0] === 2).forEach(l => { l.partner_id = [42, "Cliente sin IVA"]; });
  const raiz = mkdtempSync(join(tmpdir(), "hacienda-")); writeFileSync(join(raiz, "sim.json"), JSON.stringify(inst)); mkdirSync(join(raiz, "data"), { recursive: true });
  writeFileSync(join(raiz, "data", "companias.json"), JSON.stringify(inst["res.company"].map(c => ({ id: c.id, name: c.name }))));
  const db = new BaseDeDatos(":memory:"), cfg = { ODOO_SIMULADO: "sim.json", HACIENDA_MES: "2026-02" }, corridas = new Corridas({ db, cfg, raiz, raizProyecto: RAIZ });
  await corridas.correr("hacienda");
  const leer = () => { const row = db.declaraciones({ impuesto: "150" }).find(x => x.compania_id === 1); return { ...row.paquete, juez: row.juez }; };
  let p = leer();
  // (la multa no deducible de c1, sin impuesto, también cuenta: toma el tercero del documento)
  assert.deepEqual(p.extra.sinIvaSinClasificar.compras.map(c => [c.nombre, c.cedula, c.base, c.documentos]), [["Gasolinera", "3101000040", 120000, 1], ["Condominio", "3101000041", 80000, 1], ["Proveedor Uno", "3102000002", 30000, 1]]);
  assert.deepEqual(p.extra.sinIvaSinClasificar.ventas.map(c => [c.nombre, c.base]), [["Cliente sin IVA", 300000]]);
  assert.ok(p.juez.observaciones.some(o => o.regla === "sin-iva-sin-clasificar-compras" && /Gasolinera/.test(o.texto)));
  assert.ok(p.juez.observaciones.some(o => o.regla === "sin-iva-sin-clasificar-ventas"));
  let c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.cex || 0, 0, "sin regla, no entran a ninguna casilla"); assert.equal(c.vex, 200000, "la exenta de Odoo sigue como exenta");
  // el contador decide: gasolinera exenta, condominio no sujeto, el cliente sin IVA vende «no sujeto» (también su «exento» de Odoo)
  const companias = inst["res.company"].map(x => ({ id: x.id, name: x.name }));
  const mal = hacienda.guardarFicha({ db, companiaId: 1, datos: { sin_iva: { proveedores: { "3101000040": "gravada" } } }, quien: "victor", companias });
  assert.match(mal.error, /sin_iva\.proveedores/);
  const f = hacienda.guardarFicha({ db, companiaId: 1, datos: { sin_iva: { proveedores: { "3-101-000040": "exenta", "41": "0sd", "10": "0sd" }, clientes: { "3101000042": "no-sujeta" } } }, quien: "victor", companias });
  assert.deepEqual(f.ficha.particularidades.sinIva, { proveedores: { "3101000040": "ex", "41": "0sd", "10": "0sd" }, clientes: { "3101000042": "0sd" } });
  await corridas.correr("hacienda");
  p = leer();
  c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.cex, 120000, "la gasolinera entra como compra exenta");
  assert.equal(p.extra.sinIvaSinClasificar.compras.length, 0); assert.equal(p.extra.sinIvaSinClasificar.ventas.length, 0);
  assert.equal(c.v0sd, 500000, "Error 33: la venta sin impuesto (300 000) y la «exenta» de Odoo (200 000) del cliente van como no sujetas");
  assert.equal(c.vex || 0, 0);
  assert.ok(!p.juez.observaciones.some(o => /sin-iva-sin-clasificar/.test(o.regla)));
  // borrar una regla
  hacienda.guardarFicha({ db, companiaId: 1, datos: { sin_iva: { proveedores: { "41": "" } } }, quien: "victor", companias });
  assert.deepEqual(db.fichaIva(1).particularidades.sinIva.proveedores, { "3101000040": "ex", "10": "0sd" });
});

test("Errores 34, 35 y 36: la ficha trae las ventas del año anterior por tarifa, la respuesta sobre el destino de las compras y las ventas exentas fijas del contador", async () => {
  const companias = [{ id: 1, name: "Ceiba" }];
  const db = new BaseDeDatos(":memory:");
  const mal = hacienda.guardarFicha({ db, companiaId: 1, datos: { ventas_anio_anterior: { anio: "2025", por_tarifa: { "13": 1000, "7": 5 } } }, quien: "v", companias });
  assert.match(mal.error, /por_tarifa/);
  assert.match(hacienda.guardarFicha({ db, companiaId: 1, datos: { destino_compras: "tal vez" }, quien: "v", companias }).error, /destino_compras/);
  const f = hacienda.guardarFicha({ db, companiaId: 1, datos: { ventas_anio_anterior: { anio: "2025", por_tarifa: { "13": "6.000.000", ex: 4000000, "0sd": 0 } }, destino_compras: "no", ventas_exentas_fijas: 100 }, quien: "victor", companias });
  assert.deepEqual(f.ficha.particularidades, { ventasAnioAnterior: { anio: "2025", porTarifa: { "13": 6000000, ex: 4000000 } }, destinoCompras: "no", ventasExentasFijas: 100 });
  // el agente usa esa distribución (60 % gravado, 40 % sin derecho → prorrata 60 %) aunque Odoo no tenga 2025, y agrega las exentas fijas
  const { corridas, db: db2 } = servicio();
  hacienda.guardarFicha({ db: db2, companiaId: 1, datos: { ventas_anio_anterior: { anio: "2025", por_tarifa: { "13": 6000000, ex: 4000000 } }, destino_compras: "no", ventas_exentas_fijas: 100 }, quien: "victor", companias });
  await corridas.correr("hacienda");
  const row = db2.declaraciones({ impuesto: "150" }).find(x => x.compania_id === 1), p = { ...row.paquete, juez: row.juez };
  const c = Object.fromEntries(p.casillas.map(x => [x.id, x]));
  assert.equal(p.extra.distribucionUsada.anio, "2025"); assert.equal(p.extra.distribucionUsada.fuente, "ficha"); assert.match(p.extra.fuenteDistribucion, /ficha del cliente/);
  assert.equal(c.prop.monto, 60, "prorrata con las ventas de 2025 que dictó el contador");
  assert.equal(c.vex.monto, 200100, "las exentas de Odoo (200 000) más las ₡100 fijas del contador");
  assert.equal(p.extra.destinoCompras, "no");
  assert.ok(p.juez.observaciones.some(o => o.regla === "practica-contador" && /100/.test(o.texto)));
  assert.ok(!p.juez.observaciones.some(o => o.regla === "destino-compras"));
  hacienda.guardarFicha({ db: db2, companiaId: 1, datos: { destino_compras: "si", ventas_exentas_fijas: 0, ventas_anio_anterior: null }, quien: "victor", companias });
  const f2 = db2.fichaIva(1).particularidades;
  assert.equal(f2.destinoCompras, "si"); assert.equal(f2.ventasExentasFijas, null); assert.equal(f2.ventasAnioAnterior, null);
  await corridas.correr("hacienda");
  const row2 = db2.declaraciones({ impuesto: "150" }).find(x => x.compania_id === 1);
  assert.ok(row2.juez.observaciones.some(o => o.regla === "destino-compras"));
  assert.equal(Object.fromEntries(row2.paquete.casillas.map(x => [x.id, x.monto])).vex, 200000);
});

test("La ficha de IVA guarda los montos con decimales tal cual, vengan como número o escritos a la tica o a la inglesa", () => {
  const companias = [{ id: 1, name: "Ceiba" }];
  const db = new BaseDeDatos(":memory:");
  const f = hacienda.guardarFicha({ db, companiaId: 1, datos: { ventas_anio_anterior: { anio: "2025", por_tarifa: { "13": 1500000.75, ex: "2.000.000,50", "0sd": "1,250,000.25" } }, ventas_exentas_fijas: 100.5, saldo_favor: 1234.56 }, quien: "victor", companias });
  assert.deepEqual(f.ficha.particularidades.ventasAnioAnterior.porTarifa, { "13": 1500000.75, ex: 2000000.5, "0sd": 1250000.25 });
  assert.equal(f.ficha.particularidades.ventasExentasFijas, 100.5);
  assert.equal(db.fichaIva(1).saldo_favor, 1234.56);
  // el separador de miles a la tica se sigue leyendo como miles
  hacienda.guardarFicha({ db, companiaId: 1, datos: { saldo_favor: "1.500.000" }, quien: "victor", companias });
  assert.equal(db.fichaIva(1).saldo_favor, 1500000);
  assert.match(hacienda.guardarFicha({ db, companiaId: 1, datos: { saldo_favor: "-5" }, quien: "victor", companias }).error, /saldo_favor/);
});

test("Error 30 (corrección): una compra sin clave de agencia aduanal o con DUA que trae IVA entra como crédito candidato; el IVA cargado a costo entra al 13 % y se pide reclasificar; la autorrepercusión sin clave no se aparta", async () => {
  const datos = instancia();
  const C1 = [1, "Ceiba"], AGENCIA = [20, "Agencia Aduanal Uno"], PROV = [10, "Proveedor Uno"], TAR = [6, "IVA 13% servicios del exterior"];
  datos["res.partner"].push({ id: 20, name: "Agencia Aduanal Uno", vat: "3101000099" });
  datos["account.tax"].push({ id: 6, name: "IVA 13% servicios del exterior", amount: 13, amount_type: "percent", type_tax_use: "purchase", company_id: C1 });
  datos["account.account"].push({ id: 610, name: "Costo de ventas fletes", account_type: "expense_direct_cost" });
  const mv = (id, extra) => ({ id, company_id: C1, move_type: "in_invoice", state: "posted", date: "2026-02-20", invoice_date: "2026-02-20", e_key: false, amount_untaxed: 0, reversed_entry_id: false, ...extra });
  const ln = (id, m, extra) => ({ id, company_id: C1, move_id: [m, `M${m}`], move_type: "in_invoice", date: "2026-02-20", parent_state: "posted", tax_ids: [], tax_line_id: false, account_id: [600, "Gastos"], ...extra });
  datos["account.move"].push(
    mv(80, { partner_id: AGENCIA, name: "REI-001" }),                  // reintegro de la agencia: el IVA del DUA en una línea sin impuesto, cargado a costo
    mv(81, { partner_id: PROV, name: "DOC-81", ref: "DUA 005-2026-000123" }),   // menciona un DUA y trae IVA con impuesto de Odoo
    mv(82, { partner_id: AGENCIA, name: "REI-002" }),                  // de la agencia pero sin IVA: sigue fuera
    mv(83, { partner_id: PROV, name: "FEC-83" }));                     // servicio del exterior con autorrepercusión, FEC sin clave en Odoo
  datos["account.move.line"].push(
    ln(1800, 80, { balance: 20000, account_id: [610, "Costo de ventas fletes"], name: "Flete" }),
    ln(1801, 80, { balance: 13000, account_id: [610, "Costo de ventas fletes"], name: "IMP. SOBRE EL VALOR AGREGADO LEY 9635" }),
    ln(1810, 81, { balance: 100000, tax_ids: [2] }), ln(1811, 81, { balance: 13000, tax_line_id: T13C, account_id: [210, "IVA por pagar"] }),
    ln(1820, 82, { balance: 15000, account_id: [610, "Costo de ventas fletes"], name: "Honorarios de agencia" }),
    ln(1830, 83, { balance: 200000, tax_ids: [6] }), ln(1831, 83, { balance: 26000, tax_line_id: TAR, account_id: [210, "IVA por pagar"] }));
  const r = await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {} });
  const p = r.paquetes.find(x => x.impuesto === "150" && x.companiaId === 1), c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.s13, 52000 + 13000 + 13000 + 26000, "el IVA del DUA (con impuesto de Odoo y cargado a costo) y el de la autorrepercusión entran como crédito");
  assert.deepEqual({ ...p.extra.importacionesSinClave, ejemplos: undefined, cuentas: undefined }, { documentos: 2, iva: 26000, ivaEnCosto: 13000, otrosCargos: 0, cuentas: undefined, ejemplos: undefined, autorrepercusion: 1 });
  assert.deepEqual({ ...p.extra.comprasSinComprobante, ejemplos: undefined }, { documentos: 1, base: 50000, impuesto: 6500, ejemplos: undefined }, "la compra sin clave común sigue apartada");
  assert.equal(p.totales.autorepercusion, 26000, "la autorrepercusión sin clave no se aparta");
  const obs = p.juez.observaciones;
  assert.ok(obs.some(o => o.regla === "importacion" && /DUA/.test(o.texto) && /REI-001/.test(o.texto)));
  assert.ok(obs.some(o => o.regla === "iva-mal-ubicado" && /Costo de ventas fletes/.test(o.texto)));
  assert.ok(obs.some(o => o.regla === "sin-comprobante" && /DUA/.test(o.texto)), "el aviso ya no dice que sin clave nunca hay crédito");
  assert.ok(!obs.some(o => o.regla === "importacion" && /REI-002/.test(o.texto)), "sin IVA no es crédito candidato");
});

test("Error 30 (corrección): la agencia aduanal también se reconoce por la ficha del cliente, aunque su nombre no lo diga", async () => {
  const datos = instancia();
  datos["res.partner"].push({ id: 21, name: "Servicios Logísticos B", vat: "3101000088" });
  datos["account.move"].push({ id: 90, company_id: [1, "Ceiba"], move_type: "in_invoice", state: "posted", date: "2026-02-21", invoice_date: "2026-02-21", partner_id: [21, "Servicios Logísticos B"], name: "R-90", e_key: false, amount_untaxed: 0, reversed_entry_id: false });
  datos["account.move.line"].push({ id: 1900, company_id: [1, "Ceiba"], move_id: [90, "R-90"], move_type: "in_invoice", date: "2026-02-21", parent_state: "posted", tax_ids: [2], tax_line_id: false, balance: 10000, account_id: [600, "Gastos"] },
    { id: 1901, company_id: [1, "Ceiba"], move_id: [90, "R-90"], move_type: "in_invoice", date: "2026-02-21", parent_state: "posted", tax_ids: [], tax_line_id: T13C, balance: 1300, account_id: [210, "IVA por pagar"] });
  const sinFicha = await agente.ejecutar({ odoo: new OdooSimulado(structuredClone(datos)), cfg: { HACIENDA_MES: "2026-02" }, log: () => {} });
  assert.equal(sinFicha.paquetes.find(x => x.impuesto === "150").extra.importacionesSinClave, null, "sin ficha ni nombre de agencia: sigue fuera");
  const db = new BaseDeDatos(":memory:");
  const f = hacienda.guardarFicha({ db, companiaId: 1, datos: { agencias_aduanales: "3-101-000088, 3-101-000088" }, quien: "victor", companias: [{ id: 1, name: "Ceiba" }] });
  assert.deepEqual(f.ficha.particularidades.agenciasAduanales, ["3101000088"], "la cédula se guarda sin guiones y sin repetir");
  const conFicha = await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, db });
  assert.equal(conFicha.paquetes.find(x => x.impuesto === "150").extra.importacionesSinClave.documentos, 1);
  // Error 31 sobre Error 30: si el cliente decidió no declarar ese documento, no entra como crédito de importación
  hacienda.guardarFicha({ db, companiaId: 1, datos: { excluidas_por_cliente: [{ documento: "R-90", nota: "Ficticio: el cliente no lo declara", autorizo: "gerente del cliente" }] }, quien: "victor", companias: [{ id: 1, name: "Ceiba" }] });
  const excl = (await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, db })).paquetes.find(x => x.impuesto === "150");
  assert.equal(excl.extra.importacionesSinClave, null, "la excluida no cuenta como importación");
  assert.deepEqual(excl.extra.excluidasPorCliente.map(e => [e.documento, e.impuesto]), [["R-90", 1300]]);
});

test("Arrastre de DUA: la lista del cliente se cruza con los documentos de la agencia; respaldado toma el crédito en el mes del documento, sin documento pasa al mes siguiente, sin lista se avisa, y se rectifica si el mes ya se presentó", async () => {
  const inst = instancia();
  const AGENCIA = [20, "Agencia Aduanal Uno"];
  inst["res.partner"].push({ id: 20, name: "Agencia Aduanal Uno", vat: "3101000099" });
  inst["account.account"].push({ id: 610, name: "Costo de ventas fletes", account_type: "expense_direct_cost" });
  const mv = (id, extra) => ({ id, company_id: C1, move_type: "in_invoice", state: "posted", date: "2026-02-20", invoice_date: "2026-02-20", e_key: false, amount_untaxed: 0, reversed_entry_id: false, partner_id: AGENCIA, ...extra });
  const ln = (id, m, extra) => ({ id, company_id: C1, move_id: [m, `M${m}`], move_type: "in_invoice", date: "2026-02-20", parent_state: "posted", tax_ids: [], tax_line_id: false, account_id: [610, "Costo de ventas fletes"], partner_id: AGENCIA, ...extra });
  // REI-001 menciona el DUA 005-2026-000123 en una línea; REI-002 trae IVA pero ningún DUA de la lista; REI-003 es de un DUA de enero,
  // el documento de la agencia es del 28 de enero pero se contabilizó en febrero (el crédito va en enero, el mes del documento)
  inst["account.move"].push(mv(80, { name: "REI-001" }), mv(81, { name: "REI-002" }), mv(82, { name: "REI-003 DUA 005-2026-000077", date: "2026-02-27", invoice_date: "2026-01-28" }));
  inst["account.move.line"].push(
    ln(1800, 80, { balance: 20000, name: "Flete DUA 005-2026-000123" }), ln(1801, 80, { balance: 13000, name: "IMP. SOBRE EL VALOR AGREGADO LEY 9635" }),
    ln(1810, 81, { balance: 10000, name: "Flete" }), ln(1811, 81, { balance: 6500, name: "I.V.A. DUA" }),
    ln(1820, 82, { balance: 5000, name: "Flete", date: "2026-02-27" }), ln(1821, 82, { balance: 2600, name: "IVA DUA", date: "2026-02-27" }));
  const raiz = mkdtempSync(join(tmpdir(), "hacienda-")); writeFileSync(join(raiz, "sim.json"), JSON.stringify(inst)); mkdirSync(join(raiz, "data"), { recursive: true });
  writeFileSync(join(raiz, "data", "companias.json"), JSON.stringify(inst["res.company"].map(c => ({ id: c.id, name: c.name }))));
  const db = new BaseDeDatos(":memory:"), cfg = { ODOO_SIMULADO: "sim.json", HACIENDA_MES: "2026-02" }, corridas = new Corridas({ db, cfg, raiz, raizProyecto: RAIZ });
  // la lista de enero (un DUA que todavía no tiene documento) y la de febrero
  const mal = hacienda.importarDuas({ db, companiaId: 1, texto: "dua;fecha\n005-2026-000077;31/13/2026", mes: "2026-01", quien: "victor" });
  assert.equal(mal.ok, true); assert.equal(mal.nuevos, 0); assert.equal(mal.errores.length, 1);
  const ene = hacienda.importarDuas({ db, companiaId: 1, texto: "dua;fecha;iva\n005-2026-000077;20/01/2026;2.600\n005-2026-000050;15/01/2026;9.000", mes: "2026-01", quien: "victor" });
  assert.deepEqual([ene.nuevos, ene.repetidos], [2, 0]);
  const feb = hacienda.importarDuas({ db, companiaId: 1, texto: "dua,fecha,iva\n005-2026-000123,2026-02-18,13000\n005-2026-000077,2026-01-20,", mes: "2026-02", quien: "victor" });
  assert.deepEqual([feb.nuevos, feb.repetidos], [1, 1], "el de enero no se duplica");
  await corridas.correr("hacienda");
  const row = db.declaraciones({ impuesto: "150" }).find(x => x.compania_id === 1), p = { ...row.paquete, juez: row.juez }, du = p.extra.duas;
  assert.deepEqual(du.respaldados.map(d => [d.dua, d.documento, d.iva, d.mesCredito]).sort(), [["005-2026-000077", "REI-003 DUA 005-2026-000077", 2600, "2026-01"], ["005-2026-000123", "REI-001", 13000, "2026-02"]]);
  assert.deepEqual(du.sinDua.map(d => [d.documento, d.iva]), [["REI-002", 6500]]);
  assert.deepEqual(du.pendientes.map(d => [d.dua, d.meses]), [["005-2026-000050", 1]], "el DUA de enero sin documento pasa al mes siguiente");
  assert.deepEqual(du.fechasDistintas.map(d => [d.documento, d.fechaDocumento, d.fechaContable]), [["REI-003 DUA 005-2026-000077", "2026-01-28", "2026-02-27"]]);
  assert.equal(du.rectificar.length, 0, "enero no tiene declaración presentada en la Oficina");
  const obs = p.juez.observaciones;
  assert.ok(obs.some(o => o.regla === "dua-sin-lista" && /REI-002/.test(o.texto)));
  assert.ok(obs.some(o => o.regla === "dua-pendiente" && o.nivel === "info" && /000050/.test(o.texto)));
  assert.ok(obs.some(o => o.regla === "dua-fecha" && /REI-003/.test(o.texto)));
  assert.ok(obs.some(o => o.regla === "dua-respaldado"));
  // en la Oficina quedó el libro: dos respaldados con su documento y uno pendiente
  const libro = hacienda.duasDe({ db, companiaId: 1 });
  assert.deepEqual(libro.map(d => [d.numero, d.estado, d.documento, d.mes_credito]).sort(), [["005-2026-000050", "pendiente", null, null], ["005-2026-000077", "respaldado", "REI-003 DUA 005-2026-000077", "2026-01"], ["005-2026-000123", "respaldado", "REI-001", "2026-02"]]);
  // cerrar el pendiente con nota: deja de salir
  db.cerrarDua(libro.find(d => d.numero === "005-2026-000050").id, "victor", "el cliente lo anuló");
  await corridas.correr("hacienda");
  const p2 = db.declaraciones({ impuesto: "150" }).find(x => x.compania_id === 1);
  assert.equal(p2.paquete.extra.duas.pendientes.length, 0);
  // un DUA cuyo documento aparece cuando el mes que toma el crédito ya se presentó: rectificar
  db.correr("INSERT INTO declaraciones (clave, impuesto, compania_id, compania, periodo, corrida_id, paquete, juez, estado, creado_en) VALUES (?,?,?,?,?,?,?,?,?,?)",
    "150|1|2026-01", "150", 1, "Ceiba", "2026-01", null, JSON.stringify({ casillas: [], totales: { favor: 0, pagar: 0 }, extra: {} }), JSON.stringify({ semaforo: "verde" }), "presentada", "2026-02-10T00:00:00Z");
  await corridas.correr("hacienda");
  const p3 = db.declaraciones({ impuesto: "150", periodo: "2026-02" }).find(x => x.compania_id === 1);
  assert.deepEqual(p3.paquete.extra.duas.rectificar.map(d => [d.dua, d.mesCredito]), [["005-2026-000077", "2026-01"]]);
  assert.ok(p3.juez.observaciones.some(o => o.regla === "dua-rectificar" && o.nivel === "critico")); assert.equal(p3.juez.semaforo, "rojo");
});

test("«Otros cargos» de la agencia aduanal (ficha): con la marca, el cargo sin impuesto de la factura electrónica de la agencia es el IVA del DUA y entra al 13 %; se cruza con la lista de DUA", async () => {
  const datos = instancia();
  const C1 = [1, "Ceiba"], AGENCIA = [22, "Logística del Pacífico"];
  datos["res.partner"].push({ id: 22, name: "Logística del Pacífico", vat: "3101000077" });
  datos["account.move"].push({ id: 95, company_id: C1, move_type: "in_invoice", state: "posted", date: "2026-02-18", invoice_date: "2026-02-18", partner_id: AGENCIA, name: "FE-95", ref: "", e_key: "50618022600310100007700100001010000000095100000001", amount_untaxed: 350000, reversed_entry_id: false });
  const ln = (id, extra) => ({ id, company_id: C1, move_id: [95, "FE-95"], move_type: "in_invoice", date: "2026-02-18", parent_state: "posted", tax_ids: [], tax_line_id: false, account_id: [600, "Gastos"], ...extra });
  datos["account.move.line"].push(
    ln(1950, { balance: 50000, tax_ids: [2], name: "Honorarios de agencia" }),
    ln(1951, { balance: 6500, tax_line_id: T13C, account_id: [210, "IVA por pagar"] }),
    ln(1952, { balance: 39000, name: "Otros cargos: impuestos DUA 005-2026-000777" }));
  const companias = [{ id: 1, name: "Ceiba" }];
  // sin la marca: el cargo queda como compra sin IVA sin clasificar (Error 32)
  const db1 = new BaseDeDatos(":memory:");
  hacienda.guardarFicha({ db: db1, companiaId: 1, datos: { agencias_aduanales: "3-101-000077" }, quien: "victor", companias });
  const sin = await agente.ejecutar({ odoo: new OdooSimulado(structuredClone(datos)), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, db: db1 });
  const p1 = sin.paquetes.find(x => x.impuesto === "150" && x.companiaId === 1);
  assert.equal(p1.extra.importacionesSinClave, null, "sin la marca no es importación");
  assert.ok(p1.extra.sinIvaSinClasificar.compras.some(e => e.nombre === "Logística del Pacífico" && e.base === 39000), "sin la marca el cargo se pide clasificar");
  // con la marca: el cargo es el IVA del DUA, crédito al 13 % con base deducida, y el documento se cruza con la lista
  const db = new BaseDeDatos(":memory:");
  const f = hacienda.guardarFicha({ db, companiaId: 1, datos: { agencias_aduanales: "3-101-000077", otros_cargos_agencia_iva: "si" }, quien: "victor", companias });
  assert.equal(f.ficha.particularidades.otrosCargosAgenciaIva, true);
  hacienda.importarDuas({ db, companiaId: 1, texto: "dua;fecha;iva\n005-2026-000777;10/02/2026;39.000", mes: "2026-02", quien: "victor" });
  const con = await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, db });
  const p = con.paquetes.find(x => x.impuesto === "150" && x.companiaId === 1), c = Object.fromEntries(p.casillas.map(x => [x.id, x.monto]));
  assert.equal(c.s13, 52000 + 6500 + 39000, "honorarios con IVA de Odoo + otros cargos como IVA del DUA");
  assert.equal(p.extra.importacionesSinClave.documentos, 1);
  assert.equal(p.extra.importacionesSinClave.otrosCargos, 39000);
  assert.equal(p.extra.importacionesSinClave.ivaEnCosto, 0, "no se pide reclasificar: la ficha ya dice qué es");
  assert.ok(!(p.extra.sinIvaSinClasificar?.compras || []).some(e => e.nombre === "Logística del Pacífico"), "ya no se pide clasificar");
  assert.deepEqual(p.extra.duas.respaldados.map(d => [d.dua, d.documento, d.iva]), [["005-2026-000777", "FE-95", 39000]], "el DUA de la lista queda respaldado por la factura de la agencia");
  const d = db.duas({ companiaId: 1 })[0];
  assert.equal(d.estado, "respaldado"); assert.equal(d.mes_credito, "2026-02");
  const obs = p.juez.observaciones;
  assert.ok(obs.some(o => o.regla === "otros-cargos-agencia" && /39.000/.test(o.texto)));
  assert.ok(!obs.some(o => o.regla === "dua-sin-lista"));
  // la marca se quita con «no»
  hacienda.guardarFicha({ db, companiaId: 1, datos: { otros_cargos_agencia_iva: "no" }, quien: "victor", companias });
  assert.equal(db.fichaIva(1).particularidades.otrosCargosAgenciaIva, null);
});

test("Ficha: una compañía excluida no se declara ni se lista; las particularidades se funden en vez de reemplazarse", async () => {
  const datos = instancia();
  const companias = [{ id: 1, name: "Ceiba" }, { id: 2, name: "Prueba 01/01/2000" }];
  const db = new BaseDeDatos(":memory:");
  // la pantalla manda solo notas: no debe borrar lo que el plugin guardó
  hacienda.guardarFicha({ db, companiaId: 1, datos: { agencias_aduanales: "3-101-000077", sin_iva: { proveedores: { "3101000001": "ex" } } }, quien: "victor", companias });
  hacienda.guardarFicha({ db, companiaId: 1, datos: { particularidades: { notas: "pago diferido" } }, quien: "pantalla", companias });
  const f1 = db.fichaIva(1).particularidades;
  assert.deepEqual(f1.agenciasAduanales, ["3101000077"]); assert.equal(f1.notas, "pago diferido"); assert.ok(f1.sinIva && f1.sinIva.proveedores);
  hacienda.guardarFicha({ db, companiaId: 1, datos: { particularidades: { notas: null } }, quien: "pantalla", companias });
  assert.equal(db.fichaIva(1).particularidades.notas, undefined, "null borra solo esa clave");
  assert.deepEqual(db.fichaIva(1).particularidades.agenciasAduanales, ["3101000077"]);
  // excluida
  const sin = await agente.ejecutar({ odoo: new OdooSimulado(structuredClone(datos)), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, db });
  assert.ok(sin.paquetes.some(p => p.companiaId === 1 && p.impuesto === "150"));
  const f = hacienda.guardarFicha({ db, companiaId: 1, datos: { excluida: "compañía de prueba" }, quien: "victor", companias });
  assert.equal(f.ficha.particularidades.excluida, "compañía de prueba");
  const con = await agente.ejecutar({ odoo: new OdooSimulado(structuredClone(datos)), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, db });
  assert.ok(!con.paquetes.some(p => p.companiaId === 1), "excluida: ni 150, ni 270, ni 102");
  assert.ok(!con.sinDeclaracion.some(x => x.companiaId === 1), "tampoco aparece como «sin declaración»");
  assert.deepEqual(con.excluidas.map(x => [x.companiaId, x.motivo]), [[1, "compañía de prueba"]]);
  assert.equal(con.totales.excluidas, 1);
  assert.ok(con.alertas.some(a => /excluida/.test(a.texto) && /compañía de prueba/.test(a.texto)));
  hacienda.guardarFicha({ db, companiaId: 1, datos: { excluida: "no" }, quien: "victor", companias });
  assert.ok(!db.fichaIva(1).particularidades.excluida);
  const otra = await agente.ejecutar({ odoo: new OdooSimulado(structuredClone(datos)), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, db });
  assert.ok(otra.paquetes.some(p => p.companiaId === 1 && p.impuesto === "150"), "vuelve a declararse");
});

test("Rectificativa con doble autorización: se prepara desde la presentada recalculando solo ese periodo y esa compañía; el plugin no la toca hasta que dos personas distintas la autorizan; queda ligada a la original con las dos versiones", async () => {
  const { db, corridas, raiz } = servicio();
  await corridas.correr("hacienda");
  const d = db.declaraciones({ impuesto: "150" })[0];
  assert.ok(db.decidirDeclaracion(d.id, "aprobada", "victor"));
  assert.ok(db.presentarDeclaracion(d.id, { numero: "1501234567" }, "victor"));
  const pagarOriginal = db.declaracion(d.id).paquete.totales.pagar;
  // una rectificativa solo nace de una presentada, con motivo
  assert.equal((await hacienda.rectificar({ db, corridas, id: d.id, motivo: "", quien: "victor" })).codigo, 400);
  // aparece una compra de febrero que no estaba cuando se presentó (Odoo cambió)
  const inst = JSON.parse(readFileSync(join(raiz, "sim.json"), "utf8"));
  inst["account.move"].push({ id: 500, company_id: [1, "Ceiba"], move_type: "in_invoice", state: "posted", date: "2026-02-27", invoice_date: "2026-02-27", partner_id: [10, "Proveedor Uno"], e_key: "50699", amount_untaxed: 200000, reversed_entry_id: false });
  inst["account.move.line"].push({ id: 5000, company_id: [1, "Ceiba"], move_id: [500, "M500"], move_type: "in_invoice", date: "2026-02-27", parent_state: "posted", tax_ids: [2], balance: 200000, tax_line_id: false, account_id: [600, "Gastos"] },
    { id: 5001, company_id: [1, "Ceiba"], move_id: [500, "M500"], move_type: "in_invoice", date: "2026-02-27", parent_state: "posted", tax_ids: [], balance: 26000, tax_line_id: [2, "IVA 13% compras"], account_id: [210, "IVA por pagar"] });
  writeFileSync(join(raiz, "sim.json"), JSON.stringify(inst));
  // el periodo de trabajo de la Oficina sigue siendo el mismo; la rectificativa recalcula febrero para Ceiba
  const r = await hacienda.rectificar({ db, corridas, id: d.id, motivo: "factura de compra que llegó tarde", quien: "victor" });
  assert.ok(r.ok, r.error); assert.equal(r.recalculada, true); assert.equal(r.sinCambios, false);
  const corrida = db.corrida(r.corridaId);
  assert.equal(corrida.totales.parcial, true, "la corrida fue parcial (un mes, una compañía)");
  const rect = db.declaracion(r.id);
  assert.equal(rect.tipo, "rectificativa"); assert.equal(rect.rectifica_id, d.id); assert.equal(rect.periodo, d.periodo); assert.equal(rect.estado, "preparada");
  assert.equal(rect.motivo, "factura de compra que llegó tarde");
  assert.equal(rect.paquete.extra.rectifica.numero, "1501234567", "guarda el acuse de la original");
  assert.equal(rect.paquete.extra.rectifica.totales.pagar, pagarOriginal, "y las cifras presentadas");
  assert.ok(rect.paquete.totales.pagar < pagarOriginal && rect.paquete.totales.compras === db.declaracion(d.id).paquete.totales.compras + 200000, "las nuevas traen la compra tardía y su crédito");
  assert.ok(rect.juez.observaciones.some(o => o.regla === "rectificativa" && /1501234567/.test(o.texto)));
  assert.equal(db.declaracion(d.id).estado, "presentada", "la original no se toca");
  assert.equal(db.declaracion(d.id).desactualizada, 0, "la diferencia ya tiene su rectificativa");
  assert.equal((await hacienda.rectificar({ db, corridas, id: d.id, motivo: "otra", quien: "victor" })).codigo, 409, "una sola rectificativa abierta por declaración");
  // sin las dos autorizaciones el plugin no la ve ni la puede cargar
  assert.equal(hacienda.cargable(rect), false);
  assert.equal(hacienda.registrarCarga({ db, id: rect.id, cuerpo: { campos: {}, borradorGuardado: false }, quien: "plugin" }).codigo, 409);
  assert.equal(hacienda.autorizar({ db, id: rect.id, quien: "plugin (David)", correo: null }).codigo, 403, "sin sesión personal no se autoriza");
  const a1 = hacienda.autorizar({ db, id: rect.id, quien: "Victor <victor@firma.test>", correo: "victor@firma.test", nota: "revisado el DUA" });
  assert.equal(a1.autorizada, false); assert.equal(a1.faltan, 1);
  assert.equal(hacienda.autorizar({ db, id: rect.id, quien: "Victor <victor@firma.test>", correo: "VICTOR@firma.test" }).codigo, 409, "la misma persona no cuenta dos veces");
  assert.equal(hacienda.cargable(db.declaracion(rect.id)), false);
  const a2 = hacienda.autorizar({ db, id: rect.id, quien: "Jessica <jessica@firma.test>", correo: "jessica@firma.test" });
  assert.equal(a2.autorizada, true);
  const lista = db.declaracion(rect.id);
  assert.equal(lista.autorizaciones.length, 2); assert.ok(hacienda.cargable(lista));
  const res = hacienda.resumen(lista);
  assert.equal(res.tipo, "rectificativa"); assert.equal(res.autorizada, true); assert.equal(res.rectifica.numero, "1501234567"); assert.equal(res.autorizaciones[0].quien, "Victor <victor@firma.test>");
  assert.equal(hacienda.autorizar({ db, id: rect.id, quien: "Otro <otro@firma.test>", correo: "otro@firma.test" }).codigo, 409, "ya no se autoriza más: pasa al ciclo normal");
  // el plugin la digita en el portal (no hay borrador en una rectificación) y la Oficina la compara
  const carga = hacienda.registrarCarga({ db, id: rect.id, cuerpo: { campos: Object.fromEntries(lista.paquete.casillas.map(c => [c.id, c.monto])), borradorGuardado: false, notas: "rectificativa digitada, sin guardar" }, quien: "plugin" });
  assert.equal(carga.ok, true); assert.equal(carga.diferencias.length, 0);
  assert.ok(db.decidirDeclaracion(rect.id, "aprobada", "victor"));
  assert.ok(db.presentarDeclaracion(rect.id, { numero: "1509999999" }, "victor"));
  // el saldo que arrastra el mes siguiente sale de la rectificativa, no de la original
  const ant = db.declaracionAnterior(1, "150", "2026-03");
  assert.equal(ant.periodo, "2026-02"); assert.equal(ant.favor, db.declaracion(rect.id).paquete.totales.favor);
  assert.deepEqual(db.rectificativasDe(d.id).map(x => [x.id, x.estado]), [[rect.id, "presentada"]]);
  // una corrida normal posterior no toca la rectificativa (su clave lleva sufijo)
  await corridas.correr("hacienda");
  assert.equal(db.declaracion(rect.id).estado, "presentada");
});

test("Corrida parcial de Hacienda: --mes y --empresa recalculan un periodo ya pasado sin mover el periodo de trabajo", async () => {
  const datos = instancia();
  datos["res.company"].push({ id: 2, name: "Otra", vat: "3101000002" });
  const r = await agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, args: ["--mes=2026-01", "--empresa=1"] });
  assert.equal(r.mes, "2026-01"); assert.equal(r.totales.parcial, true); assert.equal(r.totales.companias, 1);
  assert.ok(r.paquetes.every(p => p.companiaId === 1));
  assert.equal(r.paquetes.find(p => p.impuesto === "150").totales.ventas, 100000, "enero: solo la venta de enero");
  await assert.rejects(agente.ejecutar({ odoo: new OdooSimulado(instancia()), cfg: {}, log: () => {}, args: ["--mes=2026-13"] }), /AAAA-MM/);
  await assert.rejects(agente.ejecutar({ odoo: new OdooSimulado(instancia()), cfg: {}, log: () => {}, args: ["--empresa=99"] }), /No existe la compañía/);
});

test("Error 65 (log del 27-dic): el formulario de renta sale del tipo de contribuyente — 101 persona física, 102 sociedad, 103 persona pública por la ficha", async () => {
  const { formularioRenta, esRenta, FORMULARIOS, periodoDe } = await import("../src/lib/hacienda.js");
  // como en Odoo: por el tipo de identificación; la ficha manda; sin tipo, por el largo de la cédula
  assert.equal(formularioRenta({ tipoVat: "01" }).impuesto, "101"); assert.equal(formularioRenta({ tipoVat: "03" }).impuesto, "101"); assert.equal(formularioRenta({ tipoVat: "04" }).impuesto, "101");
  assert.equal(formularioRenta({ tipoVat: "02" }).impuesto, "102");
  assert.deepEqual([formularioRenta({ tipoVat: "02", ficha: "103" }).impuesto, formularioRenta({ tipoVat: "02", ficha: "103" }).origen], ["103", "ficha"]);
  assert.equal(formularioRenta({ cedula: "1-0111-0111" }).impuesto, "101"); assert.equal(formularioRenta({ cedula: "3-101-000001" }).impuesto, "102"); assert.equal(formularioRenta({ cedula: "155800012345" }).impuesto, "101");
  assert.deepEqual([formularioRenta({}).impuesto, formularioRenta({}).dudoso], ["102", true], "sin datos se supone sociedad y se avisa");
  assert.match(FORMULARIOS[101].nombre, /personas físicas \(formulario 101\)/); assert.match(FORMULARIOS[103].nombre, /personas públicas \(formulario 103\)/);
  assert.equal(periodoDe("101", "2026-02"), "2026"); assert.equal(esRenta("103"), true); assert.equal(esRenta("150"), false);

  // el agente: el contacto de la compañía es una cédula física → 101, no 102
  const datos = instancia();
  datos["res.company"][0].partner_id = [50, "Ceiba"];
  datos["res.partner"] = [...(datos["res.partner"] || []), { id: 50, name: "Ceiba", type_vat: "01", vat: "101110111" }];
  const db = new BaseDeDatos(":memory:"), companias = [{ id: 1, name: "Ceiba" }];
  const correr = async () => agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, db });
  const r = await correr();
  const p = r.paquetes.find(x => esRenta(x.impuesto));
  assert.equal(p.impuesto, "101"); assert.equal(p.formulario, FORMULARIOS[101].nombre); assert.match(p.extra.formularioMotivo, /persona física \(cédula física en Odoo\)/);
  assert.deepEqual([r.totales.declaraciones101, r.totales.declaraciones102, r.totales.declaraciones103], [1, 0, 0]);
  // a una persona física no se le aplica el 30 % de sociedades: el impuesto queda en cero y por validar hasta que el contador ponga la tarifa
  assert.deepEqual([p.totales.tarifa, p.totales.impuesto], [0, 0]);
  assert.equal(p.extra.porTramos, true, "desde el Error 70 (30-dic) el impuesto del 101 sale de la tabla de tramos del periodo; aquí la renta neta no llega al tramo gravado");
  assert.ok(p.juez.observaciones.some(o => o.regla === "tramos"));
  assert.equal(Object.fromEntries(p.casillas.map(x => [x.id, x.monto])).ing, 1200000, "las cifras son las mismas: cambia el formulario");
  db.sincronizarDeclaraciones(1, r.paquetes);
  const d101 = db.declaraciones({ impuesto: "101" })[0];
  db.correr("UPDATE declaraciones SET ajustes=? WHERE id=?", JSON.stringify({ tarifa: 15 }), d101.id);

  // persona pública: se fija en la ficha; la declaración preparada pasa al 103 con sus ajustes, sin duplicarse
  assert.match(hacienda.guardarFicha({ db, companiaId: 1, datos: { formulario_renta: "104" }, quien: "victor", companias }).error, /101 \(persona física\), 102 \(sociedad\), 103 \(persona pública\)/);
  hacienda.guardarFicha({ db, companiaId: 1, datos: { formulario_renta: "103" }, quien: "victor", companias });
  assert.equal(db.fichaIva(1).particularidades.formularioRenta, "103");
  const r2 = await correr();
  const p2 = r2.paquetes.find(x => esRenta(x.impuesto));
  assert.deepEqual([p2.impuesto, p2.extra.formularioOrigen, p2.totales.tarifa], ["103", "ficha", 15], "la tarifa que puso el contador sigue valiendo");
  db.sincronizarDeclaraciones(2, r2.paquetes);
  const rentas = db.declaraciones({}).filter(d => esRenta(d.impuesto));
  assert.deepEqual(rentas.map(d => [d.id, d.impuesto, d.clave]), [[d101.id, "103", "103|1|2026"]], "una sola, la misma, en el formulario nuevo");
  assert.ok(db.auditoria().some(a => a.accion === "cambiar-formulario" && a.detalle.de === "101" && a.detalle.a === "103"));
  // vacío en la ficha: vuelve a lo automático
  hacienda.guardarFicha({ db, companiaId: 1, datos: { formulario_renta: "" }, quien: "victor", companias });
  assert.equal((await correr()).paquetes.find(x => esRenta(x.impuesto)).impuesto, "101");
});

test("Errores 70, 73, 74 y 75 (log del 30-dic): 101 por tramos y sin aprobar con el impuesto pendiente; renta con corte al mes y con el ejercicio fiscal de la compañía; aviso de quién quedó sin renta", async () => {
  const { impuestoPorTramos, ejercicioFiscal, paqueteRenta, juezDeReglas: juez } = await import("../src/lib/hacienda.js");
  const { readFileSync: leer } = await import("node:fs");
  const tabla = JSON.parse(leer(join(RAIZ, "data", "referencia", "renta-tramos.json"), "utf8")).periodos["2026"];
  // Error 70: la tabla de tramos 2026 de personas físicas, aplicada tramo por tramo
  assert.deepEqual(tabla.fisicas.map(t => [t.hasta, t.tarifa]), [[6244000, 0], [8329000, 10], [10414000, 15], [20872000, 20], [null, 25]]);
  assert.equal(impuestoPorTramos(6000000, tabla.fisicas).impuesto, 0, "bajo el tramo exento");
  assert.equal(impuestoPorTramos(9000000, tabla.fisicas).impuesto, 208500 + 100650, "10 % de 2 085 000 + 15 % de 671 000");
  assert.equal(impuestoPorTramos(25000000, tabla.fisicas).impuesto, 208500 + 312750 + 2091600 + 1032000, "hasta el 25 % sobre el exceso de 20 872 000");
  assert.equal(impuestoPorTramos(-5, tabla.fisicas).impuesto, 0);
  const saldos = [{ tipo: "income", cuentaId: 1, cuenta: "Honorarios", monto: 12000000 }, { tipo: "expense", cuentaId: 2, cuenta: "Gastos", monto: 3000000 }];
  const con = paqueteRenta({ impuesto: "101", compania: "Persona", companiaId: 7, periodo: "2026", saldos, extra: { tramos: tabla.fisicas, tramosPeriodo: "2026", tramosFuente: tabla.fuente, creditos: 20520 } });
  assert.deepEqual([con.totales.renta, con.totales.impuesto, con.extra.porTramos, con.extra.tarifaPendiente], [9000000, 309150 - 20520, true, undefined], "calculado solo, menos los créditos fiscales que puso el contador");
  assert.match(con.casillas.find(c => c.id === "tar").nota, /Decreto Ejecutivo 45333-H/);
  const sin = paqueteRenta({ impuesto: "101", compania: "Persona", companiaId: 7, periodo: "2031", saldos, extra: { tramos: null, tramosPeriodo: "2031" } });
  assert.deepEqual([sin.totales.impuesto, sin.extra.tarifaPendiente], [0, true], "sin tabla del periodo no se supone: queda pendiente");
  assert.equal(juez(sin).semaforo, "rojo"); assert.ok(juez(sin).observaciones.some(o => o.regla === "tarifa" && /pendiente \(no es cero\)/.test(o.texto)));
  assert.equal(paqueteRenta({ impuesto: "101", compania: "P", companiaId: 7, periodo: "2031", saldos, extra: { tarifa: 10 } }).totales.impuesto, 900000, "la tarifa que fija el contador manda");
  assert.equal(paqueteRenta({ impuesto: "103", compania: "P", companiaId: 7, periodo: "2026", saldos, extra: { tarifa: 0 } }).extra.tarifaPendiente, undefined, "una pública no sujeta se declara con tarifa 0 puesta a propósito");
  assert.equal(paqueteRenta({ impuesto: "102", compania: "S", companiaId: 7, periodo: "2026", saldos, extra: {} }).totales.impuesto, 2700000, "la sociedad sigue al 30 %");

  // Error 75: ejercicio fiscal
  assert.deepEqual(ejercicioFiscal("2026-09", 12), { desde: "2026-01-01", hasta: "2026-09-30", periodo: "2026", cierra: "2026-12", mesCierre: 12, parcial: true });
  assert.deepEqual(ejercicioFiscal("2026-09", 9), { desde: "2025-10-01", hasta: "2026-09-30", periodo: "2026", cierra: "2026-09", mesCierre: 9, parcial: false });
  assert.deepEqual([ejercicioFiscal("2026-11", 9).desde, ejercicioFiscal("2026-11", 9).periodo, ejercicioFiscal("2026-02", 12).hasta], ["2026-10-01", "2027", "2026-02-28"]);

  // El agente: corte al mes (73), ejercicio de la compañía (75) y quién queda sin renta (74)
  const datos = instancia();
  const ingreso = datos["account.move.line"].find(l => /^4-01/.test(l.account_id[1]) && l.date.startsWith("2026-02") && l.balance < 0);
  datos["account.move.line"].push({ ...ingreso, id: 88001, date: "2026-03-20", balance: -5000000 },      // después del corte: no entra
    { ...ingreso, id: 88002, date: "2025-11-15", balance: -700000 });                                    // del año anterior: entra solo si el ejercicio empieza en octubre
  datos["res.company"].push({ id: 2, name: "Solo Balance", vat: "3101000002" }, { id: 3, name: "En Borrador", vat: "3101000003" });
  datos["account.move.line"].push({ ...ingreso, id: 88003, company_id: [2, "Solo Balance"], account_id: [210, "2-01 IVA por pagar"], balance: -1000, tax_ids: [], tax_line_id: false },
    { ...ingreso, id: 88004, company_id: [3, "En Borrador"], parent_state: "draft", balance: -9000 }, { ...ingreso, id: 88005, company_id: [3, "En Borrador"], account_id: [210, "2-01 IVA por pagar"], balance: -1, tax_ids: [], tax_line_id: false });
  const db = new BaseDeDatos(":memory:"), companias = [{ id: 1, name: "Ceiba" }];
  const correr = async () => agente.ejecutar({ odoo: new OdooSimulado(datos), cfg: { HACIENDA_MES: "2026-02" }, log: () => {}, db });
  const r = await correr(), renta = x => x.paquetes.find(p => /^10[123]$/.test(p.impuesto) && p.companiaId === 1), ing = p => p.casillas.find(c => c.id === "ing").monto;
  assert.equal(ing(renta(r)), 1200000, "Error 73: solo hasta el último día de febrero; los 5 000 000 de marzo no entran");
  assert.deepEqual([renta(r).periodo, renta(r).extra.ejercicio.desde, renta(r).extra.ejercicio.hasta, renta(r).extra.parcial], ["2026", "2026-01-01", "2026-02-28", true]);
  assert.deepEqual(r.sinRenta.map(x => [x.compania, /en borrador/.test(x.motivo), /ninguno en cuentas de ingresos/.test(x.motivo)]), [["Solo Balance", false, true], ["En Borrador", true, false]], "Error 74: se dice quién quedó sin renta y por qué");
  assert.ok(r.alertas.some(a => a.nivel === "alto" && /se quedaron sin declaración de renta/.test(a.texto)));
  // cierre en febrero fijado en la ficha: el ejercicio va de marzo a febrero y trae lo de noviembre
  assert.match(hacienda.guardarFicha({ db, companiaId: 1, datos: { cierre_fiscal: "13" }, quien: "v", companias }).error, /de 1 a 12/);
  hacienda.guardarFicha({ db, companiaId: 1, datos: { cierre_fiscal: "2" }, quien: "victor", companias });
  const r2 = await correr();
  assert.equal(ing(renta(r2)), 1900000, "Error 75: con cierre en febrero suma desde marzo del año anterior");
  assert.deepEqual([renta(r2).extra.ejercicio.desde, renta(r2).extra.ejercicio.origen, renta(r2).extra.parcial], ["2025-03-01", "ficha del cliente", false]);
  assert.ok(renta(r2).juez.observaciones.some(o => o.regla === "ejercicio"));
});

test("Errores 70, 82 y 85 (log del 30-dic): una renta con el impuesto pendiente no se aprueba ni en rojo con nota; la 270 es informativa; la hora sale en hora de Costa Rica", async () => {
  const { paqueteRenta, juezDeReglas: juez } = await import("../src/lib/hacienda.js");
  const { horaLocal } = await import("../src/lib/meses.js");
  const db = new BaseDeDatos(":memory:");
  const saldos = [{ tipo: "income", cuentaId: 1, cuenta: "Honorarios", monto: 12000000 }];
  const pend = paqueteRenta({ impuesto: "101", compania: "Persona", companiaId: 7, periodo: "2031", saldos, extra: { tramos: null, tramosPeriodo: "2031" } }); pend.fuentes = saldos; pend.juez = juez(pend);
  db.sincronizarDeclaraciones(1, [pend]);
  const d = db.declaraciones({ impuesto: "101" })[0];
  assert.match(hacienda.motivoNoAprobar(d), /el impuesto de este formulario 101 está pendiente/);
  assert.match(hacienda.resumen(d).noAprobar, /pendiente/);
  // con la tarifa puesta en Ajustes deja de estar pendiente (y no cae en el 30 % de sociedades)
  const r = hacienda.ajustar({ db, id: d.id, ajustes: { tarifa: "10" }, quien: "victor" });
  assert.equal(r.paquete.totales.impuesto, 1200000); assert.equal(hacienda.motivoNoAprobar(db.declaracion(d.id)), null);
  const r0 = hacienda.ajustar({ db, id: d.id, ajustes: { tarifa: "", pagosParciales: "5" }, quien: "victor" });
  assert.deepEqual([r0.paquete.extra.tarifaPendiente, r0.paquete.totales.impuesto], [true, 0], "quitar la tarifa la deja pendiente otra vez: nunca supone 30 %");
  // Error 82
  assert.equal(hacienda.resumen({ id: 1, impuesto: "270", compania: "x", compania_id: 1, periodo: "2026-09", estado: "preparada", paquete: { totales: { total: 5 }, extra: {} } }).informativa, true);
  // Error 85: 2026-12-30T18:23 en hora universal son las 12:23 en Costa Rica
  assert.equal(horaLocal("2026-12-30T18:23:34.000Z"), "2026-12-30 12:23");
  assert.match(hacienda.flujo([{ impuesto: "150", estado: "preparada", paquete: { totales: {} }, juez: {} }], { ultimaCorrida: "2026-12-30T18:23:34.000Z" })[0].detalle, /última corrida 2026-12-30 12:23 \(hora de Costa Rica\)/);
});
