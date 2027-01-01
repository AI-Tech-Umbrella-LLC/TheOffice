// Convertidor de estados de cuenta dentro de la Oficina. Todos los estados de estas pruebas son inventados: se arman
// aquí mismo (PDF, Excel, CSV, HTML) con la forma que espera el lector de cada banco. Ningún dato real.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { pdfDeLineas } from "./ayuda/pdf.js";
import { convertirEstado, detectarBanco, revisarCuadre, excelParaOdoo, nombreDelExcel, filasParaExtractos, tipoDeArchivo, BANCOS } from "../src/lib/estados-cuenta/index.js";
import * as P from "../src/lib/estados-cuenta/parsers.js";
import { leerLibroXLS } from "../src/lib/xls.js";
import { leerLibroXLSX, leerXLSX } from "../src/lib/archivos.js";
import { crearXLSX } from "../src/lib/xlsx.js";
import { interpretar } from "../src/lib/extractos.js";

const AQUI = dirname(fileURLToPath(import.meta.url));
const HOY = "2026-03-15";
const convertir = (nombre, buf, banco) => convertirEstado({ nombre, buf, banco, hoy: HOY });
const unico = r => { assert.equal(r.grupos.length, 1); return r.grupos[0]; };
const resumen = g => g.movimientos.map(m => [m.fecha, m.documento, m.debe, m.haber, m.detalle]);

test("BCT (PDF por columnas): débitos al haber, créditos al debe, la descripción que sigue en otro renglón, la segunda página sin encabezado y el cuadre contra el saldo", async () => {
  const cab = y => [y, [40, "FECHA"], [100, "REF."], [160, "DESCRIPCION"], [380, "DEBITOS"], [450, "CREDITOS"], [520, "SALDO CONTABLE"]];
  const buf = pdfDeLineas([[
    [750, [40, "BANCO BCT S.A."], [300, "Corte de Cuenta Corriente"]], cab(720),
    [705, [40, "SALDO"], [80, "INICIAL"], [525, "10.000,00"]],
    [690, [40, "01/02/2026"], [100, "123456"], [160, "PAGO PROVEEDOR ÑANDÚ"], [385, "1.250,00"], [525, "8.750,00"]],
    [678, [160, "FACTURA 0010 SEGUN CONTRATO"]],
    [660, [40, "05/02/2026"], [100, "223344"], [160, "DEPOSITO CLIENTE"], [455, "500,00"], [525, "9.250,00"]]
  ], [
    [750, [40, "15/02/2026"], [100, "334455"], [160, "COMISION"], [385, "25,50"], [525, "9.224,50"]],
    [700, [40, "Resultados del Período"]]
  ]]);
  const r = await convertir("corte.pdf", buf), g = unico(r);
  assert.deepEqual([r.banco, r.deteccion, r.formato, r.paginas], ["bct", "encabezado", "pdf", 2]);
  assert.deepEqual(resumen(g), [
    ["2026-02-01", "123456", null, 1250, "PAGO PROVEEDOR ÑANDÚ FACTURA 0010 SEGUN CONTRATO"],
    ["2026-02-05", "223344", 500, null, "DEPOSITO CLIENTE"],
    ["2026-02-15", "334455", null, 25.5, "COMISION"]]);
  assert.deepEqual([g.cuadre.estado, g.cuadre.revisadas, g.cuadre.saldoInicial, g.cuadre.saldoFinal], ["cuadra", 2, 10000, 9224.5]);
  assert.deepEqual([g.desde, g.hasta, g.totalDebe, g.totalHaber], ["2026-02-01", "2026-02-15", 500, 1275.5]);
  assert.deepEqual(r.avisos.concat(g.avisos), []);
});

