# CLAUDE.md — Oficina IASIMA (TheOffice)

Guía para Claude Code (local, cloud sessions o Duet) al trabajar en este repositorio.
Prioridades, estado y próximos entregables: ver @PRIORIDADES.md.

## Qué es

Oficina de agentes que operan Odoo (factura electrónica, cuentas, bancos, cierre, Hacienda)
**desde fuera de la plataforma**. Un solo proceso Node: base SQLite (`data/oficina.db`), calendario
de corridas, API JSON (`/api/*`) y app web con la oficina 2D. Multitenencia: un inquilino por firma,
cada uno con su Odoo, base, reglas, calendario y Director.

Detalle funcional: `README.md`. Uso diario: `GUIA.md`. Hosting: `DESPLIEGUE.md`.
Estado frente a la Biblia v1.0: `docs/estado-del-proyecto.md`. Bitácoras de pruebas reales: rama `log`, carpeta `logs/`.

## Comandos

```bash
npm install                                   # única dependencia: nodemailer
npm test                                      # node --test test/*.test.js (146 pruebas, sin tocar Odoo)
ODOO_SIMULADO=test/simulado/instancia.json npm run recepcion   # agente contra un Odoo de mentira
npm run servicio                              # app en http://localhost:4180
npm run simulado                              # regenera la instancia simulada
```

Node ≥ 20. Módulos ES (`"type": "module"`), salvo `src/director-core.cjs`.

## Mapa del código

- `src/agents/` — un archivo por agente: recepcion, conciliacion, cuentas, comunicacion, diagnostico,
  recurrentes, bancos, extractos, documentos, cierre, estados, controles, cambiario, diferidos,
  depreciacion, cartera, datos, hacienda.
- `src/servicio/` — servidor: `index.js` (arranque), `api.js`, `db.js`, `programador.js` (calendario),
  `seguridad.js`, `inquilinos.js`, `director-llm.js`, `asientos.js`, `hacienda.js`, `autonomia.js`, `plugin.js`.
- `src/lib/` — utilidades contables (meses, tipo de cambio, comprobantes, extractos, zip).
- `src/odoo.js` / `src/odoo-simulado.js` — cliente de Odoo real y simulado.
- `src/clasificador.js` — clasificación de cuentas según la guía de Victor (`docs/guia-clasificacion-cuentas.md`).
- `plugin/oficina-hacienda/` — plugin (skill + MCP) que deja el borrador del IVA en TRIBU-CR.
- `ui/` — app web y plantilla de la oficina 2D. `test/` — pruebas y Odoo simulado.

## Reglas que no se negocian

1. **Repositorio público.** Nunca escribir nombres de clientes, cédulas, montos reales ni credenciales
   en código, pruebas, commits, logs o PR. Usar "compañía A/B", datos del simulado o montos ficticios.
2. **Nada escribe en Odoo ni envía correos sin aprobación de una persona.** La escritura queda detrás de
   `PERMITIR_ESCRITURA_ASIENTOS=si` / `PERMITIR_ESCRITURA_CUENTAS=si`; no cambiar esos valores por omisión.
3. **El Director solo lee y propone.** Sus herramientas no escriben en Odoo ni envían correo.
4. **Lógica contable determinista.** El modelo de lenguaje no calcula impuestos ni asientos; los agentes sí.
5. **Montos en colones con los campos `*_signed` de Odoo**; nunca sumar dólares como colones.
6. **Presentar ante Hacienda es siempre de la persona.** El plugin prepara y relee; no presenta.

## Trabajo en sesiones en la nube

- Las sesiones en la nube no tienen credenciales de Odoo: trabajar y probar con `ODOO_SIMULADO`.
- Un entregable = una rama + un PR a `main`. CI (`.github/workflows/pruebas.yml`) debe quedar en verde.
- No mezclar a `main` sin aprobación de Memo. Memo y David cambian; Victor prueba con datos reales.
- Cada corrección nace de un hallazgo del log: citar el número de error (p. ej. «Error 27») en el commit y el PR,
  y agregar la prueba que lo reproduce antes del arreglo.
- Al cerrar la sesión, actualizar la sección «Estado» de `PRIORIDADES.md` (qué quedó hecho, qué sigue, bloqueos).
