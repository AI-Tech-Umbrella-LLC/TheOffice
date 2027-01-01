# Prioridades — Oficina IASIMA (TheOffice)

> Uno de los **3 proyectos prioritarios** de Memo (TheOffice, Cartera Plus, AuraCare).
> Objetivo: dejarlo listo lo antes posible. Este archivo lo leen Claude Code y Duet para saber dónde estamos.
> Los entregables están en orden; los marcados *(propuesta)* esperan confirmación de Memo.

## Estado (30-dic-2026) — bitácora de Victor del 30-dic (Errores 66–86)

Tres entregables apilados (cada rama sale de la anterior; se mezclan en este orden).

- **Agentes** (`fix/log-30dic-agentes`; Errores 68, 76, 77, 78, 80): el diferencial de los bancos en dólares leía el
  saldo en moneda en cero (Odoo solo entrega la suma de `amount_currency` agrupada por moneda) y proponía todo el saldo en
  libros como pérdida: ahora agrupa por moneda, y si el saldo en moneda llega en cero con saldo en libros no propone,
  avisa (76; mismo arreglo en el saldo en libros de Extractos). Diagnóstico reconoce las causas en español y en inglés
  (68). Recurrentes: el diferencial cambiario no es un gasto duplicado y solo avisa si los montos se parecen (77); los
  comercios de compra frecuente van aparte y un proveedor se puede marcar «no recurrente» (78). Salarios por pagar con
  saldo: Controles usa el criterio de Cierre, que ahora también reconoce «sueldos» y «acumulados» (80).

- **Hacienda** (`fix/log-30dic-hacienda`; Errores 70–75 y 82–85): el 101 se calcula solo con la tabla de tramos del
  periodo (`data/referencia/renta-tramos.json`; 2026: Decreto 45333-H) y admite créditos fiscales; sin tabla ni tarifa (o
  una 103 sin tarifa) el impuesto queda **pendiente** y «Aprobar (MH)» no deja aprobar, ni en rojo con nota (70). El
  acumulado de renta corta en el último día del mes de trabajo (73) y usa el ejercicio fiscal de cada compañía: la ficha
  manda, luego `fiscalyear_last_month` de Odoo, luego diciembre (75). Se avisa qué compañías con movimientos quedaron sin
  renta y por qué (74). Factor de crédito: valen las ventas por asiento del año anterior; con ventas sin tarifa deducible
  el factor queda pendiente (crédito esperado en cero, rojo), no en 100 % (83). Detalle de la declaración bajo su fila,
  con cerrar, y se cierra al filtrar (71, 72). La 270 muestra «Total informado», no «A pagar» (82). La última conexión
  del plugin se guarda en el ambiente (84). Horas en hora de Costa Rica y ejemplos sin repetir (85).
  *Al salir el decreto de tramos de cada año hay que agregar su tabla al archivo. La 102 sigue al 30 % general (las
  escalonadas de PYME, por validar).*
- **Cierre de mes, filtros, listas y Director** (`fix/log-30dic-cierre-filtros-director`; Errores 66, 67, 69, 79, 81
  y 86): el ítem «IVA del mes» se compara con el 150 preparado; si no calzan queda pendiente con los dos montos, la
  diferencia, cuánto de ella es IVA de compras sin comprobante y el aviso cuando los dos cálculos son de días distintos
  (67). Filtro por compañía con búsqueda aproximada en Hallazgos, Cierre de mes y Extractos; en Extractos las cuentas
  de cada cliente salen juntas (69, 86). Las listas largas dicen «80 de 119» y traen el botón para verlas todas; los
  agentes guardan en `cuantos` el total real de cada lista recortada (79). Textos sin nombres técnicos (81). Las
  conversaciones del Director llevan el nombre que les pone la persona y un tema o cliente (se propone solo si la
  primera pregunta nombra a una compañía), salen agrupadas y tienen buscador (66).

## Estado (1-ene-2027)