test("El cuadre dice en qué fila se rompe cuando falta un movimiento o un monto se leyó mal", async () => {
  const cab = [720, [40, "FECHA"], [100, "REF."], [160, "DESCRIPCION"], [380, "DEBITOS"], [450, "CREDITOS"], [520, "SALDO CONTABLE"]];
  const buf = pdfDeLineas([[
    [750, [40, "BANCO DAVIVIENDA (COSTA RICA) S.A."]], cab,
    [690, [40, "01/02/2026"], [100, "1001"], [160, "RETIRO"], [385, "¢1,250.00"], [525, "¢8,750.00"]],
    // aquí el banco aplicó un movimiento que el estado de prueba no trae: el saldo salta 300
    [675, [40, "05/02/2026"], [100, "1002"], [160, "DEPOSITO"], [455, "¢500.00"], [525, "¢8,950.00"]],
    [660, [40, "07/02/2026"], [100, "1003"], [160, "DEPOSITO"], [455, "¢50.00"], [525, "¢9,000.00"]]
  ]]);
  const g = unico(await convertir("estado.pdf", buf));
  assert.deepEqual(resumen(g).map(x => [x[2], x[3]]), [[null, 1250], [500, null], [50, null]], "Davivienda: montos con ¢ y formato 1,234.56");
  assert.deepEqual([g.cuadre.estado, g.cuadre.malas], ["no-cuadra", [2]]);
  assert.match(g.avisos.join(" "), /1 de 2 movimientos no cuadran con el saldo del estado \(filas 2\)/);
  // unidad: orden inverso (lo más nuevo arriba), filas sin saldo en medio y tarjetas (el saldo sube con los cargos)
  const m = (debe, haber, saldo) => ({ debe, haber, saldo });
  assert.equal(revisarCuadre([m(null, 10, 90), m(20, null, 110), m(null, 5, 105)]).estado, "cuadra");
  assert.deepEqual([revisarCuadre([m(null, 5, 105), m(20, null, 110), m(null, 10, 90)]).estado, revisarCuadre([m(null, 5, 105), m(20, null, 110), m(null, 10, 90)]).ordenInverso], ["cuadra", true]);
  assert.equal(revisarCuadre([m(null, 10, 90), m(20, null, null), m(null, 5, 105)]).estado, "cuadra", "una fila sin saldo se acumula con la siguiente");
  assert.deepEqual([revisarCuadre([m(null, 10, 110), m(20, null, 90)]).estado, revisarCuadre([m(null, 10, 110), m(20, null, 90)]).saldoAlReves], ["cuadra", true]);
  assert.equal(revisarCuadre([m(null, 10, null), m(20, null, null)]).estado, "sin-saldo");
});

test("BAC (PDF con varias cuentas): un grupo por IBAN con su moneda, el año sale de la fecha de corte y, si no está, se avisa", async () => {
  const cab = y => [y, [40, "REFERENCIA"], [120, "FECHA"], [170, "CONCEPTO"], [400, "DÉBITOS"], [480, "CRÉDITOS"]];
  const paginas = corte => [[
    [760, [40, "BANCO BAC SAN JOSE S.A."]], ...(corte ? [[745, [40, "Fecha de Corte:"], [120, "31/ENE/26"]]] : []),
    [730, [40, "Cuenta IBAN: CR05010200009123456789"]], [718, [40, "Moneda: COLONES"]], cab(700),
    [685, [40, "12345678"], [120, "DIC/29"], [170, "PAGO TARJETA"], [405, "12,000.00"]],
    [670, [40, "12345679"], [120, "ENE/15"], [170, "DEPOSITO EN EFECTIVO"], [485, "50,000.00"]],
    [655, [40, "ÚLTIMA LÍNEA"]],
    [630, [40, "Cuenta IBAN: CR66010200009987654321"]], [618, [40, "Moneda: U.S. DOLLAR"]], cab(600),
    [585, [40, "22345678"], [120, "ENE/20"], [170, "TRANSFERENCIA RECIBIDA"], [485, "1,500.00"]],
    [570, [40, "SALDO AL CORTE"]]
  ]];
  const r = await convertir("bac.pdf", pdfDeLineas(paginas(true)));
  assert.deepEqual([r.banco, r.grupos.map(g => [g.clave, g.moneda, g.total])], ["bac", [["456789_CRC", "CRC", 2], ["654321_USD", "USD", 1]]]);
  assert.deepEqual(resumen(r.grupos[0]), [["2025-12-29", "12345678", null, 12000, "PAGO TARJETA"], ["2026-01-15", "12345679", 50000, null, "DEPOSITO EN EFECTIVO"]], "diciembre es del año anterior al corte de enero");
  assert.equal(r.grupos[0].cuadre.estado, "sin-saldo", "este formato no trae saldo por movimiento: no se puede revisar y se dice");
  assert.deepEqual(r.cuentas, ["CR05010200009123456789", "CR66010200009987654321"]);
  const sin = await convertir("bac.pdf", pdfDeLineas(paginas(false)));
  assert.match(sin.avisos.join(" "), /No se encontró la fecha de corte del estado: se supuso el año/);
});

