import { test } from "node:test";
import assert from "node:assert/strict";
import { prepararPaquete, clasificarCuenta, periodosDe, RUBROS } from "../src/lib/eeff.js";

import { CUENTAS, insumos } from "./simulado/eeff.js";

test("Periodos: un corte intermedio compara contra el cierre anual anterior; uno anual contra el año anterior", () => {
  const i = periodosDe("2026-09"); assert.equal(i.comparativo, "2025-12"); assert.equal(i.inicioComparativo, "2024-12"); assert.equal(i.actual.desde, "2026-01-01"); assert.equal(i.actual.hasta, "2026-10-01"); assert.ok(i.intermedio);
  const a = periodosDe("2025-12"); assert.equal(a.comparativo, "2024-12"); assert.equal(a.anterior.etiqueta, "Año 2024"); assert.ok(!a.intermedio);
  assert.throws(() => periodosDe("2026-13"), /AAAA-MM/); assert.throws(() => periodosDe("2026-09", "2026-10"), /anterior al corte/);
});

test("Clasificación: el tipo de Odoo manda, el nombre afina y la ficha gana", () => {
  assert.equal(clasificarCuenta({ nombre: "Inventario de repuestos", tipo: "asset_current" }).rubro, "inventarios");
  assert.equal(clasificarCuenta({ nombre: "Depreciación acumulada edificios", tipo: "asset_fixed" }).rubro, "depreciacionAcumulada");
  assert.equal(clasificarCuenta({ nombre: "Préstamo BAC largo plazo", tipo: "liability_non_current" }).rubro, "obligacionesNoCorrientes");
  assert.equal(clasificarCuenta({ nombre: "Aguinaldo por pagar", tipo: "liability_current" }).rubro, "beneficiosEmpleados");
  assert.equal(clasificarCuenta({ nombre: "Diferencial cambiario", tipo: "expense" }).rubro, "diferencialCambiario");
  assert.equal(clasificarCuenta({ codigo: "1.01.04", nombre: "Cualquiera", tipo: "asset_current" }, { rubros: { "1.01.04": "otrasCxc" } }).rubro, "otrasCxc");
  assert.equal(clasificarCuenta({ codigo: "2.01.05.001", nombre: "x", tipo: "liability_current" }, { rubros: { "2.01.05*": "provisiones" } }).rubro, "provisiones");
  assert.equal(clasificarCuenta({ nombre: "Lo que sea", tipo: "off_balance" }).rubro, null);
  assert.ok(RUBROS.every(r => r.id && r.nombre && r.estado && r.seccion));
});