- **Convertidor de estados de cuenta** (`feat/convertidor-estados-de-cuenta`): el «Convertidor Universal» que la firma
  usa en el navegador pasa al servidor de la Oficina (`src/lib/estados-cuenta/`). Lee PDF, Excel (.xlsx y .xls binario),
  CSV y HTML de los 12 bancos, separa las cuentas y deja el Excel que importa Odoo (fecha, documento, debe, haber,
  detalle) o importa los movimientos a Extractos. Pantalla: Extractos → «Convertir un estado de cuenta del banco».
  Mejoras sobre el original: detección del banco por el encabezado, cuadre contra la columna de saldo del estado,
  avisos en vez de supuestos callados, Davibank con cualquier IBAN, Promerica sin perder movimientos, montos de Excel en
  texto, nombre del archivo con cuenta y periodo. Dependencia nueva: `pdfjs-dist` (solo extrae texto).
  *Falta: validar cada banco con estados reales (las pruebas son con estados inventados), reconocimiento de caracteres
  para PDF escaneados, y la lectura diaria del buzón (siguiente entregable; depende de qué buzón se lee y con qué
  credencial).*

## Estado (29-dic-2026) — bitácoras de Victor del 24 y 27-dic (Errores 39–65)

Cinco entregables apilados (cada rama sale de la anterior; se mezclan en este orden).

- **Entrada y Casos** (`fix/log-24dic-entrada-casos`; Errores 39–45): botón «Ver/Ocultar» en toda contraseña (39);
  «¿Olvidó su contraseña?» sin correo configurado ya no termina en «no está configurado»: la solicitud queda para un
  administrador, que la ve en Usuarios («pidió contraseña» y contador en el menú) y da una temporal (40 — el envío del
  enlace por correo sigue dependiendo de poner el SMTP en Railway); toda lista de compañías es un campo de búsqueda por
  aproximación, sin tildes ni orden de palabras (41 y corrección 5); el filtro «Receptor» busca por cualquier parte del
  correo, del nombre de la persona o de la compañía (42) y tiene × para limpiar (43); los frentes se llaman «Reclamar al
  proveedor» y «Revisar en la oficina» (44); «Qué pasó» de un tiquete dice «Es un tiquete electrónico, no se puede
  registrar en la contabilidad» (45).

- **Aprobaciones → Asientos** (`fix/log-27dic-aprobaciones`; Errores 46–49 y 52–56): al diferencial cambiario sin cuentas
  se le sugiere la que usan los demás clientes (número, nombre y tipo) y se usa o se crea desde la misma tarjeta, por el
  flujo de «Cambios al plan de cuentas» (crear en Odoo sigue pidiendo `PERMITIR_ESCRITURA_CUENTAS`); la elección se recuerda
  el mes siguiente (46). Cada línea trae el número de su cuenta (47). Los pagos pendientes del cierre se buscan en los
  extractos: si el pago está, el asiento toma su fecha y su banco; si no aparece o no hay extractos se propone igual con su
  aviso (créditos fiscales → verificar en la OVi con el plugin), y la autonomía no aprueba sola lo que no aparece; el pago
  de una obligación ya no se confunde con un cargo del banco (48). Aviso de los estados de cuenta que faltan (49). Filtros
  por tipo, compañía y número (52). Cuentas en dólares: US$ y su equivalente en colones al tipo de cambio de Odoo, también
  en el asiento que va a Odoo; el informe de Extractos usa el signo de cada banco (53). «Sí, registrarlo como se propone»
  para transferencias propias, intereses y cargos (pide `PERMITIR_ESCRITURA_ASIENTOS`) (54). Aprobar, rechazar, cambiar
  fecha o cuenta de varios a la vez (55). Los obsoletos dicen por qué y van aparte (56). 182 pruebas.