test("Davibank (PDF): lee la cuenta de cualquier cliente, no solo los IBAN que empiezan con CR54 o CR86", async () => {
  const cab = y => [y, [40, "Fecha"], [100, "Ag"], [130, "Documento"], [200, "Concepto"], [340, "Debitos"], [420, "Creditos"], [500, "Saldo"]];
  const buf = pdfDeLineas([[
    [760, [40, "DAVIBANK (COSTA RICA) S.A."]],
    [740, [40, "Cuenta: CR21012300001111222233"], [300, "Moneda: Colones"]], cab(720),
    [705, [40, "03/02/2026"], [100, "001"], [130, "778899"], [200, "PAGO DE PLANILLA"], [345, "250,000.00"], [505, "750,000.00"]],
    [690, [40, "04/02/2026"], [100, "001"], [130, "778900"], [200, "DEPOSITO"], [425, "100,000.00"], [505, "850,000.00"]],
    [660, [40, "Cuenta: CR43012300004444555566"], [300, "Moneda: Dólares"]], cab(640),
    [625, [40, "05/02/2026"], [100, "002"], [130, "112233"], [200, "WIRE IN"], [425, "2,000.00"], [505, "5,000.00"]]
  ]]);
  const r = await convertir("davibank.pdf", buf);
  assert.deepEqual([r.banco, r.grupos.map(g => [g.clave, g.total, g.cuadre.estado])], ["davibank", [["CRC", 2, "cuadra"], ["USD", 1, "sin-saldo"]]]);
  assert.deepEqual(resumen(r.grupos[0]), [["2026-02-03", "778899", null, 250000, "PAGO DE PLANILLA"], ["2026-02-04", "778900", 100000, null, "DEPOSITO"]]);
  // un PDF sin la palabra «Davibank» se reconoce por el código del banco en el IBAN
  assert.equal(P.detectBank("ESTADO DE CUENTA CR21 0123 0000 1111 2222 33 MOVIMIENTOS DEL MES"), "davibank");
});

test("Promerica: un movimiento cuyo texto calza con un patrón de encabezado («… SOCIEDAD ANONIMA», «Tasa») ya no se pierde", async () => {
  const buf = pdfDeLineas([[
    [760, [40, "BANCO PROMERICA DE COSTA RICA S.A."], [300, "ESTADO DE CUENTA MENSUAL"]],
    [745, [40, "Cliente : EMPRESA DE PRUEBA SOCIEDAD ANONIMA"]],
    [720, [40, "03/02/2026 100200 TRANSF PAGO A PROVEEDORA DEL SUR SOCIEDAD ANONIMA 1,250.00 - 8,750.00"]],
    [705, [40, "04/02/2026 100201 DEPOSITO EFECTIVO SUCURSAL CENTRO 500.00 + 9,250.00"]],
    [690, [40, "05/02/2026 100202 AJUSTE Tasa preferencial del mes 10.00 + 9,260.00"]],
    [670, [40, "Saldo Anterior 10,000.00 Total Créditos 510.00"]]
  ]]);
  const g = unico(await convertir("promerica.pdf", buf));
  assert.deepEqual(g.movimientos.map(m => [m.fecha, m.documento, m.debe, m.haber]), [["2026-02-03", "100200", null, 1250], ["2026-02-04", "100201", 500, null], ["2026-02-05", "100202", 10, null]]);
  assert.match(g.movimientos[0].detalle, /PROVEEDORA DEL SUR SOCIEDAD ANONIMA/);
});

test("BNCR: el PDF de texto corrido (con su saldo para el cuadre) y el CSV separado por punto y coma", async () => {
  const buf = pdfDeLineas([[
    [760, [40, "Banco Nacional de Costa Rica"], [300, "www.bncr.fi.cr"]],
    [745, [40, "Fecha último estado: 31/12/2025"], [300, "Fecha de este estado: 31/01/2026"]],
    [725, [40, "FECHA"], [90, "NUMERO"], [150, "DESCRIPCION"], [400, "MONTO"], [480, "SALDO DIARIO"]],
    [710, [40, "02/01"], [90, "5001"], [150, "PAGO SERVICIO ELECTRICO"], [400, "-45,000.00"], [480, "955,000.00"]],
    [695, [40, "15/01"], [90, "5002"], [150, "DEPOSITO CLIENTE"], [400, "120,000.00"], [480, "1,075,000.00"]]
  ]]);
  const g = unico(await convertir("bncr.pdf", buf));
  assert.deepEqual(resumen(g), [["2026-01-02", "5001", null, 45000, "PAGO SERVICIO ELECTRICO"], ["2026-01-15", "5002", 120000, null, "DEPOSITO CLIENTE"]]);
  assert.equal(g.cuadre.estado, "cuadra");
  const csv = "Fecha;Numero;Debito;Credito;Descripcion\n;;;;SALDO INICIAL\n02/01/2026;5001;45,000.00;;PAGO SERVICIO ELECTRICO\n15/01/2026;5002;;120,000.00;DEPOSITO CLIENTE\n";
  const c = await convertir("movimientos.csv", Buffer.from(csv, "utf8"));
  assert.deepEqual([c.banco, c.formato, resumen(unico(c))], ["bncr", "csv", [["2026-01-02", "5001", null, 45000, "PAGO SERVICIO ELECTRICO"], ["2026-01-15", "5002", 120000, null, "DEPOSITO CLIENTE"]]]);
  await assert.rejects(convertir("otro.csv", Buffer.from("a,b,c\n1,2,3\n")), /Este CSV no tiene el formato que se conoce/);
});

