# Estados financieros NIIF con control de integridad

Implementa en la Oficina la metodología de la firma para estados financieros bajo NIIF completas («Prompt para
estados financieros NIIF», dic-2026): base maestra única, cuatro estados comparativos, notas con la norma citada,
diez controles con diferencia permitida ₡0 y libro Excel con fórmulas. Pestaña **Estados NIIF**; agente `eeff`.

## Qué hace

| Fase | Dónde | Qué |
|---|---|---|
| 1 Base maestra | `src/lib/eeff.js` `baseMaestra` | Una fila por cuenta de Odoo con saldo a tres cortes (corte, comparativo, inicio del comparativo), débitos y créditos de los dos periodos, rubro NIIF, sección y monto de presentación. Todo lo demás se calcula de ahí. |
| 2 Validación de datos fuente | `baseMaestra` → `observaciones` | Balance de comprobación en cero por corte; saldos del lado contrario (caja, clientes, inventario, PPE acreedores; proveedores, préstamos, impuestos deudores); cuentas sin rubro; cuentas clasificadas por tipo que conviene confirmar; resultados de años anteriores sin trasladar. |
| 3 Estados | `estadosFinancieros` | ESF clasificado (corriente / no corriente / patrimonio), ERI (ingresos, costo, utilidad bruta, gastos, operativo, financiero, impuesto, neta, ORI), ECP (saldo inicial, traslado del resultado anterior, otros movimientos, resultado, saldo final por componente) y EFE indirecto NIC 7 (utilidad neta + depreciación ± capital de trabajo por rubro; inversión y financiamiento por variación de rubros; dividendos como débitos a resultados acumulados). Todos comparativos. |
| 4 Notas | `notasFinancieras` | Nota 1 general (ficha), 2 bases, 3 políticas (NIIF 15, NIC 2, 16, NIIF 16, 9/7, NIC 12, 19, 37, 21, 36, 7, 10), una nota por rubro con el detalle por cuenta, cuadro de movimientos de PPE, préstamos, tasa efectiva, riesgos financieros (NIIF 7), contingencias (NIC 37), hechos posteriores (NIC 10) y aprobación. Lo que no sale de la contabilidad queda como `[por completar: …]` hasta que la administración lo escriba en la ficha. |
| 5 Controles | `controlesDeIntegridad` | 1 ecuación contable (y base en cero), 2 ERI = ESF = ECP, 3 flujo (inicial + variación = final = ESF, sin partidas sin clasificar), 4 ESF vs notas, 5 ERI vs notas, 6 patrimonio, 7 PPE, 8 préstamos, 9 referencias de notas, 10 subtotales; control de redondeo; checklist; `definitivo` (sin ERROR) y `completo` (sin PENDIENTE). |

## Reglas de la firma que quedaron en código

- **Comparativos**: los intermedios contra el cierre anual anterior; los anuales contra el año anterior (`periodosDe`).
- **Resultado del período** = movimiento de las cuentas de resultados en el periodo **sin** los asientos de traslado al
  patrimonio (un asiento que toca a la vez cuentas de patrimonio y de resultados). Así da igual si Odoo cerró el año
  o no: lo pendiente de cerrar se presenta en Resultados acumulados (fila derivada de la base, NIC 1).
- **Redondeo**: cálculo con cifras completas; la base maestra en colones enteros; el residuo de cada corte (≤ ₡2) a la
  cuenta de menor materialidad, anotado en Validaciones. Un descuadre mayor no se absorbe: se reporta.
- **Vidas útiles**: muebles 10, cómputo 5, vehículos 10, inmuebles 50, equipo de estación 10 (texto de la política).
- **No se emite** versión definitiva con un control en ERROR; con revelaciones pendientes el libro dice BORRADOR.

## Clasificación de cuentas

`clasificarCuenta`: primero la ficha del cliente (`rubros`: código exacto, prefijo con `*` o texto del nombre),
después el `account_type` de Odoo afinado por el nombre (p. ej. `liability_current` + «préstamo» → obligaciones
financieras corrientes; `asset_fixed` + «depreciación» → depreciación acumulada). Las cuentas que quedan por
defecto en un rubro genérico salen marcadas **confirmar**. Los rubros válidos están en `RUBROS` y en la pantalla.

## El libro Excel (`src/servicio/eeff.js` `armarLibro`, escritor propio `src/lib/xlsx.js`)

Hojas: Portada (Grupo SIMA · 4001-8640 · info@sima.uno; la firma sale de la ficha), Resumen Ejecutivo, ESF, ERI, ECP,
EFE, Notas (una sola hoja), Conciliaciones, Checklist, Validaciones y Base maestra. Los estados toman cada cifra con
`SUMIF` sobre la columna de rubro de la base maestra; las notas referencian la fila de cada cuenta; las conciliaciones
y validaciones son fórmulas sobre las celdas de los estados; el checklist cuenta los ERROR de Validaciones. Verificado
con LibreOffice: 437 fórmulas recalculadas, 0 diferencias contra los valores guardados en caché. Montos sin decimales
(`#,##0;(#,##0);"-"`), fechas «DD mes AAAA».