- **Correos** (`fix/log-27dic-correos`; Errores 50 y 58–60): Comunicación redacta dos clases de piezas: **avisos al
  cliente** (uno por buzón, solo lo que el cliente resuelve con su proveedor: tiquetes, rechazados, facturas a nombre de
  otra cédula, XML dañado), con «qué pasó» y «qué hacer» en llano en vez del texto técnico de Odoo (59), y **temas
  internos** (uno por causa, para la oficina: periodos fiscales, impuestos que no existen, proveedores duplicados, cuentas
  obsoletas, unidades de medida, errores del programa), que ya no van al buzón del cliente (60). La pestaña tiene esos dos
  apartados, agrupa por cliente y filtra por cliente y proveedor (50). El mismo buzón en dos dominios: Recepción lo
  detecta, en Correos se confirma cuál es el vigente (queda en `data/dominios.json` del ambiente, además de
  `RECEPTORES_DOMINIOS`), lo no enviado al dominio viejo queda obsoleto y la corrida siguiente une los casos; un borrador
  que la corrida ya no redacta deja de estar pendiente (58). Casos muestra la causa y qué hacer (59). 183 pruebas.
  Opcional: `COMUNICACION_INTERNO_A` (buzón de la oficina para los temas internos; si falta, usa `REPORTE_PARA` o se leen
  en la Oficina).

- **Cierre de mes y generales** (`fix/log-27dic-cierre-de-mes`; Errores 51, 57 y 61–64): leyenda de símbolos, el título
  completo al pasar por cada columna abreviada, «Decl. IVA» e «IVA del mes» en vez de dos «IVA», y Recurrentes evalúa el
  mismo mes que Cierre con la base congelada (por eso su columna salía en «?» para todas) (61); «ver» abre el detalle debajo
  del renglón del cliente, con botón de cerrar (62); la columna de la compañía queda fija al correr a la derecha (63);
  «Cerrar el mes» apagado mientras haya pendientes, con el porqué al lado, y todo botón apagado se ve apagado (64);
  encabezado de la página y títulos de columna fijos en todas las listas (51); «(MH)» en los botones de Hacienda que
  aprueban, autorizan, rectifican o registran algo ante el Ministerio (57). 183 pruebas.

- **Renta 101, 102 y 103** (`feat/log-27dic-renta-101-103`; Error 65): el acumulado de renta sale en el formulario que le
  toca al contribuyente, como en Odoo: por el tipo de identificación del contacto de la compañía (cédula física, DIMEX o
  NITE → 101; cédula jurídica → 102), o lo que diga la ficha del cliente, que manda (la persona pública, 103, se fija ahí).
  Filtro y descripción con los tres. A la persona física y a la pública no se les aplica el 30 % de sociedades: el
  impuesto queda en cero y por validar hasta que el contador ponga la tarifa en Ajustes (la tabla por tramos no se
  supone). Si el formulario de una compañía cambia, la declaración preparada pasa al nuevo con sus ajustes. 184 pruebas.
  *Por confirmar con Victor: qué es exactamente «persona pública» para el 103 y si hace falta detectarla sola.* El plugin
  (0.8.0) sigue filtrando 150, 270 y 102 en su herramienta de pendientes: no carga renta en el portal.

## Estado (22-dic-2026)

- Repo en `AI-Tech-Umbrella-LLC/TheOffice` (transferido el 21-dic; `memogrg/TheOffice` redirige). `main` protegido: PR + check
  `pruebas` verde. Railway en el workspace «AI Tech Umbrella», mismo servicio y URL; despliega `main` (ya sin commit fijado).