test("Improsa, Cathay, Banco Popular (los dos formatos) y la tarjeta de crédito del BCR, en PDF", async () => {
  // Improsa: documento alfanumérico, descripción que sigue en el renglón de abajo
  const improsa = unico(await convertir("improsa.pdf", pdfDeLineas([[
    [760, [40, "BANCO IMPROSA S.A."]],
    [730, [40, "Fecha"], [100, "Descripción"], [300, "Documento"], [380, "Débito"], [450, "Crédito"], [520, "Saldo"]],
    [715, [40, "03/02/2026"], [100, "TRANSFERENCIA"], [170, "ENVIADA"], [300, "TF123456"], [385, "1,250.00"], [525, "8,750.00"]],
    [703, [100, "A CUENTA DE TERCERO"]],
    [688, [40, "04/02/2026"], [100, "DEPOSITO"], [300, "DP654321"], [455, "500.00"], [525, "9,250.00"]],
    [670, [40, "NO EXISTEN MÁS MOVIMIENTOS"]]
  ]])));
  assert.deepEqual(resumen(improsa), [["2026-02-03", "TF123456", null, 1250, "TRANSFERENCIA ENVIADA A CUENTA DE TERCERO"], ["2026-02-04", "DP654321", 500, null, "DEPOSITO"]]);
  assert.equal(improsa.cuadre.estado, "cuadra");

  // Cathay: fechas día/mes con el año del periodo
  const cathay = unico(await convertir("cathay.pdf", pdfDeLineas([[
    [760, [40, "BANCO CATHAY DE COSTA RICA S.A."]], [745, [40, "Del 01/02/2026 al 28/02/2026"]],
    [725, [40, "Fecha"], [90, "Concepto"], [300, "Documento"], [370, "Referencia"], [440, "Débitos"], [500, "Créditos"], [560, "Saldo"]],
    [710, [40, "3/2"], [90, "RETIRO"], [300, "5544"], [440, "1,250.00"], [560, "8,750.00"]],
    [695, [40, "9/2"], [90, "DEPOSITO"], [300, "5545"], [500, "500.00"], [560, "9,250.00"]]
  ]])));
  assert.deepEqual(resumen(cathay), [["2026-02-03", "5544", null, 1250, "RETIRO"], ["2026-02-09", "5545", 500, null, "DEPOSITO"]]);
  assert.equal(cathay.cuadre.estado, "cuadra");

  // Banco Popular, cuenta corriente: la descripción viene en el renglón de arriba, montos «¢1 250,00»
  const popular = unico(await convertir("popular.pdf", pdfDeLineas([[
    [760, [40, "CUENTA CORRIENTE POPULAR"]],
    [735, [40, "FECHA"], [110, "TRANSACCIÓN"], [200, "DESCRIPCIÓN"], [380, "DÉBITO"], [450, "CRÉDITO"], [520, "SALDO DIARIO"]],
    [720, [200, "PAGO SERVICIOS PUBLICOS"]],
    [710, [40, "03-02-2026"], [110, "998877"], [380, "¢1 250,00"], [520, "¢8 750,00"]],
    [695, [200, "DEPOSITO VENTANILLA"]],
    [685, [40, "04-02-2026"], [110, "998878"], [450, "¢500,00"], [520, "¢9 250,00"]],
    [660, [40, "Página 1 de 1"]]
  ]])));
  assert.deepEqual(resumen(popular), [["2026-02-03", "998877", null, 1250, "PAGO SERVICIOS PUBLICOS"], ["2026-02-04", "998878", 500, null, "DEPOSITO VENTANILLA"]]);
  assert.equal(popular.cuadre.estado, "cuadra");

  // Banco Popular, cuenta corriente empresarial: una sola columna con signo; el PDF no dice «Banco Popular»
  const r = await convertir("empresarial.pdf", pdfDeLineas([[
    [760, [40, "Cuenta Corriente Empresarial"]],
    [735, [40, "Fecha Transacción"], [130, "Fecha Aplicación"], [230, "Número"], [300, "Descripción"], [440, "Créditos/Débitos"], [530, "Saldo"]],
    [715, [40, "3 FEB 2026"], [130, "3 FEB 2026"], [230, "12345678"], [300, "SINPE MOVIL"], [420, "CRC"], [445, "-1,250.00"], [510, "CRC"], [535, "8,750.00"]],
    [703, [300, "PAGO A PROVEEDOR"]],
    [688, [40, "4 FEB 2026"], [130, "4 FEB 2026"], [230, "12345679"], [300, "DEPOSITO"], [420, "CRC"], [445, "500.00"], [510, "CRC"], [535, "9,250.00"]],
    [670, [40, "Resumen Consolidado"]]
  ]]));
  assert.equal(r.banco, "popular");
  assert.deepEqual(resumen(unico(r)), [["2026-02-03", "12345678", null, 1250, "SINPE MOVIL PAGO A PROVEEDOR"], ["2026-02-04", "12345679", 500, null, "DEPOSITO"]]);
  assert.equal(unico(r).cuadre.estado, "cuadra");

  // BCR, tarjeta de crédito: fecha dd/mm/aa y segunda fecha contable que se ignora
  const tarjeta = unico(await convertir("tarjeta.pdf", pdfDeLineas([[
    [760, [40, "BANCO DE COSTA RICA"], [300, "Estado de tarjeta de crédito"]],
    [735, [40, "Fecha"], [100, "Fecha"], [160, "Documento"], [230, "Concepto"], [400, "Monto"], [430, "Débito"], [490, "Monto"], [520, "Crédito"]],
    [720, [40, "03/02/26"], [100, "04/02/26"], [160, "445566"], [230, "COMPRA SUPERMERCADO"], [415, "25,300.00"]],
    [705, [40, "10/02/26"], [100, "10/02/26"], [160, "445567"], [230, "PAGO RECIBIDO"], [505, "100,000.00"]],
    [690, [40, "Saldo Final"]]
  ]])));
  assert.deepEqual(resumen(tarjeta), [["2026-02-03", "445566", null, 25300, "COMPRA SUPERMERCADO"], ["2026-02-10", "445567", 100000, null, "PAGO RECIBIDO"]]);
});

