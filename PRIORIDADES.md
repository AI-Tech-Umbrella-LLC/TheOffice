# Prioridades — Oficina IASIMA (TheOffice)

> Uno de los **3 proyectos prioritarios** de Memo (TheOffice, Cartera Plus, AuraCare).
> Objetivo: dejarlo listo lo antes posible. Este archivo lo leen Claude Code y Duet para saber dónde estamos.
> Los entregables están en orden; los marcados *(propuesta)* esperan confirmación de Memo.

## Estado (14-dic-2026)

- `main` al 14-dic: servicio web multi-inquilino, 18 agentes, Director con modelo de lenguaje, aprobaciones,
  auditoría, ambientes, usuarios con contraseña, plugin «Oficina Hacienda» 0.6.0. **146 pruebas en verde.**
- Bitácoras de Victor integradas a `main` en `logs/` (PR #2, 14-dic). Victor sigue anotando en la rama `log`
  con la numeración de siempre; lo nuevo se integra con un PR por tanda.
- Comparación piloto del IVA 150 (11-dic): la compañía piloto y las 4 entidades del grupo coinciden al colón;
  los casos complejos revelan los errores 27–38.
- En revisión: Error 28 (juez de cero ventas), rama `fix/error-28-cero-ventas`, 147 pruebas en verde.
- Bloqueado: escritura en Odoo (hasta que TecnoDEM confirme el ambiente de pruebas) y envío real de correo (SMTP).

## Próximos entregables (en orden)

Orden propuesto por Victor el 13-dic: primero lo que puede llevar a declarar un monto equivocado sin aviso.

1. **Juez — regla de cero ventas** (Error 28): compras o ingresos del mes en asientos del diario con cero ventas
   facturadas → rojo, con la observación «posibles ventas registradas fuera de facturas». Protege mientras se resuelve el 27.
   *En revisión (rama `fix/error-28-cero-ventas`).*
2. **Alerta de compras inusuales o de partes relacionadas** (Error 31) antes de tomarlas como crédito.
3. **Compras que no son comprobante electrónico** (Error 30): filtrar o marcar en rojo las que no tienen consecutivo de 20 dígitos.
4. **Ventas por asiento resumen** (Error 27, pedido de Victor): reconocer como ventas del mes los asientos
   manuales de ingresos con IVA por pagar; tomar base e IVA por tarifa de las cuentas; si no se puede
   determinar la tarifa, preparar con observación y semáforo rojo. Incluir asientos de ajuste de IVA.
5. **Compras y ventas sin IVA sin clasificar** (Errores 32–33): pedir la clasificación y guardarla como regla por proveedor/cliente.
6. **Ficha IVA por cliente** (Errores 34 y 36): ventas del año anterior por tarifa, respuesta sobre destino de compras, prácticas del contador.
7. **Plugin — rectificaciones** (Errores 35 y 38): fijar cada campo de selección según la ficha; documentar que no hay borrador.
8. **Comparador — casilla #637** (Error 29): comparar contra `cex + c0cd`. Al final: es un aviso falso y no cambia el impuesto.

Agregados por Victor el 13-dic (sin orden asignado todavía):

- **Reporte de Odoo** (Error 37): la fila «TOTAL» duplicada en los resúmenes de impuestos y la regla de redondeo de las bases con ,50.
- **Agente Cierre** (pendiente del log del 8-dic): no aplica la proporción de crédito; el resultado no coincide con la declaración presentada.

## Definición de terminado *(propuesta)*

TheOffice está «listo» cuando:
- La declaración 150 que prepara la Oficina coincide al colón con lo presentado en los casos piloto, incluidos los complejos (etapa 3), o los marca en rojo con la causa.
- Las 8 correcciones del log del 11-dic están en `main`, cada una con su prueba.
- Está desplegado en un host fijo (no túnel) y Victor lo usa en su ciclo mensual sin intervención técnica.

## Decisiones pendientes de Memo

1. **Local o nube** como forma oficial de operación (el código soporta ambas).
2. **Principio 7**: reescribirlo como «el modelo de lenguaje solo lee y propone; la lógica contable es determinista».
3. **Repositorio público con datos de prueba en el historial**: pasarlo a privado o reescribir el historial
   (Victor propone valorar pasarlo a privado, 13-dic).
4. Host de producción: Railway (de pago), Fly.io o Render.

## Bitácora de sesiones

Cada sesión agrega una línea al cerrar: fecha · qué quedó hecho · PR · qué sigue · bloqueos.

- 12-dic-2026 · Se crea este archivo y `CLAUDE.md` a partir del estado del repositorio y del log del 11-dic.
- 14-dic-2026 · PR #2 integrado: bitácoras en `logs/`. Entregables reordenados según Victor (13-dic) y agregados el Error 37
  y el pendiente del agente Cierre. Error 28 en PR, con prueba del agente y del juez. Sigue: Error 31. Bloqueos: los mismos.
