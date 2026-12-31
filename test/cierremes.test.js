// Cierre de mes por cliente: junta las últimas corridas y la cola; pendientes, dar por bueno,
// cerrar solo sin pendientes, reabrir con motivo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BaseDeDatos } from "../src/servicio/db.js";
import { lista, ITEMS } from "../src/servicio/cierreMes.js";

const MES = "2026-02";
const CIAS = [{ id: 1, name: "Ceiba" }, { id: 2, name: "Lirio" }];
const corrida = (db, agente, resultado) => { const id = db.abrirCorrida(agente); db.cerrarCorrida(id, resultado); };

function base() {
  const db = new BaseDeDatos(":memory:");
  corrida(db, "recepcion", { totales: {} });
  corrida(db, "diagnostico", { causas: [{ id: "periodo-fiscal", pendientes: [{ compania: "Ceiba", detalle: "mes 2026-01", correos: 4 }], companias: [] }] });
  corrida(db, "recurrentes", { mes: MES, faltantes: [{ companiaId: 1, proveedor: "CNFL" }] });
  corrida(db, "documentos", { notas: [] });
  corrida(db, "bancos", { cuentas: [{ companiaId: 1, diario: "BNCR", estado: "atrasada", ultimaConciliada: "2025-12" }, { companiaId: 2, diario: "BAC", estado: "al-dia" }] });
  corrida(db, "cierre", { mes: MES, cuentas: [{ companiaId: 1, cuenta: "A pagar CCSS", estado: "arrastra", arrastre: 300000 }, { companiaId: 2, cuenta: "Créditos IVA", estado: "arrastra", arrastre: 5000, saldoAFavor: true }],
    iva: [{ companiaId: 2, malUbicado: 0, neto: 93000, resultado: "a pagar" }] });
  corrida(db, "estados", { mes: MES, companias: [{ companiaId: 1, borradores: 2, balance: { diferencia: 0 }, resultadosAnio: { utilidad: 10 } }, { companiaId: 2, borradores: 0, balance: { diferencia: 0 }, resultadosAnio: { utilidad: 5 } }],
    cajasNegativas: [], ladoContrario: [] });
  corrida(db, "cambiario", { mes: MES, companias: [{ companiaId: 2, ajustes: 1, neto: 65000 }] });
  // Controles B3: Ceiba sin candado, con un asiento tardío de enero y salarios con saldo; Lirio bloqueada al cierre y limpia
  corrida(db, "controles", { mes: MES, candados: [{ companiaId: 1, candado: null, alCerrar: "2026-02-28", estado: "sin-candado" }, { companiaId: 2, candado: "2026-02-28", alCerrar: "2026-02-28", estado: "al-dia" }],
    retroactivos: [{ companiaId: 1, mes: "2026-01", asientos: 3 }], salarios: [{ companiaId: 1, cuenta: "Salarios por pagar", saldo: 450000 }], variaciones: [{ companiaId: 1, cuenta: "Electricidad", variacionPct: 62 }], sinContacto: [{ companiaId: 1, lineas: 2, monto: 1000 }] });
  // Hacienda: Ceiba con el IVA preparado; Lirio ya presentado
  const paq = (cia, nombre, pagar) => ({ impuesto: "150", compania: nombre, companiaId: cia, periodo: MES, casillas: [], totales: { pagar, favor: 0 }, extra: {}, juez: { semaforo: "verde", observaciones: [] } });
  db.sincronizarDeclaraciones(null, [paq(1, "Ceiba", 120000), paq(2, "Lirio", 93000)]);
  const lir = db.declaraciones({ companiaId: 2 })[0]; db.decidirDeclaracion(lir.id, "aprobada", "victor"); db.presentarDeclaracion(lir.id, { numero: "1" }, "victor");
  return db;
}