test("Excel: Davibank en .xls de verdad (dos cuentas, cadenas largas), BAC y Lafise en .xlsx, Scotiabank, y montos que vienen como texto", async () => {
  // .xls binario inventado (generado con LibreOffice): 150 movimientos en colones y 4 en dólares
  const xls = readFileSync(join(AQUI, "datos", "estado-sintetico-davibank.xls"));
  assert.equal(tipoDeArchivo("cualquier-nombre.dat", xls), "xls", "se reconoce por el contenido, no por la extensión");
  const libro = leerLibroXLS(xls);
  assert.deepEqual(libro.map(h => [h.nombre, h.filas.length]), [["Colones", 160], ["Dolares", 14]]);
  assert.match(libro[0].filas[159][2], /^TRANSFERENCIA SINPE de prueba número 149, pago de servicios inventados para la prueba( ñandú){5}$/, "la tabla de cadenas sigue en varios registros y ninguna se corta");
  const d = await convertir("estado.xls", xls);
  assert.deepEqual([d.banco, d.formato, d.grupos.map(g => [g.clave, g.cuenta, g.moneda, g.total, g.cuadre.estado, g.cuadre.revisadas])],
    ["davibank", "xls", [["CR21012300001111222233_CRC", "CR21012300001111222233", "CRC", 150, "cuadra", 149], ["CR43012300004444555566_USD", "CR43012300004444555566", "USD", 4, "cuadra", 3]]]);
  assert.deepEqual([d.grupos[0].cuadre.saldoInicial, d.grupos[1].cuadre.saldoInicial], [2500000, 8000]);

  // BAC con encabezado: fechas como fecha de Excel, montos como número y como texto «1,234.56» (antes se leía 1)
  const bac = crearXLSX([{ nombre: "Report1", filas: [["Fecha", "Referencia", "Código", "Descripción", "Débitos", "Créditos", "Balance"],
    [{ v: 46056, estilo: "fecha" }, "70001", "TF", "PAGO A PROVEEDOR", "1,234.56", "", 8765.44], [{ v: 46058, estilo: "fecha" }, "70002", "DP", "DEPOSITO", "", 500, "9,265.44"], ["Saldo final", "", "", "", "", "", 9265.44]] }]);
  assert.equal(leerLibroXLSX(bac, { fechasComoTexto: true })[0].filas[1][0], "03/02/2026");
  assert.equal(leerXLSX(bac)[1][0], 46056, "el lector de siempre no cambia: la fecha sigue como número de serie");
  const rb = await convertir("bac.xlsx", bac), gb = unico(rb);
  assert.deepEqual([rb.banco, rb.deteccion], ["bac", "supuesto"]);
  assert.match(rb.avisos.join(" "), /El Excel no dice de qué banco es: se leyó como BAC/);
  assert.deepEqual(resumen(gb), [["2026-02-03", "70001", null, 1234.56, "PAGO A PROVEEDOR"], ["2026-02-05", "70002", 500, null, "DEPOSITO"]]);
  assert.deepEqual([gb.cuadre.estado, gb.cuadre.saldoInicial], ["cuadra", 10000]);

  // Lafise: fecha «03/FEB/2026»
  const lafise = crearXLSX([{ nombre: "Movimientos", filas: [["BANCO LAFISE COSTA RICA"], ["Fecha", "No. Confirmación", "Descripción", "Débito", "Crédito", "Saldo"],
    ["03/FEB/2026", "C-1", "COMISION", 25, "", 975], ["04/FEB/2026", "C-2", "DEPOSITO", "", 100, 1075]] }]);
  const rl = await convertir("lafise.xlsx", lafise);
  assert.deepEqual([rl.banco, resumen(unico(rl))], ["lafise", [["2026-02-03", "C-1", null, 25, "COMISION"], ["2026-02-04", "C-2", 100, null, "DEPOSITO"]]]);

  // Scotiabank (plantilla vieja)
  const scotia = crearXLSX([{ nombre: "Hoja1", filas: [["DATOS GENERALES"], ["MOVIMIENTOS"], ["FECHA", "REFERENCIA", "DESCRIPCION", "DEBITOS", "CREDITOS", "SALDO"], ["03/02/2026", "9001", "CHEQUE", "1,000.00", "", "4,000.00"]] }]);
  const rs = await convertir("scotia.xlsx", scotia);
  assert.deepEqual([rs.banco, resumen(unico(rs))], ["scotiabank", [["2026-02-03", "9001", null, 1000, "CHEQUE"]]]);
  assert.equal(P.numFlex("1.234,56"), 1234.56); assert.equal(P.numFlex("1,234.56"), 1234.56); assert.equal(P.numFlex(12.5), 12.5); assert.equal(P.numFlex(""), null);
});