- PR #21 (David): ficha `excluida` (compañías de prueba fuera de Hacienda) y las particularidades de la ficha se funden.
- **Rectificativas con doble autorización** (pedido de Victor, 22-dic; rama `feat/rectificativas-doble-aprobacion`): desde
  una presentada → «Rectificar…» con motivo; la Oficina recalcula ese periodo para esa compañía (`--mes`, `--empresa`) sin
  mover el periodo de trabajo; la rectificativa queda ligada a la original (acuse, cifras de las dos versiones); dos personas
  distintas con sesión la autorizan; solo entonces el plugin (0.8.0) toca «Rectificar» en el portal y la digita; presentar
  sigue siendo el clic de la persona. 160 pruebas. *En `main` (PR #23).*
- **Estados financieros NIIF** (encargo de Victor, 22-dic; rama `feat/eeff-niif`): la metodología del «Prompt para estados
  financieros NIIF» dentro de la Oficina: base maestra única desde Odoo, ESF/ERI/ECP/EFE comparativos, notas por rubro con la
  norma, diez controles en ₡0, redondeo controlado, checklist, ficha EEFF por cliente y libro Excel con fórmulas a la base
  maestra (verificado con LibreOffice). Pestaña «Estados NIIF»; agente `eeff --empresa --corte --comparativo`. 166 pruebas.
  *En `main` (PR #24).*
- **EEFF, segunda vuelta** (rama `feat/eeff-niif-2`): antigüedad de CxC y pérdida esperada desde las facturas de Odoo
  (tasas de la ficha o de la firma) con la nota que compara contra la estimación registrada; porción corriente de
  préstamos desde la ficha (filas derivadas en la base maestra, nota NIC 1 §69); portada Grupo SIMA en el libro; carril
  alterno con balance de comprobación en CSV para clientes fuera de Odoo (QuickBooks/Excel), mismos controles y mismo
  libro. 168 pruebas; 437 fórmulas verificadas con LibreOffice. Detalle en `docs/eeff-niif.md`. *En `main` (PR #25).*
- **Director lanza `eeff`** (rama `feat/director-eeff`): `correr_agente` acepta `eeff` con `empresa` (obligatoria), `corte` y
  `comparativo`; `hallazgos eeff` resume la última corrida y lista los paquetes preparados. 169 pruebas. *En `main` (PR #26).*
- **Dominio propio**: `https://oficina.aitechumbrella.com` (CNAME en Squarespace, `IASIMA_DOMINIO` en Railway); la
  Oficina IASIMA se sirve sin `/t/iasima/`. La URL de Railway sigue viva.
- **Entrada y archivo del plugin** (rama `fix/entrada-primera-vez`): la pantalla de entrada mostraba el bloque «Primera
  vez» siempre (no leía `conClaves` del 401); ahora solo cuando el servidor dice que no hay contables con contraseña.
  `POST /api/usuarios/:id/plugin`: un contable con sesión emite el token de otro contable y descarga su
  `oficina-hacienda.json`; el propio también se descarga al crear el token. 170 pruebas. *En `main` (PR #27).*
- **Balance en .xlsx y aviso de arranque** (rama `feat/balance-xlsx-y-avisos`): el carril alterno de EEFF acepta el
  libro de Excel directo (encabezados en cualquier fila); el aviso «Sin SERVICIO_TOKEN: acceso remoto bloqueado» ya
  no sale cuando hay contables con contraseña (era falso en producción). 171 pruebas. *En `main` (PR #28).*
- **EFE NIC 7 §31–35** (rama `feat/efe-nic7-intereses-impuesto`): intereses pagados e impuesto a las ganancias pagado
  como líneas propias (gasto − acumulado por pagar), subtotal «efectivo generado por las operaciones»; rubros nuevos
  `interesesPorPagar`, `impuestoRentaPorPagar` e `intereses` (ERI). 172 pruebas; Excel verificado con LibreOffice. *En `main` (PR #29).*
- **Directorio central y acceso por ambiente** (pedido de David, 22-dic; rama `feat/directorio-multitenant`): una
  cuenta por persona (`inquilinos/directorio.db`) con membresías por ambiente y rol; rol **administrador** (crea
  ambientes, da/quita acceso, entra a todos); sesión única para todos los ambientes; el selector y el cambio de
  ambiente respetan el acceso («Sin acceso» con los suyos si llega por URL); un token del plugin vale en todos los
  ambientes de su dueño; al crear un ambiente entran administradores y contables. Migración automática una sola vez
  desde la tabla `usuarios` de cada ambiente (contraseñas y tokens conservados; los contables con contraseña de hoy
  quedan administradores). **Entrada de la firma** en la raíz con `FIRMA_NOMBRE` («Oficina · AI Tech Umbrella»):
  entrar y elegir ambiente; cada ambiente en `/t/<id>/` con su marca. 175 pruebas; smoke tests de la UI con Playwright.
  *En `main` (PR #30 + #31, que arregló un import que faltaba en el arranque; `test/arranque.test.js` levanta el servicio
  de verdad). En producción: `FIRMA_NOMBRE=AI Tech Umbrella`, sin `IASIMA_DOMINIO`; IASIMA en `/t/iasima/`.*
- **¿Olvidó su contraseña?** (rama `feat/recuperar-contrasena`): enlace de 30 minutos al correo, un solo uso, máximo 3
  por hora, misma respuesta exista o no el correo; al usarlo se define la nueva, se cierran las sesiones y la persona
  queda dentro. Funciona en los ambientes y en la entrada de la firma. Requiere SMTP en Railway. 178 pruebas.

## Estado anterior (18-dic-2026)

- `main` al 18-dic (`2b93627`): integradas las correcciones de la revisión de Victor del 15-dic. **157 pruebas en verde.**
  - PR #14 (Error 30): IVA de importaciones (agencia aduanal o DUA) como crédito candidato, autorrepercusión aparte.
  - PR #19 y #20 (David): arrastre de DUA y «otros cargos» de la agencia como IVA del DUA, vía ficha.
  - PR #15 (Error 31): relacionadas y exclusiones «por decisión del cliente» desde la ficha; rojo solo si cambia el resultado o es
    grande. Un documento excluido por el cliente tampoco entra como crédito de importación.
  - PR #16: con derecho pleno el factor es 100.
  - PR #17: el cierre de mes aplica el factor de crédito al IVA del mes.
- Pendiente de una persona: volver a correr Hacienda en las 4 compañías que mostraban factor 100,01, para recalcular sus declaraciones.
- Bitácoras de Victor: siguen en la rama `log`; lo nuevo se integra con un PR por tanda.
- Ninguna compañía tiene ficha de IVA guardada todavía; Victor carga el factor de la compañía piloto.
- Bloqueado: escritura en Odoo (hasta que TecnoDEM confirme el ambiente de pruebas) y envío real de correo (SMTP).

## Próximos entregables (en orden)

Orden propuesto por Victor el 13-dic: primero lo que puede llevar a declarar un monto equivocado sin aviso.

1. **Juez — regla de cero ventas** (Error 28). *En `main` (PR #6).*
2. **Alerta de compras inusuales o de partes relacionadas** (Error 31) antes de tomarlas como crédito.
   *En `main` (PR #9 y #15): una factura ≥ 50 % de las compras del mes (y ≥ ₡1 M) → rojo; una relacionada de la ficha → amarillo, o rojo si cambia el resultado.*
3. **Compras que no son comprobante electrónico** (Error 30). *En `main` (PR #8 y #14): las compras sin clave (`e_key`) se apartan del 150
   (sin crédito), el juez las anota en amarillo con ejemplos y siguen yendo al 270.*
4. **Ventas por asiento resumen** (Error 27, pedido de Victor). *En revisión: sin facturas de venta, los asientos con ingreso
   e «IVA por pagar» entran al 150 con la tarifa deducida (IVA ÷ base); sin tarifa única quedan fuera y en rojo con el reparto
   sugerido si todo el IVA fuera al 13 %; con facturas además, no entran y se avisa. Los asientos manuales que tocan el IVA
   sin ingresos (ajustes de IVA no acreditable) se listan en la observación «ajustes-iva». En IASIMA 2026-09 hay 13 asientos
   resumen en 11 compañías: 3 son al 13 % puro, los demás mezclan gravadas y sin IVA (gasolineras, servicios médicos).*
5. **Compras y ventas sin IVA sin clasificar** (Errores 32–33). *En revisión (`fix/error-32-33-sin-iva-sin-clasificar`): las líneas de
   factura sin impuesto se agrupan por tercero y el juez las pide (amarillo); la regla se guarda en la ficha (`guardar_ficha_iva` →
   `sin_iva.proveedores` / `sin_iva.clientes`, por cédula o id, `*` = todos: ex, 0sd, 0cd, exo) y la próxima corrida las lleva a su
   casilla; la misma regla reclasifica el «Exento» de Odoo de ese tercero (Error 33).*
6. **Ficha IVA por cliente** (Errores 34 y 36). *En revisión (`fix/error-34-36-ficha-iva`): `guardar_ficha_iva` acepta
   `ventas_anio_anterior` (por tarifa; manda sobre Odoo para la proporción), `destino_compras` (si/no) y `ventas_exentas_fijas`
   (práctica del contador, entran a vex con observación).*
7. **Plugin — rectificaciones** (Errores 35 y 38). *En la misma rama: la referencia de casillas fija la pregunta «¿Conoce a qué tipo de
   ventas destinó las compras?» con `extra.destinoCompras` (nunca el valor por defecto) y documenta que la rectificación no tiene borrador
   (se digita, se relee, `registrar_carga` sin guardar, Cancelar). Plugin 0.6.1.*
8. **Comparador — casilla #637** (Error 29). *En revisión: `cex` leído del portal se compara contra `cex + c0cd`.*

Agregados por Victor el 13-dic (sin orden asignado todavía):

- **Reporte de Odoo** (Error 37): la fila «TOTAL» duplicada sale solo en la exportación a Excel del módulo de TecnoDEM; Victor ya lo
  reportó (15-dic). Además, la «Base imponible (calc)» de ese resumen es IVA ÷ tarifa, no la suma de las bases. La Oficina no usa ese
  reporte (arma desde los apuntes), así que no hay cambio de código.
- **Redondeo de bases con ,50** (Error 37): *espera la regla.* La contadora va a describir cómo digita esas bases en el portal; esa práctica será la regla del comparador.
- **Agente Cierre** (pendiente del log del 8-dic): *en `main` (PR #17).*
- **Arrastre de DUA** y **«otros cargos» de la agencia aduanal** (revisión de Victor, 15-dic): *en `main` (PR #19 y #20, David).*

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
- 14-dic-2026 (sesión de David) · Errores 29, 30, 31 y 27 en cuatro ramas encadenadas (una por entregable, cada una con su
  prueba; 148 en verde), listas para PR en ese orden. Sigue: Errores 32–33 (compras y ventas sin IVA sin clasificar), ficha
  IVA (34/36), Cierre con proporción (log 8-dic). Bloqueos: los mismos; las ramas se suben desde la PC de David.
- 14-dic-2026 (misma sesión) · PR #7–#10 abiertos con CI en verde. Errores 32–33 en `fix/error-32-33-sin-iva-sin-clasificar` (149 pruebas).
  Sigue: ficha IVA (34/36: ventas del año anterior por tarifa y la respuesta sobre destino de compras), Cierre con proporción.
- 14-dic-2026 (misma sesión) · Errores 34, 35, 36 y 38 en `fix/error-34-36-ficha-iva` (150 pruebas), sobre la rama 32-33.
  Sigue: Cierre con la proporción de la ficha (log 8-dic), Error 37 (reporte de Odoo), redondeo de bases con ,50.
- 16-dic-2026 (Atlas) · Revisión de Victor (15-dic) y propuestas aprobadas por Memo: PR #14 (Error 30, importaciones), #15 (Error 31,
  relacionadas en la ficha), #16 (factor en 100,01) y #17 (Cierre con proporción), cada uno con su prueba. Error 37: TecnoDEM avisado;
  el ,50 espera la regla de la contadora. Sigue: integrar con el sí de Memo (#14 y #15 chocan), volver a correr Hacienda en las 4
  compañías con 100,01, arrastre de DUA. Bloqueos: los mismos.
- 18-dic-2026 (Atlas) · Integrados a `main` el arrastre de DUA de David (PR #19 y #20) y el Error 31 (PR #15), con el choque entre ambos
  resuelto en la rama del #15 (157 pruebas). Sigue: volver a correr Hacienda en las 4 compañías con 100,01; regla del ,50 cuando la
  contadora la describa; asiento de liquidación del IVA con la parte no acreditable a gasto. Bloqueos: los mismos.