test("Cierre de mes: qué falta por compañía, con lo que dicen los agentes y la cola", () => {
  const db = base();
  // Lirio: el asiento de diferencial está creado en Odoo
  const a = db.proponerAsiento({ clave: `cambiario|2|${MES}`, origen: "cambiario", companiaId: 2, compania: "Lirio", fecha: "2026-02-28", diarioId: 7, mes: MES,
    lineas: [{ cuentaId: 1, debito: 65000, credito: 0 }, { cuentaId: 2, debito: 0, credito: 65000 }] }, "agente:cambiario");
  db.decidirAsiento(a.id, "aprobada", "victor"); db.marcarAsiento(a.id, "aplicada", { moveId: 55, moveName: "MISC/55" });

  const l = lista(db, { mes: MES, companias: CIAS });
  const ceiba = l.companias.find(c => c.compania === "Ceiba"), lirio = l.companias.find(c => c.compania === "Lirio");
  const it = (f, id) => f.items.find(i => i.id === id);
  assert.equal(ceiba.items.length, ITEMS.length);
  assert.equal(it(ceiba, "periodos").estado, "pendiente");
  assert.match(it(ceiba, "periodos").detalle, /mes 2026-01/);
  assert.equal(it(ceiba, "recurrentes").estado, "pendiente");
  assert.equal(it(ceiba, "bancos").estado, "pendiente");
  assert.match(it(ceiba, "puente").detalle, /A pagar CCSS: ₡300/);
  assert.equal(it(ceiba, "borradores").estado, "pendiente");
  assert.equal(it(ceiba, "hacienda").estado, "pendiente");
  assert.match(it(ceiba, "hacienda").detalle, /120.000 a pagar/);
  assert.equal(it(lirio, "hacienda").estado, "ok");
  assert.equal(it(ceiba, "cambiario").estado, "na");
  assert.equal(it(ceiba, "diferidos").estado, "na", "sin diferidos registrados");
  assert.equal(ceiba.estado, "abierto");

  assert.equal(it(lirio, "puente").estado, "ok", "el crédito fiscal a favor no frena el cierre");
  assert.equal(it(lirio, "cambiario").estado, "ok");
  assert.match(it(lirio, "cambiario").detalle, /MISC\/55/);
  assert.equal(it(lirio, "iva").estado, "ok");
  // controles de la firma (B3)
  assert.equal(it(ceiba, "candado").estado, "pendiente"); assert.match(it(ceiba, "candado").detalle, /Sin fecha de bloqueo.*2026-02-28/);
  assert.equal(it(ceiba, "retroactivo").estado, "pendiente"); assert.match(it(ceiba, "retroactivo").detalle, /3 asientos tardíos en 2026-01/);
  assert.equal(it(ceiba, "salarios").estado, "pendiente"); assert.match(it(ceiba, "salarios").detalle, /450.000/);
  assert.equal(it(ceiba, "variacion").estado, "pendiente"); assert.match(it(ceiba, "variacion").detalle, /Electricidad \(\+62 %\)/);
  assert.match(it(ceiba, "estados").detalle, /2 cobros o pagos sin contacto/);
  assert.equal(it(lirio, "candado").estado, "ok"); assert.equal(it(lirio, "retroactivo").estado, "ok"); assert.equal(it(lirio, "salarios").estado, "ok"); assert.equal(it(lirio, "variacion").estado, "ok");
  assert.equal(lirio.pendientes, 0);
  assert.equal(lirio.estado, "listo");
  assert.equal(l.companias[0].compania, "Ceiba", "las abiertas primero");

  // sin corrida del mes: «sin datos» (cuenta como pendiente)
  const marzo = lista(db, { mes: "2026-03", companias: CIAS }).companias.find(c => c.compania === "Lirio");
  assert.equal(marzo.items.find(i => i.id === "puente").estado, "sin-datos");
});

test("Dar por bueno, cerrar solo sin pendientes, la foto queda y reabrir pide motivo", () => {
  const db = base();
  const pendientes = () => lista(db, { mes: MES, companias: CIAS, companiaId: 1 }).companias[0];
  let p = pendientes();
  for (const i of p.items.filter(i => i.estado === "pendiente")) db.revisarItemCierre(1, "Ceiba", MES, i.id, "victor", `visto: ${i.id}`);
  p = pendientes();
  assert.equal(p.pendientes, 0);
  assert.equal(p.items.find(i => i.id === "bancos").estado, "revisado");
  assert.equal(p.items.find(i => i.id === "bancos").revisado.nota, "visto: bancos");
  assert.equal(db.cerrarMes(1, "Ceiba", MES, "victor", "ok", p.items), true);
  assert.equal(lista(db, { mes: MES, companias: CIAS, companiaId: 1 }).companias[0].estado, "cerrado");
  assert.equal(db.cierreMes(1, MES).foto.length, ITEMS.length);
  assert.equal(db.revisarItemCierre(1, "Ceiba", MES, "iva", "victor", "x"), false, "cerrado no se toca");
  assert.equal(db.reabrirMes(1, MES, "victor", "llegó la factura de la CNFL"), true);
  assert.equal(lista(db, { mes: MES, companias: CIAS, companiaId: 1 }).companias[0].estado, "listo");
});

