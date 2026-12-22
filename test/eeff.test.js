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
    const f = await post("/api/eeff/fichas/7", { nombre_legal: "Comercial Ejemplo Sociedad Anónima", cedula: "3-101-000000", actividad: "comercio", domicilio: "San José", rubros: "1.01.02=cxcRelacionadas", contingencias: "Ninguna.", hechos_posteriores: "Ninguno.", fecha_autorizacion: "15 de octubre de 2026", capital_detalle: "100 acciones comunes de ₡100.000", conciliacion_fiscal: "Sin diferencias entre la utilidad contable y la renta imponible." });
    assert.equal(f.status, 200);
    assert.equal(db.fichaEeff(7).datos.rubros["1.01.02"], "cxcRelacionadas");
    const r2 = await post("/api/eeff/preparar", { compania: 7, corte: "2026-09" });
    assert.equal(r2.status, 200); const j2 = await r2.json();
    assert.ok(j2.id && j2.eeff.completo, "con la ficha completa el paquete es definitivo: " + JSON.stringify(j2.eeff.checklist));
    const det = await (await get(`/api/eeff/${j2.id}`)).json();
    assert.equal(det.paquete.base.filas.find(x => x.codigo === "1.01.02").rubro, "cxcRelacionadas");
    assert.ok(det.paquete.notas.notas[0].texto[0].startsWith("Comercial Ejemplo Sociedad Anónima, cédula jurídica 3-101-000000"));
    const lista = await (await get("/api/eeff")).json();
    assert.equal(lista.eeff.length, 2); assert.ok(lista.rubros.length > 30);
    // el libro Excel: un zip con las nueve hojas pedidas más la base maestra, y las cifras de los estados por fórmula
    const rl = await get(`/api/eeff/${j2.id}/libro`);
    assert.equal(rl.status, 200); assert.match(rl.headers.get("content-disposition"), /EEFF_NIIF_.*2026-09\.xlsx/);
    const buf = Buffer.from(await rl.arrayBuffer());
    assert.equal(buf.readUInt32LE(0), 0x04034b50, "es un zip");
    const filas = leerXLSX(buf);   // el lector propio abre la primera hoja (Resumen Ejecutivo)
    assert.ok(filas.some(f => f.some(c => String(c).includes("Comercial Ejemplo"))), "el libro se abre con el lector de la propia Oficina");
    const entradas = new Map(leerZip(buf).map(e => [e.nombre, e.datos.toString("utf8")])), xml = entradas.get("xl/workbook.xml"), esf = entradas.get("xl/worksheets/sheet2.xml");
    assert.ok(esf.includes("SUMIF(&apos;Base maestra&apos;!$D:$D") || esf.includes("SUMIF('Base maestra'!$D:$D"), "el ESF toma sus cifras de la base maestra por fórmula");
    for (const n of ["Resumen Ejecutivo", "ESF", "ERI", "ECP", "EFE", "Notas", "Conciliaciones", "Checklist", "Validaciones", "Base maestra"]) assert.ok(xml.includes(`name="${n}"`), `hoja ${n}`);
    // revisado y borrado
    assert.deepEqual(await (await post(`/api/eeff/${j2.id}/revisar`, { nota: "listo para el banco" })).json(), { ok: true });
    assert.equal(db.eeff(j2.id).estado, "revisado"); assert.equal(db.eeff(j2.id).revisado_por, "victor");
    assert.deepEqual(await (await post(`/api/eeff/${j2.id}/borrar`, {})).json(), { ok: false }, "un revisado no se borra");
    assert.deepEqual(await (await post(`/api/eeff/${resumen.eeff}/borrar`, {})).json(), { ok: true });
  } finally { api.close(); }
});