## Segunda vuelta (22-dic)

- **Antigüedad de CxC y pérdida crediticia esperada (NIIF 9 §5.5.15).** El agente lee las facturas de cliente abiertas
  (`account.move` out_invoice/out_refund con saldo) y arma los tramos por días vencidos al corte (al día, 1–30, 31–60,
  61–90, 91–180, 181–365, >365). Las tasas salen de `ecl_tasas` en la ficha; si no hay, aplican las de la firma
  (0,5 / 1 / 3 / 10 / 25 / 50 / 100 %) y la nota lo dice. La nota de CxC compara la pérdida esperada con la estimación
  registrada (rubro `estimacionIncobrables`, cuentas con «incobrable», «estimación», «deterioro», «dudoso» en el nombre)
  y propone el ajuste; nada se contabiliza. Tabla con fórmulas en la hoja Notas.
- **Porción corriente de préstamos (NIC 1 §69).** La ficha lleva `prestamos` (JSON o CSV `cuenta;acreedor;operacion;
  tasa;garantia;vencimiento;porcion_corriente;porcion_corriente_anterior`). Con la porción corriente, la base maestra
  recibe dos filas derivadas por préstamo: resta en `obligacionesNoCorrientes` y suma en `porcionCorrienteLP`
  (pasivo corriente); la cuenta se busca por código o nombre y si no aparece, o la porción supera el saldo, queda
  observación. La nota de préstamos lista acreedor, operación, tasa, garantía y vencimiento.
- **Carril alterno: balance de comprobación en CSV o .xlsx** (`importarBalance`, `POST /api/eeff/importar`, sección al pie de
  la pestaña). Para clientes fuera de Odoo (QuickBooks, Excel). En un .xlsx la fila de encabezados puede estar en
  cualquier posición (se busca la que tenga «código» o «cuenta»); acentos y mayúsculas dan igual. Columnas `codigo; nombre; tipo; saldo_corte;
  saldo_comparativo; saldo_inicio` (deudor +, acreedor −), opcionales `debitos; creditos; debitos_anterior;
  creditos_anterior`. `tipo` acepta el tipo de Odoo o un alias en español (`tipoDeAlias`). Las cuentas de resultados
  pueden venir «por periodo» (acumulado del año a cada corte; la Oficina reconstruye el cierre implícito al inicio de
  cada año como traslado) o «acumulados» (nunca cerradas). «Revisar» muestra las cuentas y las sumas (tienen que dar
  cero) sin guardar nada. La compañía queda como cliente externo de EEFF (id propio ≥ 950000 en `fichas_eeff`, sin tocar
  las fichas de IVA, así Hacienda no le prepara declaraciones). El paquete, los controles y el libro son los mismos que
  desde Odoo; la prueba lo verifica con la misma contabilidad de juguete entregada como balance de QuickBooks.

## Desde el Director

Por chat: «prepará los estados NIIF de la compañía 7 al 2026-09» → `correr_agente` con `agente: eeff`, `empresa`
(obligatoria: una compañía a la vez), `corte` y `comparativo` opcionales (AAAA-MM). El Director solo lee y propone: el
paquete queda en la pestaña Estados NIIF, donde una persona lo revisa, completa la ficha y descarga el libro. «Cómo
quedaron los estados NIIF» → `hallazgos` con `agente: eeff` (totales, alertas, paquetes preparados con sus controles).

## Flujo de efectivo: intereses e impuesto pagados por separado (NIC 7 §31–35)

Dentro de operación el flujo va: utilidad neta + gasto por impuesto a las ganancias + gastos por intereses +
depreciación ± capital de trabajo = **efectivo generado por las operaciones**; luego **intereses pagados** y
**impuesto a las ganancias pagado** como líneas propias, y el neto de operación. Pagado = gasto del período − lo
que quedó acumulado por pagar (variación de los rubros `interesesPorPagar` e `impuestoRentaPorPagar`). Para que
funcione, las cuentas tienen que caer en los rubros correctos: en gastos, «intereses» → `intereses` (los demás
financieros → `gastosFinancieros`); en pasivos corrientes, «intereses por pagar» → `interesesPorPagar`,
«impuesto sobre la renta por pagar» → `impuestoRentaPorPagar`, y IVA, retenciones, municipales → `impuestosPorPagar`
(capital de trabajo). Si el plan del cliente nombra distinto, la ficha lo arregla con `rubros`. Los pagos parciales y
retenciones a favor (activos por impuestos) siguen en capital de trabajo.

## Pendiente para versiones siguientes

- Imagen (logo) en la portada: el escritor xlsx aún no incrusta imágenes.
- Calendario de pagos por préstamo (hoy la porción corriente se da como monto en la ficha).