test("Paquete NIIF: base maestra única, cuatro estados comparativos, notas por rubro y los diez controles en ₡0, con cierre anual en Odoo de por medio", () => {
  const ficha = { nombre_legal: "Comercial Ejemplo S.A.", cedula: "3-101-000000", actividad: "comercio al por menor", domicilio: "San José", fecha_autorizacion: "15 de octubre de 2026", contingencias: "No hay litigios en curso.", hechos_posteriores: "No se identificaron hechos posteriores que requieran ajuste o revelación." };
  const paq = prepararPaquete({ compania: "Comercial Ejemplo", companiaId: 1, corte: "2026-09", ficha, ...insumos("2026-09") });
  const { esf, eri, ecp, efe } = paq.estados;
  // balance de comprobación cuadrado y sin ajustes de redondeo (los montos son enteros)
  assert.equal(paq.base.ajustesRedondeo.length, 0);
  assert.ok(!paq.base.observaciones.some(o => o.nivel === "critico"), JSON.stringify(paq.base.observaciones));
  // ERI 2026 (ene–set): ventas 8M − costo 4M − depreciación 450k; ERI 2025: 12M − 6.5M − 1.5M − 600k − 400k, sin el asiento de cierre
  assert.equal(eri.actual.ingresos, 8000000); assert.equal(eri.actual.utilidadNeta, 3550000);
  assert.equal(eri.anterior.ingresos, 12000000); assert.equal(eri.anterior.utilidadNeta, 3000000); assert.equal(eri.anterior.impuesto, 400000);
  // ESF: activo = pasivo + patrimonio en los dos cortes; el resultado de 2024 cerrado y el de 2025 sin cerrar quedan en resultados acumulados
  assert.equal(esf.actual.diferencia, 0); assert.equal(esf.anterior.diferencia, 0);
  const pat = esf.secciones.find(s => s.id === "patrimonio").lineas;
  assert.equal(pat.find(l => l.rubro === "resultadosAcumulados").actual, 1900000 - 500000 + 3000000, "acumuladas: 2024 trasladado − dividendos + 2025 sin cerrar");
  assert.equal(pat.find(l => l.rubro === "resultadosAcumulados").anterior, 1900000 - 500000);
  assert.equal(pat.find(l => l.rubro === "resultadoDelPeriodo").actual, 3550000);
  // PPE neto y cuadro de movimientos
  const ppeAct = paq.ppe.periodos[1];
  assert.equal(ppeAct.inicial, 6000000 - 1200000); assert.equal(ppeAct.adiciones, 1500000); assert.equal(ppeAct.depreciacion, 450000); assert.equal(ppeAct.final, 7500000 - 1650000);
  // préstamos: 2025 abono de 1M; 2026 nuevo de 1.5M
  assert.deepEqual(paq.prestamos.periodos.map(p => [p.inicial, p.nuevos, p.pagos, p.final]), [[6000000, 0, 1000000, 5000000], [5000000, 1500000, 0, 6500000]]);
  // EFE: inicial + variación = final y sin partidas sin clasificar
  for (const p of efe.periodos) { assert.equal(p.efectivoInicial + p.variacionNeta, p.efectivoFinal); assert.equal(p.otrasPartidas, 0); }
  assert.equal(efe.periodos[1].efectivoFinal, 10000000 - 300000 + 7000000 - 8000000 + 11000000 - 1000000 - 500000 + 6000000);
  assert.ok(efe.periodos[0].financiamiento.some(l => l.rubro === "resultadosAcumulados" && l.monto === -500000), "los dividendos salen en financiamiento");
  // ECP: traslado del resultado anterior sin crear patrimonio; final = ESF
  const ecpAct = ecp.periodos[1];
  assert.equal(ecpAct.total.traslado, 0); assert.equal(ecpAct.total.final, esf.actual.patrimonio); assert.equal(ecpAct.total.inicial, esf.anterior.patrimonio);
  // notas: numeradas corridas, cada rubro con saldo tiene nota y la nota suma lo mismo
  assert.deepEqual(paq.notas.notas.map(n => n.numero), paq.notas.notas.map((_, i) => i + 1));
  assert.ok(esf.secciones.flatMap(s => s.lineas).filter(l => l.rubro !== "resultadoDelPeriodo").every(l => l.nota));
  assert.ok(paq.notas.notas[2].texto.some(t => /NIIF 15/.test(t)) && paq.notas.notas[2].texto.some(t => /NIC 16/.test(t) && /50 años/.test(t)));
  // controles 1–10 en ₡0 y checklist sin ERROR
  for (const c of paq.controles.controles) assert.equal(c.estado, "OK", `control ${c.numero} ${c.nombre}: ${JSON.stringify(c.pruebas.filter(p => p.diferencia))}`);
  assert.ok(paq.controles.definitivo);
  assert.ok(paq.controles.checklist.some(c => c.control === "Cumplimiento NIIF" && c.estado === "PENDIENTE"), "faltan textos de la administración (capital, conciliación fiscal)");
  assert.ok(paq.controles.pendientes.includes("conciliación fiscal"));
});

test("Datos fuente con problemas: balance descuadrado y cuenta sin rubro se marcan como críticos y el control 1 falla", () => {
  const ins = insumos("2026-09");
  ins.cuentas = [...CUENTAS, { id: 99, codigo: "9.99", nombre: "Orden", tipo: "off_balance" }];
  ins.saldos.corte.set(99, 123456);   // un saldo fuera del balance: el corte ya no suma cero
  const paq = prepararPaquete({ compania: "X", companiaId: 1, corte: "2026-09", ...ins });
  assert.ok(paq.base.observaciones.some(o => o.nivel === "critico" && /no suma cero/.test(o.texto)));
  assert.ok(paq.base.observaciones.some(o => /no entra en ningún rubro/.test(o.texto)));
  assert.equal(paq.controles.controles[0].estado, "ERROR");
  assert.equal(paq.controles.definitivo, false);
});