test("Cierre con proporción: el IVA del mes aplica el factor de crédito de la ficha o de la declaración", () => {
  // Compañía con ventas exentas: IVA cobrado ₡100.000, IVA pagado ₡130.000. Al 100 % saldría ₡30.000 a favor;
  // con factor 60 % el portal acredita ₡78.000 y la compañía paga ₡22.000.
  const db = new BaseDeDatos(":memory:");
  corrida(db, "cierre", { mes: MES, cuentas: [], iva: [
    { companiaId: 1, debito: 100000, credito: 130000, malUbicado: 0, neto: -30000, resultado: "a favor" },
    { companiaId: 2, debito: 100000, credito: 130000, malUbicado: 0, neto: -30000, resultado: "a favor" }] });
  // Lirio no tiene ficha, pero Hacienda ya preparó su declaración del mes con factor 50 %
  db.sincronizarDeclaraciones(null, [{ impuesto: "150", compania: "Lirio", companiaId: 2, periodo: MES, casillas: [], totales: { pagar: 0, favor: 0, proporcion: 50 }, extra: {}, juez: { semaforo: "verde", observaciones: [] } }]);
  const iva = nombre => lista(db, { mes: MES, companias: CIAS }).companias.find(c => c.compania === nombre).items.find(i => i.id === "iva");
  // Sin factor en ningún lado: queda como antes, pero lo dice
  assert.equal(iva("Ceiba").estado, "ok");
  assert.match(iva("Ceiba").detalle, /A favor ₡30.000.*Supone el 100 %/);
  // Factor en la ficha
  db.guardarFichaIva(1, { compania: "Ceiba", factor: 60, factor_anio: "2025" }, "victor");
  assert.match(iva("Ceiba").detalle, /A pagar ₡22.000 \(crédito al 60 %: ₡78.000 acreditable, ₡52.000 a gasto para utilidades; factor de la ficha \(2025\)\)/);
  // Sin ficha, el de la declaración del mes
  assert.match(iva("Lirio").detalle, /A pagar ₡35.000 \(crédito al 50 %.*declaración del mes\)/);
});

test("Error 67 (log del 30-dic): el IVA del Cierre se compara con el 150 preparado; si no calzan queda pendiente con los dos montos, la diferencia, el IVA sin comprobante y el aviso de fechas distintas", () => {
  const db = new BaseDeDatos(":memory:");
  corrida(db, "cierre", { mes: MES, cuentas: [], iva: [{ companiaId: 1, malUbicado: 0, debito: 500000, credito: 200000, neto: 300000 }, { companiaId: 2, malUbicado: 0, debito: 90000, credito: 10000, neto: 80000 }] });
  const hz = db.abrirCorrida("hacienda"); db.cerrarCorrida(hz, { totales: {} });
  const paq = (cia, nombre, determinado, extra = {}) => ({ impuesto: "150", compania: nombre, companiaId: cia, periodo: MES, casillas: [], totales: { determinado, pagar: Math.max(0, determinado), favor: Math.max(0, -determinado), proporcion: 100 }, extra, juez: { semaforo: "verde", observaciones: [] } });
  db.sincronizarDeclaraciones(hz, [paq(1, "Ceiba", 350000, { comprasSinComprobante: { documentos: 2, base: 384615, impuesto: 50000 } }), paq(2, "Lirio", 80400)]);
  // el Cierre se corrió días antes que Hacienda
  db.correr("UPDATE corridas SET inicio='2026-03-02T15:00:00.000Z', fin='2026-03-02T15:01:00.000Z' WHERE agente='cierre'");
  db.correr("UPDATE corridas SET inicio='2026-03-09T15:00:00.000Z', fin='2026-03-09T15:01:00.000Z' WHERE agente='hacienda'");
  const l = lista(db, { mes: MES, companias: CIAS });
  const iva = n => l.companias.find(c => c.compania === n).items.find(i => i.id === "iva");
  assert.equal(iva("Ceiba").estado, "pendiente", "antes salía con ✓");
  assert.match(iva("Ceiba").detalle, /no calza con el 150 preparado: Cierre a pagar ₡300\D000, declaración a pagar ₡350\D000, diferencia ₡50\D000/);
  assert.match(iva("Ceiba").detalle, /₡50\D000 es IVA de compras sin comprobante electrónico/);
  assert.match(iva("Ceiba").detalle, /fechas distintas \(Cierre del 2026-03-02, declaración del 2026-03-09\)/);
  assert.equal(iva("Lirio").estado, "ok", "₡400 de diferencia cabe en la tolerancia");
  assert.match(iva("Lirio").detalle, /Calza con el 150 preparado/);
});