test("BCR en HTML (y el «.xls» que por dentro es HTML): se lee la tabla sin navegador", async () => {
  const html = `<html><head><style>td{color:red}</style></head><body><h3>BANCO DE COSTA RICA</h3><table>
    <tr><th>Fecha</th><th>Documento</th><th>Descripci&oacute;n</th><th>D&eacute;bitos</th><th>Cr&eacute;ditos</th><th>Saldo</th></tr>
    <tr><td>03/02/2026</td><td>8801</td><td>PAGO&nbsp;SERVICIO <b>AGUA</b></td><td>-12,500.00</td><td></td><td>87,500.00</td></tr>
    <tr><td>04/02/2026</td><td>8802</td><td>DEP&Oacute;SITO &amp; ABONO</td><td></td><td>2,500.00</td><td>90,000.00</td></tr>
    <tr><td colspan="6">Total</td></tr></table></body></html>`;
  for (const nombre of ["movimientos.html", "movimientos.xls"]) {
    const r = await convertir(nombre, Buffer.from(html, "utf8")), g = unico(r);
    assert.deepEqual([r.banco, r.formato], ["bcr", "html"]);
    assert.deepEqual(resumen(g), [["2026-02-03", "8801", null, 12500, "PAGO SERVICIO AGUA"], ["2026-02-04", "8802", 2500, null, "DEPÓSITO & ABONO"]]);
    assert.equal(g.cuadre.estado, "cuadra");
  }
});

test("Detección del banco: manda el encabezado; el nombre de otro banco en la descripción de un movimiento no confunde", () => {
  const cab = "BANCO BAC SAN JOSE S.A. ESTADO DE CUENTA " + "x ".repeat(800);
  const d = detectarBanco(cab + " 123456 FEB/03 SINPE RECIBIDO DE: BANCO PROMERICA 1,000.00");
  assert.deepEqual([d.banco, d.deteccion], ["bac", "encabezado"]);
  assert.match(d.aviso, /El encabezado es de BAC, aunque en el texto también aparece Promerica/);
  assert.equal(P.detectBank(cab + " BANCO PROMERICA"), "promerica", "así lo resolvía el original: el primer nombre de la lista");
  assert.deepEqual(detectarBanco("x ".repeat(900) + "WWW.BNCR.FI.CR"), { banco: "bncr", deteccion: "contenido" });
  assert.deepEqual(detectarBanco("nada que ver"), { banco: null, deteccion: null });
  assert.equal(BANCOS.length, 12);
});