test("Redondeo: con centavos, la base maestra queda en colones enteros, el residuo va a la cuenta menos material y los controles siguen en ₡0", () => {
  const ins = insumos("2026-09");
  // céntimos repartidos: 0.4 + 0.4 + 0.2 = 1 → redondeados por separado dan 0, 0, 0 (residuo 1)
  const sumar = (mapa, id, v) => { const m = mapa.get(id); if (typeof m === "number") mapa.set(id, m + v); else mapa.set(id, { ...m, debit: (m?.debit || 0) + Math.max(v, 0), credit: (m?.credit || 0) + Math.max(-v, 0), trasladoDebit: m?.trasladoDebit || 0, trasladoCredit: m?.trasladoCredit || 0 }); };
  sumar(ins.saldos.corte, 1, 0.4); sumar(ins.saldos.corte, 2, 0.4); sumar(ins.saldos.corte, 7, -0.8);
  sumar(ins.movimientos.actual, 1, 0.4); sumar(ins.movimientos.actual, 2, 0.4); sumar(ins.movimientos.actual, 7, -0.8);
  const paq = prepararPaquete({ compania: "X", companiaId: 1, corte: "2026-09", ...ins });
  assert.ok(paq.base.filas.every(f => Number.isInteger(f.saldoCorte) && Number.isInteger(f.montoActual)));
  assert.ok(paq.base.ajustesRedondeo.length >= 1 && paq.base.ajustesRedondeo.every(a => Math.abs(a.residuo) <= 1));
  for (const c of paq.controles.controles) assert.equal(c.estado, "OK", `control ${c.numero}`);
  assert.equal(paq.controles.redondeo.estado, "OK");
});

import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BaseDeDatos } from "../src/servicio/db.js";
import { Corridas } from "../src/servicio/corridas.js";
import { crearApi } from "../src/servicio/api.js";
import { instanciaOdoo } from "./simulado/eeff.js";
import { leerXLSX, leerZip } from "../src/lib/archivos.js";
const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");

function servicioEeff() {
  const raiz = mkdtempSync(join(tmpdir(), "eeff-"));
  const inst = instanciaOdoo();
  writeFileSync(join(raiz, "sim.json"), JSON.stringify(inst));
  mkdirSync(join(raiz, "data"), { recursive: true });
  writeFileSync(join(raiz, "data", "companias.json"), JSON.stringify(inst["res.company"].map(c => ({ id: c.id, name: c.name }))));
  const db = new BaseDeDatos(":memory:");
  const cfg = { ODOO_SIMULADO: "sim.json" };
  return { raiz, db, cfg, corridas: new Corridas({ db, cfg, raiz, raizProyecto: RAIZ }) };
}

