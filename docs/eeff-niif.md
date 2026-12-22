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

Hojas: Resumen Ejecutivo, ESF, ERI, ECP, EFE, Notas (una sola hoja), Conciliaciones, Checklist, Validaciones y Base
maestra. Los estados toman cada cifra con `SUMIF` sobre la columna de rubro de la base maestra; las notas referencian
la fila de cada cuenta; las conciliaciones y validaciones son fórmulas sobre las celdas de los estados; el checklist
cuenta los ERROR de Validaciones. Verificado con LibreOffice: 418 fórmulas recalculadas, 0 diferencias contra los
valores guardados en caché. Montos sin decimales (`#,##0;(#,##0);"-"`), fechas «DD mes AAAA».

## Pendiente para versiones siguientes

- Antigüedad de cuentas por cobrar y matriz de pérdida crediticia esperada desde `account.move` (hoy queda como texto por completar).
- Porción corriente de los préstamos a largo plazo (NIC 1) con tablas de pago (ficha o archivo).
- Portada con la imagen de Grupo SIMA (hoy el libro no lleva imagen; se puede agregar al escritor xlsx).
- Flujo de efectivo con intereses e impuesto pagados por separado (NIC 7 §31–35) cuando se tengan las cuentas identificadas.
- Carril alterno (clientes fuera de Odoo): balance de comprobación subido en CSV como insumo de la base maestra.