test("Avisos en vez de supuestos callados: Davivienda de texto corrido avisa si quita movimientos idénticos; filas sin monto; fechas futuras; archivos que no se pueden leer", async () => {
  const linea = (f, d, m, s) => `${f} ${d} ¢${m} ¢${s}`;
  const texto = ["FECHA DESCRIPCION DEBITOS CREDITOS SALDO CONTABLE", linea("03/02/2026", "DEBITO COMISION SINPE MOVIL", "150.00", "9,850.00"), linea("03/02/2026", "DEBITO COMISION SINPE MOVIL", "150.00", "9,700.00"),
    linea("04/02/2026", "CREDITO PLANILLA EMPRESA", "5,000.00", "14,700.00"), linea("05/02/2026", "DEBITO RETIRO CAJERO", "1,000.00", "13,700.00"), linea("06/02/2026", "DEBITO PAGO TARJETA", "2,000.00", "11,700.00"), linea("07/02/2026", "CREDITO DEPOSITO", "300.00", "12,000.00")].join("\n");
  P.reiniciarAvisos();
  const filas = P.parseDavivienda(texto).UNICA;
  assert.equal(filas.length, 5, "el original quitaba el segundo cobro idéntico sin decir nada");
  assert.match(P.avisos().join(" "), /Se quitaron 1 movimientos idénticos a otro/);

  const cab = [720, [40, "FECHA"], [100, "REF."], [160, "DESCRIPCION"], [380, "DEBITOS"], [450, "CREDITOS"], [520, "SALDO CONTABLE"]];
  const g = unico(await convertir("bct.pdf", pdfDeLineas([[[750, [40, "BANCO BCT S.A."]], cab,
    [690, [40, "01/02/2026"], [100, "123456"], [160, "NOTA SIN MONTO"]], [675, [40, "01/02/2027"], [100, "123457"], [160, "DEPOSITO"], [455, "500,00"]]]])));
  assert.match(g.avisos.join(" | "), /1 movimiento quedó sin monto/);
  assert.match(g.avisos.join(" | "), /fecha futura \(2027-02-01\)/);

  await assert.rejects(convertir("escaneado.pdf", pdfDeLineas([[[700, [40, "x"]]]])), /Este PDF es una imagen \(un estado escaneado\)/);
  await assert.rejects(convertir("raro.pdf", pdfDeLineas([[[700, [40, "Un documento cualquiera con bastante texto pero que no es de ningún banco conocido, repetido para pasar el mínimo de texto que se exige."]]]])), /No se pudo reconocer de qué banco es/);
  await assert.rejects(convertir("foto.png", Buffer.from("\x89PNG\r\n\x1a\n0000000000", "latin1")), /Formato no reconocido/);
  await assert.rejects(convertir("roto.pdf", Buffer.from("%PDF-1.4\nesto no es un pdf de verdad", "latin1")), /No se pudo leer el PDF/);
});

test("Salida: el Excel que importa Odoo (Sheet2: fecha, documento, debe, haber, detalle), su nombre con cuenta y periodo, y las filas para Extractos", async () => {
  const xls = readFileSync(join(AQUI, "datos", "estado-sintetico-davibank.xls"));
  const r = await convertir("estado.xls", xls), g = r.grupos[1];
  assert.equal(nombreDelExcel(r, g), "Davibank_CR43012300004444555566_USD_2026-02-01_a_2026-02-04.xlsx");
  const libro = leerLibroXLSX(excelParaOdoo(g.movimientos), { fechasComoTexto: true });
  assert.deepEqual([libro.length, libro[0].nombre, libro[0].filas[0]], [1, "Sheet2", ["fecha", "documento", "debe", "haber", "detalle"]]);
  assert.equal(libro[0].filas.length, 5);
  const [fecha, documento, debe, haber] = libro[0].filas[1];
  assert.deepEqual([fecha, documento, typeof debe, haber], ["01/02/2026", "900000", "number", ""], "fecha como fecha, documento como texto, monto como número");
  // las mismas filas entran al importador de Extractos (débito = sale del banco) y cuadran con su saldo
  const i = interpretar(filasParaExtractos(g.movimientos));
  assert.deepEqual([i.movimientos.length, i.cuadra, i.saldoInicial, i.movimientos[0].monto > 0, i.movimientos[1].monto < 0], [4, true, 8000, true, true]);
});