test("Agente EEFF: lee Odoo por compañía y corte, separa el asiento de cierre anual, guarda el paquete y la API entrega el libro Excel con fórmulas a la base maestra", async () => {
  const { db, corridas, cfg, raiz } = servicioEeff();
  await assert.rejects(corridas.correr("eeff", []), /--empresa/);
  const { resumen, resultado } = await corridas.correr("eeff", ["--empresa=7", "--corte=2026-09"], { quienPide: "victor" });
  assert.ok(resumen.eeff, "el paquete quedó guardado con id");
  assert.equal(resultado.paquete, undefined, "el paquete vive en su tabla, no en la corrida");
  assert.equal(resultado.totales.corte, "2026-09"); assert.equal(resultado.totales.comparativo, "2025-12");
  assert.equal(resultado.totales.utilidadNeta, 3550000, "sin el asiento de cierre de 2024 dentro del resultado");
  assert.equal(resultado.totales.controlesError, 0); assert.equal(resultado.totales.definitivo, true); assert.equal(resultado.totales.completo, false, "sin ficha faltan revelaciones");
  const fila = db.eeff(resumen.eeff);
  assert.equal(fila.compania, "Comercial Ejemplo S.A."); assert.equal(fila.quien, "victor"); assert.equal(fila.estado, "preparado");
  assert.ok(fila.paquete.base.filas.some(f => f.codigo === "1.01.01"), "las cuentas traen su código");
  assert.ok(fila.paquete.notas.notas[0].texto[0].includes("[por completar: nombre legal]"));
  // ficha EEFF: nombre legal y una cuenta reclasificada por regla; la siguiente corrida la toma
  const api = crearApi({ db, corridas, programador: null, cfg, raiz, raizProyecto: RAIZ });
  await new Promise(ok => api.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${api.address().port}`;
  const post = (p, cuerpo) => fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", "X-Quien": "victor" }, body: JSON.stringify(cuerpo) });
  const get = p => fetch(base + p, { headers: { "X-Quien": "victor" } });
  try {
    const malo = await post("/api/eeff/fichas/7", { rubros: "1.01.04=noExiste" });
    assert.equal(malo.status, 400);
    const f = await post("/api/eeff/fichas/7", { nombre_legal: "Comercial Ejemplo Sociedad Anónima", cedula: "3-101-000000", actividad: "comercio", domicilio: "San José", rubros: "1.01.03=otrosActivosCorrientes", contingencias: "Ninguna.", hechos_posteriores: "Ninguno.", fecha_autorizacion: "15 de octubre de 2026", capital_detalle: "100 acciones comunes de ₡100.000", conciliacion_fiscal: "Sin diferencias entre la utilidad contable y la renta imponible.",
      prestamos: "cuenta;acreedor;operacion;tasa;garantia;vencimiento;porcion_corriente;porcion_corriente_anterior\n2.02.01;Banco Nacional;001-2024;9,5 %;prendaria sobre el vehículo;2030-03-01;1200000;1000000" });
    assert.equal(f.status, 200);
    assert.equal(db.fichaEeff(7).datos.rubros["1.01.03"], "otrosActivosCorrientes");
    const r2 = await post("/api/eeff/preparar", { compania: 7, corte: "2026-09" });
    assert.equal(r2.status, 200); const j2 = await r2.json();
    assert.ok(j2.id && j2.eeff.completo, "con la ficha completa el paquete es definitivo: " + JSON.stringify(j2.eeff.checklist));
    const det = await (await get(`/api/eeff/${j2.id}`)).json();
    assert.equal(det.paquete.base.filas.find(x => x.codigo === "1.01.03").rubro, "otrosActivosCorrientes");
    assert.ok(det.paquete.notas.notas[0].texto[0].startsWith("Comercial Ejemplo Sociedad Anónima, cédula jurídica 3-101-000000"));
    // porción corriente del préstamo según la ficha: sale del no corriente y entra al corriente; el pasivo total no cambia; el control 8 sigue en ₡0
    const esfL = det.paquete.estados.esf.secciones.flatMap(x => x.lineas);
    assert.equal(esfL.find(l => l.rubro === "porcionCorrienteLP").actual, 1200000); assert.equal(esfL.find(l => l.rubro === "porcionCorrienteLP").anterior, 1000000);
    assert.equal(esfL.find(l => l.rubro === "obligacionesNoCorrientes").actual, 6500000 - 1200000);
    assert.equal(det.paquete.estados.esf.actual.pasivo, fila.paquete.estados.esf.actual.pasivo);
    assert.ok(det.paquete.controles.controles.every(c => c.estado === "OK"), JSON.stringify(det.paquete.controles.controles.filter(c => c.estado !== "OK")));
    const notaPrest = det.paquete.notas.notas.find(x => x.prestamos); assert.ok(notaPrest && notaPrest.prestamos[0].acreedor === "Banco Nacional");
    const notaCxc = det.paquete.notas.notas.find(x => x.antiguedad); assert.ok(notaCxc, "la nota de cuentas por cobrar trae antigüedad");
    assert.equal(notaCxc.antiguedad.total, 0, "en el libro de juguete no hay facturas con saldo");
    const lista = await (await get("/api/eeff")).json();
    assert.equal(lista.eeff.length, 2); assert.ok(lista.rubros.length > 30);
    // el libro Excel: un zip con las nueve hojas pedidas más la base maestra, y las cifras de los estados por fórmula
    const rl = await get(`/api/eeff/${j2.id}/libro`);
    assert.equal(rl.status, 200); assert.match(rl.headers.get("content-disposition"), /EEFF_NIIF_.*2026-09\.xlsx/);
    const buf = Buffer.from(await rl.arrayBuffer());
    assert.equal(buf.readUInt32LE(0), 0x04034b50, "es un zip");
    const filas = leerXLSX(buf);   // el lector propio abre la primera hoja (Resumen Ejecutivo)
    assert.ok(filas.some(f => f.some(c => String(c).includes("Comercial Ejemplo"))), "el libro se abre con el lector de la propia Oficina");
    const entradas = new Map(leerZip(buf).map(e => [e.nombre, e.datos.toString("utf8")])), xml = entradas.get("xl/workbook.xml"), esf = entradas.get("xl/worksheets/sheet3.xml");
    assert.ok(esf.includes("SUMIF(&apos;Base maestra&apos;!$D:$D") || esf.includes("SUMIF('Base maestra'!$D:$D"), "el ESF toma sus cifras de la base maestra por fórmula");
    for (const n of ["Portada", "Resumen Ejecutivo", "ESF", "ERI", "ECP", "EFE", "Notas", "Conciliaciones", "Checklist", "Validaciones", "Base maestra"]) assert.ok(xml.includes(`name="${n}"`), `hoja ${n}`);
    // revisado y borrado
    assert.deepEqual(await (await post(`/api/eeff/${j2.id}/revisar`, { nota: "listo para el banco" })).json(), { ok: true });
    assert.equal(db.eeff(j2.id).estado, "revisado"); assert.equal(db.eeff(j2.id).revisado_por, "victor");
    assert.deepEqual(await (await post(`/api/eeff/${j2.id}/borrar`, {})).json(), { ok: false }, "un revisado no se borra");
    assert.deepEqual(await (await post(`/api/eeff/${resumen.eeff}/borrar`, {})).json(), { ok: true });
  } finally { api.close(); }
});

test("Antigüedad de cuentas por cobrar y pérdida esperada: tramos por días vencidos al corte, tasas de la ficha o de la firma, notas de crédito restan", async () => {
  const { antiguedadCxc } = await import("../src/agents/eeff.js");
  const docs = [
    { move_type: "out_invoice", invoice_date: "2026-09-10", invoice_date_due: "2026-10-10", amount_residual_signed: 100000 },   // no vencida al 30/09
    { move_type: "out_invoice", invoice_date: "2026-08-01", invoice_date_due: "2026-09-01", amount_residual_signed: 200000 },   // 29 días
    { move_type: "out_invoice", invoice_date: "2026-05-01", invoice_date_due: "2026-05-31", amount_residual_signed: 300000 },   // 122 días
    { move_type: "out_refund", invoice_date: "2026-05-15", invoice_date_due: "2026-05-15", amount_residual_signed: -50000 },    // nota de crédito: resta en su tramo (138 días)
    { move_type: "out_invoice", invoice_date: "2024-01-01", invoice_date_due: "2024-01-31", amount_residual_signed: 10000 }     // > 365
  ];
  const a = antiguedadCxc(docs, "2026-09");
  const t = Object.fromEntries(a.tramos.map(x => [x.id, x]));
  assert.equal(t.alDia.monto, 100000); assert.equal(t.d1a30.monto, 200000); assert.equal(t.d91a180.monto, 250000); assert.equal(t.mas365.monto, 10000);
  assert.equal(a.total, 560000);
  assert.equal(a.ecl.total, Math.round(100000 * 0.005) + Math.round(200000 * 0.01) + Math.round(250000 * 0.25) + 10000, "tasas por defecto de la firma");
  assert.ok(a.tasasPorDefecto);
  const b = antiguedadCxc(docs, "2026-09", { alDia: 0, d1a30: 0, d91a180: 50, mas365: 100 });
  assert.equal(b.ecl.total, 125000 + 10000); assert.ok(!b.tasasPorDefecto);
});

test("Carril alterno: un balance de comprobación en CSV (cliente fuera de Odoo, resultados por periodo) produce el mismo paquete con sus controles en ₡0", async () => {
  const { importarBalance } = await import("../src/servicio/eeff.js");
  const db = new BaseDeDatos(":memory:");
  // la misma contabilidad de juguete, como la daría QuickBooks: cuentas de balance con saldo a cada corte y cuentas de
  // resultados con el acumulado del año a cada corte (se cierran al inicio de cada año)
  const { libro, CUENTAS: CTAS, ASIENTOS: AS } = await import("./simulado/eeff.js");
  const p = periodosDe("2026-09");
  const saldo = hasta => libro(AS, { hasta });
  const ptd = (desde, hasta) => libro(AS.filter(([f, ls]) => !ls.some(([c]) => /^equity/.test(CTAS.find(x => x.id === c).tipo)) || !ls.some(([c]) => /^(income|expense)/.test(CTAS.find(x => x.id === c).tipo))), { desde, hasta });
  const sC = saldo(p.actual.hasta), sB = saldo(p.anterior.hasta), sI = saldo(p.anterior.desde), rA = ptd("2026-01-01", p.actual.hasta), rB = ptd("2025-01-01", p.anterior.hasta), rI = ptd("2024-01-01", p.anterior.desde);
  const filas = ["codigo;nombre;tipo;saldo_corte;saldo_comparativo;saldo_inicio"];
  for (const c of CTAS) {
    const esRes = /^(income|expense)/.test(c.tipo);
    let a = esRes ? (rA.get(c.id)?.balance || 0) : (sC.get(c.id)?.balance || 0), b = esRes ? (rB.get(c.id)?.balance || 0) : (sB.get(c.id)?.balance || 0), i = esRes ? (rI.get(c.id)?.balance || 0) : (sI.get(c.id)?.balance || 0);
    // QuickBooks mete los resultados de años anteriores en utilidades retenidas: el saldo de patrimonio los incluye
    if (c.id === 12) { a += ( [...sC].filter(([k]) => /^(income|expense)/.test(CTAS.find(x => x.id === k).tipo)).reduce((t, [, v]) => t + v.balance, 0) - [...rA].filter(([k]) => /^(income|expense)/.test(CTAS.find(x => x.id === k).tipo)).reduce((t, [, v]) => t + v.balance, 0) );
      b += ( [...sB].filter(([k]) => /^(income|expense)/.test(CTAS.find(x => x.id === k).tipo)).reduce((t, [, v]) => t + v.balance, 0) - [...rB].filter(([k]) => /^(income|expense)/.test(CTAS.find(x => x.id === k).tipo)).reduce((t, [, v]) => t + v.balance, 0) ); }
    filas.push(`${c.codigo};${c.nombre};${c.tipo};${a};${b};${i}`);
  }
  const texto = filas.join("\n");
  const prueba = importarBalance({ db, texto, compania: "Cliente QuickBooks", corte: "2026-09", quien: "victor", probar: true });
  assert.ok(prueba.ok && prueba.probar); assert.equal(prueba.cuentas, 18); assert.equal(prueba.sumaCorte, 0); assert.equal(prueba.sumaComparativo, 0); assert.deepEqual(prueba.errores, []);
  const r = importarBalance({ db, texto, compania: "Cliente QuickBooks", corte: "2026-09", quien: "victor" });
  assert.ok(r.ok, r.error); assert.ok(r.companiaId >= 950000, "cliente externo con id propio");
  const paq = db.eeff(r.id).paquete;
  assert.equal(paq.estados.eri.actual.utilidadNeta, 3550000); assert.equal(paq.estados.eri.anterior.utilidadNeta, 3000000, "los resultados por periodo se leen con su cierre implícito");
  assert.equal(paq.estados.esf.actual.patrimonio, 17950000, "el mismo patrimonio que la corrida desde Odoo");
  for (const c of paq.controles.controles) assert.equal(c.estado, "OK", `control ${c.numero}: ${JSON.stringify(c.pruebas.filter(x => x.diferencia))}`);
  assert.ok(!paq.base.observaciones.some(o => o.nivel === "critico"), JSON.stringify(paq.base.observaciones.filter(o => o.nivel === "critico")));
  assert.equal(importarBalance({ db, texto: "codigo;nombre;tipo;saldo_corte\n1;Caja;rarísimo;10", compania: "X", corte: "2026-09", quien: "v", probar: true }).errores.length, 1);
  assert.match(importarBalance({ db, texto, compania: "", corte: "2026-09", quien: "v" }).error, /nombre/);
});

test("Carril alterno desde .xlsx: la misma tabla en un libro de Excel (encabezados en cualquier fila, acentos y mayúsculas) importa igual que el CSV", async () => {
  const { importarBalance } = await import("../src/servicio/eeff.js");
  const { crearXLSX } = await import("../src/lib/xlsx.js");
  const db = new BaseDeDatos(":memory:");
  const filas = [["Balance de comprobación — Cliente Excel", "", "", "", "", ""], [], ["Código", "Nombre", "Tipo", "Saldo corte", "Saldo comparativo", "Saldo inicio"],
    ["1.01", "Caja", "Efectivo", 1000, 800, 500], ["3.01", "Capital", "Patrimonio", -700, -700, -500], ["4.01", "Ventas", "Ingresos", -500, -200, -100], ["5.01", "Gastos", "Gastos", 200, 100, 100]];
  const xlsx = crearXLSX([{ nombre: "Balance", filas }], { titulo: "prueba" });
  const archivo = { nombre: "balance.xlsx", base64: Buffer.from(xlsx).toString("base64") };
  const p = importarBalance({ db, archivo, compania: "Cliente Excel", corte: "2026-09", quien: "victor", probar: true });
  assert.ok(p.ok, p.error); assert.equal(p.cuentas, 4); assert.equal(p.sumaCorte, 0); assert.deepEqual(p.errores, []);
  assert.equal(p.vista[0].tipo, "asset_cash"); assert.equal(p.vista[2].tipo, "income");
  const r = importarBalance({ db, archivo, compania: "Cliente Excel", corte: "2026-09", quien: "victor" });
  assert.ok(r.ok, r.error);
  const paq = db.eeff(r.id).paquete;
  assert.equal(paq.estados.eri.actual.utilidadNeta, 300); assert.equal(paq.estados.esf.actual.activo, 1000);
  assert.match(importarBalance({ db, archivo: { nombre: "x.xlsx", base64: Buffer.from(crearXLSX([{ nombre: "H", filas: [["a", "b"], [1, 2]] }], {})).toString("base64") }, compania: "X", corte: "2026-09", quien: "v", probar: true }).error, /encabezados/);
});

test("EFE NIC 7 §31–35: intereses e impuesto a las ganancias pagados por separado = gasto − lo acumulado por pagar; el total de operación no cambia y la base de IVA/retenciones sigue en capital de trabajo", async () => {
  const { importarBalance } = await import("../src/servicio/eeff.js");
  const db = new BaseDeDatos(":memory:");
  // Año actual: gasto por intereses 300, de los cuales 120 quedaron acumulados (intereses por pagar 0 → 120); impuesto
  // de renta 500, pagado 350 (renta por pagar 50 → 200); IVA por pagar sube 80 (capital de trabajo, no es impuesto a las ganancias).
  const csv = ["codigo;nombre;tipo;saldo_corte;saldo_comparativo;saldo_inicio",
    "1.01;Bancos;efectivo;3650;3000;2000", "2.01;Intereses por pagar;pasivo corriente;-120;0;0", "2.02;Impuesto sobre la renta por pagar;pasivo corriente;-200;-50;0",
    "2.03;IVA por pagar;pasivo corriente;-180;-100;0", "2.04;Retención renta 2% por pagar;pasivo corriente;0;0;0", "3.01;Capital y resultados acumulados;patrimonio;-2850;-2000;-1500",
    "4.01;Ventas;ingresos;-1500;-1400;-900", "5.01;Gastos generales;gastos;400;350;300", "5.05;Intereses sobre préstamos;gastos;300;0;0", "5.09;Impuesto sobre la renta;gastos;500;200;100"].join("\n");
  const r = importarBalance({ db, texto: csv, compania: "Caso NIC 7", corte: "2026-12", quien: "v" });
  assert.ok(r.ok, r.error);
  const paq = db.eeff(r.id).paquete, efe = paq.estados.efe.periodos[1];
  const fila = cod => paq.base.filas.find(f => f.codigo === cod).rubro;
  assert.equal(fila("2.01"), "interesesPorPagar"); assert.equal(fila("2.02"), "impuestoRentaPorPagar"); assert.equal(fila("2.03"), "impuestosPorPagar"); assert.equal(fila("2.04"), "impuestosPorPagar", "las retenciones no son impuesto a las ganancias propio");
  assert.equal(fila("5.05"), "intereses"); assert.equal(fila("5.09"), "impuestoRenta");
  assert.equal(efe.utilidadNeta, 300); assert.equal(efe.interesesGasto, 300); assert.equal(efe.impuestoGasto, 500);
  assert.equal(efe.interesesPagados, 180, "300 de gasto − 120 que quedaron por pagar");
  assert.equal(efe.impuestoPagado, 350, "500 de gasto − 150 de aumento en renta por pagar");
  assert.equal(efe.generadoPorOperaciones, 300 + 500 + 300 + 80, "utilidad + gastos sumados de vuelta + IVA por pagar (capital de trabajo)");
  assert.equal(efe.operacion, 1180 - 180 - 350);
  assert.equal(efe.operacion, 3650 - 3000, "coincide con la variación de bancos: no hubo inversión ni financiamiento");
  for (const c of paq.controles.controles) assert.equal(c.estado, "OK", `control ${c.numero}: ${JSON.stringify(c.pruebas.filter(x => x.diferencia))}`);
  const politicas = paq.notas.notas.find(n => /Políticas contables/.test(n.titulo));
  assert.ok(politicas.texto.some(t => t.startsWith("Estado de flujos de efectivo") && t.includes("NIC 7 §31–35")));
});