test("API: convertir devuelve el resumen por cuenta con su diario sugerido, el Excel se descarga y el estado entra a Extractos por el camino de siempre", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs"); const { tmpdir } = await import("node:os");
  const { BaseDeDatos } = await import("../src/servicio/db.js");
  const { Corridas } = await import("../src/servicio/corridas.js");
  const { crearApi } = await import("../src/servicio/api.js");
  const { mismaCuenta } = await import("../src/servicio/extractos.js");
  assert.equal(mismaCuenta("CR43012300004444555566", "CR43 0123 0000 4444 5555 66"), true);
  assert.equal(mismaCuenta("456789_CRC", "CR05010200009123456789"), true, "los últimos dígitos del IBAN");
  assert.equal(mismaCuenta("456789", "CR05010200009123456780"), false);
  assert.equal(mismaCuenta("", "CR05010200009123456789"), false);

  const raiz = mkdtempSync(join(tmpdir(), "oficina-ec-"));
  const inst = { "res.company": [{ id: 1, name: "Ceiba", currency_id: [1, "CRC"] }], "res.currency": [{ id: 1, name: "CRC" }, { id: 2, name: "USD" }],
    "account.account": [{ id: 10, code: "1-01-02", name: "Banco colones", account_type: "asset_cash", company_ids: [1] }, { id: 11, code: "1-01-03", name: "Banco dólares", account_type: "asset_cash", company_ids: [1] }],
    "account.journal": [{ id: 7, name: "Davibank colones", type: "bank", company_id: [1, "Ceiba"], default_account_id: [10, "Banco colones"], currency_id: false, bank_acc_number: "CR21012300001111222233" },
      { id: 8, name: "Davibank dólares", type: "bank", company_id: [1, "Ceiba"], default_account_id: [11, "Banco dólares"], currency_id: [2, "USD"], bank_acc_number: "CR43 0123 0000 4444 5555 66" }],
    "account.move": [], "account.move.line": [] };
  writeFileSync(join(raiz, "sim.json"), JSON.stringify(inst));
  const db = new BaseDeDatos(":memory:"), cfg = { ODOO_SIMULADO: "sim.json", EXTRACTOS_TECNODEM: "no" };
  const corridas = new Corridas({ db, cfg, raiz, raizProyecto: join(AQUI, "..") });
  const srv = crearApi({ db, corridas, programador: null, director: null, cfg, raiz });
  await new Promise(ok => srv.listen(0, ok));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const post = (p, cuerpo) => fetch(url + p, { method: "POST", headers: { "Content-Type": "application/json", "X-Quien": "victor" }, body: JSON.stringify(cuerpo) });
  const archivo = { nombre: "estado.xls", base64: readFileSync(join(AQUI, "datos", "estado-sintetico-davibank.xls")).toString("base64") };
  try {
    assert.equal((await fetch(url + "/api/extractos/bancos").then(r => r.json())).length, 12);
    const r = await post("/api/extractos/convertir", { archivo }).then(x => x.json());
    assert.deepEqual([r.banco, r.total, r.grupos.map(g => [g.clave, g.diarioSugerido, g.movimientos.length, g.ultimos.length, g.excel])],
      ["davibank", 154, [["CR21012300001111222233_CRC", 7, 60, 5, "Davibank_CR21012300001111222233_CRC_2026-02-01_a_2026-02-27.xlsx"], ["CR43012300004444555566_USD", 8, 4, 0, "Davibank_CR43012300004444555566_USD_2026-02-01_a_2026-02-04.xlsx"]]]);
    assert.equal(db.auditoria().filter(a => a.accion === "convertir").length, 1);
    const x = await post("/api/extractos/convertir/excel", { archivo, grupo: "CR43012300004444555566_USD" }).then(x => x.json());
    assert.equal(leerLibroXLSX(Buffer.from(x.base64, "base64"))[0].filas.length, 5);
    assert.equal((await post("/api/extractos/convertir", { archivo: { nombre: "x.pdf", base64: Buffer.from("%PDF-1.4 roto").toString("base64") } })).status, 400);
    // «Subir un extracto» con el .xls del banco: elige la cuenta del estado por el número del diario
    const v = await post("/api/extractos/vista-previa", { diarioId: 8, archivo }).then(x => x.json());
    assert.deepEqual([v.total, v.cuadra, v.saldoInicial, v.estadoDeCuenta], [4, true, 8000, { banco: "davibank", bancoNombre: "Davibank", grupo: "CR43012300004444555566_USD" }]);
    const imp = await post("/api/extractos", { diarioId: 7, archivo, grupo: "CR21012300001111222233_CRC", comoEstado: true }).then(x => x.json());
    assert.deepEqual([imp.nuevos, imp.extracto.movimientos, imp.extracto.formato, imp.extracto.cuadra], [150, 150, "davibank-xls", 1]);
    const otra = await post("/api/extractos", { diarioId: 7, archivo, grupo: "CR21012300001111222233_CRC", comoEstado: true }).then(x => x.json());
    assert.deepEqual([otra.nuevos, otra.repetidos], [0, 150], "subir dos veces el mismo estado no duplica movimientos");
    assert.equal(db.auditoria().filter(a => a.accion === "importar").length, 2, "cada importación queda en la auditoría de la Oficina; en Odoo no se escribe nada");
  } finally { srv.close(); }
});
