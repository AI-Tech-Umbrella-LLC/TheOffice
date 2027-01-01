// La API del servicio. node:http, sin framework: una tabla de rutas y JSON.
//
// Seguridad en esta fase: si SERVICIO_TOKEN está configurado (global o por inquilino), TODA
// petición a ese inquilino —lectura incluida— tiene que traer el token: como cabecera
// Authorization: Bearer <token>, o como cookie puesta por POST /api/entrar {token}. La app web
// pide el token una vez y lo guarda en cookie; la oficina 2D funciona con esa misma cookie.
// Quién decide se toma de la cabecera X-Quien (o del cuerpo, campo "quien"). El login por
// enlace mágico para receptores viene después; la API ya deja todo auditado con nombre.
import { temaDe } from "../lib/conversaciones.js";
import { createHmac, createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { enviarCorreo } from "../mailer.js";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, extname, normalize, sep } from "node:path";

const TIPOS = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };

import { resolverInquilino, marcaDe, validarAmbiente, leerAmbientes, guardarAmbientes, inquilinoDeAmbiente } from "./inquilinos.js";
import { Odoo } from "../odoo.js";
import { empaquetarPlugin, versionPlugin, NOMBRE_ARCHIVO } from "./plugin.js";
import { generarOficina } from "../oficina.js";
import { proponerRegla } from "./reglas.js";
import * as asientos from "./asientos.js";
import { saludOdoo } from "./salud.js";
import { conexiones } from "./conexiones.js";
import { esRemota, ipDe, Limitador, cabeceras, origenAjeno, esJSON, RUTAS_CON_SESION } from "./seguridad.js";
import { Directorio } from "./directorio.js";
import * as cambios from "./cambios.js";
import * as diferidosSrv from "./diferidos.js";
import * as extractosSrv from "./extractos.js";
import * as comprobantesSrv from "./comprobantes.js";
import * as autonomia from "./autonomia.js";
import * as hacienda from "./hacienda.js";
import * as eeffSrv from "./eeff.js";
import * as activosSrv from "./activos.js";
import * as cierreMes from "./cierreMes.js";
import { avance, calendario } from "../lib/diferidos.js";
import { canonizarCorreo, dominiosEquivalentes } from "../lib/correo.js";
import { extractosFaltantes } from "../lib/pagos-extracto.js";
import { diagnosticar } from "../agents/diagnostico.js";
import { equivalenciasDe, dominiosDeclarados, declararDominio, quitarDominio, parejasDeDominios } from "../lib/dominios.js";

// Un contexto por inquilino: { inquilino, db, corridas, programador, director, cfg, raiz }.
// Por compatibilidad también se acepta un solo contexto suelto (un inquilino "iasima").
export function crearApi(opciones) {
  const { contextos, raizProyecto, log = () => {}, agregarAmbiente = null, directorio: dirDado = null, firma = null } = normalizar(opciones);
  // El directorio central de personas (cuentas, contraseñas, tokens, membresías por ambiente). En las pruebas,
  // si no viene uno, se usa uno en memoria.
  const directorio = dirDado || new Directorio(":memory:");
  // La lista viva: un ambiente agregado desde la app entra sin reiniciar.
  const inquilinos = () => contextos.map(c => c.inquilino);
  const rutas = [];
  // Cada manejador recibe (q, params, cuerpo, quien, ctx) donde ctx es el contexto del inquilino.
  const ruta = (metodo, patron, fn, roles = ["contable"]) => rutas.push({ metodo, re: new RegExp("^" + patron.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), fn, roles });
  const AMBOS = ["contable", "receptor"];
  // Un receptor solo ve lo suyo: sus casos (por su correo) y los correos dirigidos a él.
  const esReceptor = ctx => ctx.usuario?.rol === "receptor";
  // El buzón del receptor, con el dominio canónico si hubo cambio de dominio (RECEPTORES_DOMINIOS):
  // quien entra con su correo nuevo ve también lo que llegó a la dirección vieja, y al revés.
  const buzon = ctx => canonizarCorreo(ctx.usuario?.correo, equivalenciasDe(ctx.cfg, ctx.raiz));

  // --- estado general
  ruta("GET", "/api/estado", (q, p, c, quien, ctx) => esReceptor(ctx) ? estadoReceptor(ctx) : ({
    ahora: new Date().toISOString(),
    usuario: ctx.usuario ? { id: ctx.usuario.id, correo: ctx.usuario.correo, nombre: ctx.usuario.nombre, rol: ctx.usuario.rol, administrador: Boolean(ctx.usuario.administrador), claveTemporal: Boolean(ctx.usuario.clave_temporal), ambientes: directorio.ambientesDe(ctx.usuario, inquilinos().map(i => i.id)) } : { rol: "contable", porToken: true },
    inquilino: marcaDe(ctx.inquilino), prefijo: ctx.prefijo || "", inquilinos: inquilinos().length,
    // personas que pidieron contraseña desde «¿Olvidó su contraseña?» y esperan a un administrador o contable de este ambiente
    solicitudesClave: directorio.solicitudesClave().filter(x => x.administrador ? (!ctx.usuario || ctx.usuario.administrador) : Boolean(directorio.rolEn(directorio.cuenta(x.cuenta_id), ctx.inquilino.id))).length,
    odoo: ctx.cfg.ODOO_SIMULADO ? { simulado: ctx.cfg.ODOO_SIMULADO } : { url: ctx.cfg.ODOO_URL, db: ctx.cfg.ODOO_DB },
    escrituraPermitida: String(ctx.cfg.PERMITIR_ESCRITURA || "").toLowerCase() === "si",
    acceso: { remota: ctx.remota === true, token: Boolean(ctx.cfg.SERVICIO_TOKEN), sesion: Boolean(ctx.usuario) },
    escrituraAsientos: asientos.escrituraAsientos(ctx.cfg), escrituraCuentas: cambios.escrituraCuentas(ctx.cfg), publicarAsientos: String(ctx.cfg.ASIENTOS_PUBLICAR || "").toLowerCase() === "si",
    smtp: Boolean(ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER),
    correoEnsayo: String(ctx.cfg.CORREO_PRUEBA || "").trim() || null,
    enCurso: ctx.corridas.enCurso,
    salud: saludOdoo(ctx.db),
    plugin: { version: versionPlugin(raizProyecto), descarga: `${ctx.prefijo || ""}/api/plugin/${NOMBRE_ARCHIVO}`, visto: ctx.pluginVisto || null },
    programador: ctx.programador ? { plan: ctx.programador.describir(), ultimoTick: ctx.programador.ultimoTick, ultimoFallo: ctx.programador.ultimoFallo } : null,
    director: ctx.director ? { modo: ctx.director.disponible ? "llm" : "palabras", modelo: ctx.director.disponible ? ctx.director.modelo : null, avisoModelo: ctx.director.avisoModelo || null } : null,
    ultimas: Object.fromEntries(["recepcion", "comunicacion", "conciliacion", "cuentas", "diagnostico", "recurrentes", "bancos", "documentos", "cierre", "estados", "cambiario", "diferidos", "depreciacion", "cartera", "datos", "extractos", "hacienda", "controles"].map(a => {
      const u = ctx.db.ultimaCorridaResumen(a);
      return [a, u ? { id: u.id, inicio: u.inicio, fin: u.fin, totales: u.totales, alertas: u.alertas, compania: u.compania, modo: u.modo } : null];
    })),
    casos: ctx.db.resumenCasos(),
    pendientes: {
      propuestas: ctx.db.propuestas({ estado: "propuesta" }).length,
      aprobadas: ctx.db.propuestas({ estado: "aprobada" }).length,
      correos: ctx.db.correos({ estado: "borrador" }).length,
      correosAprobados: ctx.db.correos({ estado: "aprobado" }).length,
      reglas: ctx.db.reglas().length,
      asientos: ctx.db.asientos({ estado: "propuesta" }).length,
      asientosAprobados: ctx.db.asientos({ estado: "aprobada" }).length,
      cambios: ctx.db.cambios({ estado: "propuesta" }).length,
      consultas: ctx.db.consultas().length
    }
  }), AMBOS);
  function estadoReceptor(ctx) {
    const u = ctx.usuario;
    const abiertos = ctx.db.casos({ receptor: buzon(ctx), seguimiento: "abierto", limite: 5000 });
    const porCia = {};
    for (const c of abiertos) { const k = c.compania_id; porCia[k] = porCia[k] || { compania_id: k, compania: c.compania, afuera: 0, adentro: 0, total: 0 }; porCia[k][c.frente]++; porCia[k].total++; }
    const rec = ctx.db.ultimaCorridaResumen("recepcion");
    return {
      ahora: new Date().toISOString(), usuario: { correo: u.correo, nombre: u.nombre, rol: u.rol },
      inquilino: marcaDe(ctx.inquilino), prefijo: ctx.prefijo || "", inquilinos: inquilinos().length,
      ultimaRecepcion: rec ? rec.fin : null,
      casos: { afuera: abiertos.filter(c => c.frente === "afuera").length, adentro: abiertos.filter(c => c.frente === "adentro").length,
        resueltos: ctx.db.casos({ receptor: buzon(ctx), seguimiento: "resuelto", limite: 5000 }).length, porCompania: Object.values(porCia).sort((a, b) => b.total - a.total) },
      correos: ctx.db.correos({ estado: "todos" }).filter(c => c.para === buzon(ctx) && ["aprobado", "enviado"].includes(c.estado)).length
    };
  }

  // --- corridas
  ruta("GET", "/api/corridas", (q, p, c, quien, ctx) => ctx.db.corridas({ agente: q.agente || null, limite: Number(q.limite || 50) }));
  ruta("GET", "/api/corridas/:id", (q, p, c, quien, ctx) => ctx.db.corrida(Number(p.id)) || error(404, "No existe esa corrida."));
  ruta("POST", "/api/corridas/:agente", async (q, p, cuerpo, quien, ctx) => {
    const args = [];
    if (cuerpo.empresa) args.push(`--empresa=${cuerpo.empresa}`);
    if (cuerpo.revisarTodo) args.push("--revisar-todo");
    if (p.agente === "hacienda" && cuerpo.mes) { if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(cuerpo.mes))) return error(400, "mes: AAAA-MM."); args.push(`--mes=${cuerpo.mes}`); }
    // Nunca --aplicar ni --enviar por aquí: eso pasa por la cola de aprobaciones.
    const { corridaId, resumen, resultado } = await ctx.corridas.correr(p.agente, args, { quienPide: quien });
    return { corridaId, resumen, totales: resultado.totales, alertas: resultado.alertas };
  });

  // --- casos (lo que Recepción encontró, por receptor y compañía)
  // Un receptor ve solo su buzón (exacto). El filtro «Receptor» de un contable busca por aproximación: cualquier parte
  // del correo, del nombre de la compañía o del nombre de la persona dueña de ese correo (Error 42, log del 24-dic).
  // Error 59: cada caso sale con su causa en llano (qué pasó, qué hacer y a quién le toca), no solo con el texto técnico de Odoo.
  const conCausa = lista => lista.map(c => {
    if (c.estado_buzon === "isticket") return c;
    const { causa, detalle } = diagnosticar({ state: c.estado_buzon, error: c.error });
    return { ...c, causa: { id: causa.id, titulo: causa.titulo, detalle: detalle || null, accion: causa.accion, responsable: causa.responsable, desconocida: Boolean(causa.desconocida) } };
  });
  ruta("GET", "/api/casos", (q, p, c, quien, ctx) => {
    const base = { companiaId: q.compania ? Number(q.compania) : null, frente: q.frente || null, seguimiento: q.seguimiento || "abierto", limite: Number(q.limite || 500) };
    if (esReceptor(ctx)) return conCausa(ctx.db.casos({ ...base, receptor: buzon(ctx) }));
    const texto = String(q.receptor || "").trim();
    if (!texto) return conCausa(ctx.db.casos(base));
    const eq = equivalenciasDe(ctx.cfg, ctx.raiz);
    const receptoresExtra = directorio.correosPorNombre(texto).map(x => canonizarCorreo(x, eq));
    return conCausa(ctx.db.casos({ ...base, buscar: texto, receptoresExtra }));
  }, AMBOS);
  const casoPropio = (ctx, id) => !esReceptor(ctx) || ctx.db.casos({ receptor: buzon(ctx), seguimiento: "todos", limite: 10000 }).some(c => c.id === id);
  ruta("POST", "/api/casos/:id/resolver", (q, p, cuerpo, quien, ctx) => casoPropio(ctx, Number(p.id)) ? ({ ok: ctx.db.resolverCaso(Number(p.id), quien, cuerpo.nota || null) }) : error(403, "Ese caso no es suyo."), AMBOS);
  ruta("POST", "/api/casos/:id/reabrir", (q, p, cuerpo, quien, ctx) => casoPropio(ctx, Number(p.id)) ? ({ ok: ctx.db.reabrirCaso(Number(p.id), quien) }) : error(403, "Ese caso no es suyo."), AMBOS);

  // --- propuestas de Cuentas
  ruta("GET", "/api/propuestas", (q, p, c, quien, ctx) => ctx.db.propuestas({ estado: q.estado || "propuesta", companiaId: q.compania ? Number(q.compania) : null }));
  ruta("POST", "/api/propuestas/:id/aprobar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirPropuesta(Number(p.id), "aprobada", quien, cuerpo.motivo || null) }));
  ruta("POST", "/api/propuestas/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirPropuesta(Number(p.id), "rechazada", quien, cuerpo.motivo || null) }));
  ruta("POST", "/api/propuestas/aplicar", async (q, p, cuerpo, quien, ctx) => {
    if (!cuerpo.compania) return error(400, "Falta la compañía (compania).");
    return ctx.corridas.aplicarAprobadas(Number(cuerpo.compania), { quienPide: quien });
  });

  // --- hallazgos de la fase 3A: el resultado completo de la última corrida de cada agente de lectura
  ruta("GET", "/api/hallazgos/:agente", (q, p, c, quien, ctx) => {
    if (!["diagnostico", "recurrentes", "bancos", "documentos", "cierre", "estados", "cambiario", "diferidos", "depreciacion", "cartera", "datos", "extractos", "hacienda", "controles"].includes(p.agente)) return error(404, "No existe ese agente.");
    const u = ctx.db.ultimaCorrida(p.agente), fallo = ctx.db.ultimoFallo(p.agente);   // el fallo solo si es más nuevo que la última buena
    return { ...(u ? { corrida: u.id, inicio: u.inicio, fin: u.fin, ...u.resultado } : { corrida: null }), ultimoFallo: fallo };
  });

  // --- consultas al contador (lo que Cuentas no cierra solo, según la guía de clasificación)
  ruta("GET", "/api/consultas", (q, p, c, quien, ctx) => ctx.db.consultas({ estado: q.estado || "abierta", companiaId: q.compania ? Number(q.compania) : null }));
  ruta("POST", "/api/consultas/:id/descartar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.cerrarConsulta(Number(p.id), "descartada", quien, cuerpo.nota || null) }));
  // Resolver una consulta = dejar el criterio como regla propia del cliente (principio 7 de la guía).
  // La consulta sigue abierta hasta que la regla se aprueba y Cuentas deja de levantarla.
  ruta("POST", "/api/consultas/:id/regla", async (q, p, cuerpo, quien, ctx) => {
    const k = ctx.db.consulta(Number(p.id));
    if (!k) return error(404, "No existe esa consulta.");
    const porProveedor = cuerpo.alcance === "proveedor", porNaturaleza = cuerpo.alcance === "naturaleza";
    if (porProveedor && !k.proveedor_id) return error(400, "Esa línea no tiene proveedor identificado; use una regla por artículo.");
    if (porNaturaleza && !k.naturaleza) return error(400, "Esa línea no tiene una naturaleza reconocida; use una regla por artículo o por proveedor.");
    const codigo = String(cuerpo.codigo || "").trim() || String(k.sugerida || "").split(" ")[0];
    if (!codigo) return error(400, "Falta la cuenta (codigo).");
    const r = await proponerRegla({ corridas: ctx.corridas, db: ctx.db, compania: k.compania_id, codigo,
      proveedorId: porProveedor ? k.proveedor_id : null, articulos: porProveedor || porNaturaleza ? [] : [k.articulo], naturaleza: porNaturaleza ? k.naturaleza : null,
      motivo: cuerpo.motivo || `Consulta #${k.id}: ${k.motivo || ""}`.slice(0, 300), factura: k.factura_id, propuso: quien });
    if (r.error) return error(400, r.error + (r.parecidas?.length ? ` Parecidas: ${r.parecidas.join(", ")}` : ""));
    ctx.db.anotarConsulta(k.id, `regla #${r.propuestas.map(x => x.id).join(", #")} propuesta por ${quien}`);
    return r;
  });

  // --- reglas contables dictadas en el chat (propuestas por el Director, aprobadas por un contable)
  ruta("GET", "/api/reglas", (q, p, c, quien, ctx) => ctx.db.reglas({ estado: q.estado || "propuesta" }));
  // Las reglas duras de la firma (data/reglas-firma.md): la copia del inquilino si la editaron, si no la del repo.
  // Las lee el Director en cada turno y el plugin se las lleva al Claude de quien declara.
  ruta("GET", "/api/reglas-firma", (q, p, c, quien, ctx) => {
    for (const r of [join(ctx.raiz, "data", "reglas-firma.md"), join(raizProyecto, "data", "reglas-firma.md")]) {
      if (existsSync(r)) return { fuente: r === join(ctx.raiz, "data", "reglas-firma.md") ? "inquilino" : "repo", texto: readFileSync(r, "utf8").slice(0, 16_000) };
    }
    return { fuente: null, texto: "" };
  });
  ruta("POST", "/api/reglas/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirRegla(Number(p.id), "rechazada", quien) }));
  ruta("POST", "/api/reglas/:id/aprobar", async (q, p, cuerpo, quien, ctx) => {
    const r = ctx.db.regla(Number(p.id));
    if (!r) return error(404, "No existe esa regla.");
    if (r.estado !== "propuesta") return error(409, `La regla ya está ${r.estado}.`);
    // 1) se escribe en data/reglas.json del inquilino: desde aquí manda sobre el catálogo
    const rutaReglas = join(ctx.raiz, "data", "reglas.json");
    const archivo = existsSync(rutaReglas) ? JSON.parse(readFileSync(rutaReglas, "utf8")) : { reglas: [] };
    archivo.reglas = archivo.reglas || [];
    archivo.reglas.push({ ...(r.articulo ? { articulo: r.articulo } : r.naturaleza ? { naturaleza: r.naturaleza } : { proveedorId: r.proveedor_id, proveedor: r.proveedor }),
      codigo: r.codigo, cuenta: r.cuenta, alcance: r.compania || "todas", decidio: quien, fecha: new Date().toISOString().slice(0, 10),
      motivo: r.motivo || "", origen: `regla propuesta #${r.id} (${r.propuso})` });
    writeFileSync(rutaReglas, JSON.stringify(archivo, null, 2) + "\n");
    ctx.db.decidirRegla(r.id, "aprobada", quien);
    // 2) Cuentas revisa de nuevo esa compañía (todas sus facturas, no solo las nuevas) y deja las
    //    líneas afectadas como propuestas. Si falla, la regla queda igual guardada.
    if (!r.compania_id) return { ok: true, regla: r.id, mensaje: "Regla guardada para todas las compañías. Corra Cuentas en cada una para ver las líneas afectadas." };
    try {
      const { corridaId, resultado } = await ctx.corridas.correr("cuentas", [`--empresa=${r.compania_id}`, "--revisar-todo"], { quienPide: quien });
      ctx.db.marcarCorridaRegla(r.id, corridaId);
      const afectadas = (resultado.propuestas || []).filter(x => String(x.cuentaNueva || "").startsWith(r.codigo)).length;
      return { ok: true, regla: r.id, corridaId, propuestas: afectadas, mensaje: `Regla guardada. Cuentas propuso ${afectadas} líneas a ${r.codigo}; están en Aprobaciones para decidir.` };
    } catch (e) {
      return { ok: true, regla: r.id, mensaje: `Regla guardada, pero Cuentas no pudo correr ahora: ${e.message}. Córralo desde el Tablero.` };
    }
  });

  // --- asientos propuestos (fase 3B): Cierre o el Director los proponen; un contable decide
  // Filtros (Error 52): estado, compañía, tipo de asiento y número (# de la Oficina o del asiento en Odoo). Cada línea
  // sale con el número de su cuenta (Error 47).
  ruta("GET", "/api/asientos", async (q, p, c, quien, ctx) => asientos.conCodigos({ corridas: ctx.corridas,
    lista: ctx.db.asientos({ estado: q.estado || "abiertos", companiaId: q.compania ? Number(q.compania) : null, tipo: q.tipo || null, numero: q.numero || null }) }));
  // Error 49: qué estados de cuenta faltan para verificar los pagos pendientes del cierre.
  ruta("GET", "/api/asientos/extractos-faltantes", async (q, p, c, quien, ctx) => {
    const pendientes = ctx.db.asientos({ estado: "propuesta", tipo: "cierre", limite: 5000 });
    if (!pendientes.length) return { companias: 0, faltan: [] };
    const cias = [...new Set(pendientes.map(a => a.compania_id))];
    let bancos = [];
    try {
      bancos = (await ctx.corridas.crearCliente({ meta: { escribe: false } }).leer("account.journal", "search_read", [[["company_id", "in", cias], ["type", "=", "bank"]], ["name", "company_id"]], {}))
        .map(d => ({ id: d.id, nombre: d.name, companiaId: Array.isArray(d.company_id) ? d.company_id[0] : d.company_id }));
    } catch (e) { return { companias: cias.length, faltan: [], sinOdoo: e.message }; }
    return extractosFaltantes(pendientes, bancos, ctx.db.extractos({ estado: "activo" }));
  });
  // Error 55: aprobar, rechazar, cambiar la fecha o la cuenta de varios a la vez.
  ruta("POST", "/api/asientos/lote", async (q, p, cuerpo, quien, ctx) => {
    const r = await asientos.enLote({ corridas: ctx.corridas, db: ctx.db, ids: cuerpo.ids, accion: cuerpo.accion, fecha: cuerpo.fecha, codigo: cuerpo.codigo, motivo: cuerpo.motivo, quien });
    return r.error ? error(r.codigo || 400, r.error) : r;
  });
  ruta("GET", "/api/asientos/:id/opciones", async (q, p, c, quien, ctx) => {
    const a = ctx.db.asiento(Number(p.id));
    if (!a) return error(404, "No existe ese asiento.");
    return asientos.opciones({ corridas: ctx.corridas, companiaId: a.compania_id });
  });
  // Elegir el banco de la contrapartida (y con él, el diario), cambiar la fecha o poner una cuenta por código.
  ruta("POST", "/api/asientos/:id/editar", async (q, p, cuerpo, quien, ctx) => {
    const r = await asientos.editar({ corridas: ctx.corridas, db: ctx.db, id: p.id, cuerpo: { fecha: cuerpo.fecha, diarioId: cuerpo.diarioId, cuentas: cuerpo.cuentas }, quien });
    return r.error ? error(r.codigo || 400, r.error) : r.asiento;
  });
  // Error 46: usar (o crear y usar) la cuenta sugerida en una línea por definir.
  ruta("POST", "/api/asientos/:id/cuenta-sugerida", async (q, p, cuerpo, quien, ctx) => {
    const r = await asientos.usarSugerida({ corridas: ctx.corridas, db: ctx.db, id: p.id, indice: cuerpo.indice, codigo: cuerpo.codigo, nombre: cuerpo.nombre, tipoCuenta: cuerpo.tipoCuenta, quien });
    return r.error ? error(r.codigo || 400, r.error) : r;
  });
  ruta("POST", "/api/asientos/:id/aprobar", async (q, p, cuerpo, quien, ctx) => {
    const r = await asientos.aprobar({ corridas: ctx.corridas, db: ctx.db, id: p.id, quien, nota: cuerpo.nota || null });
    return r.error ? error(r.codigo || 400, r.error) : r;
  });
  // Error 54: «Sí, registrarlo como se propone» (transferencias propias, intereses y cargos del extracto).
  ruta("POST", "/api/asientos/:id/registrar", async (q, p, cuerpo, quien, ctx) => {
    const r = await asientos.registrar({ corridas: ctx.corridas, db: ctx.db, id: p.id, quien });
    return r.error ? error(r.codigo || 400, r.error) : r;
  });
  ruta("POST", "/api/asientos/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirAsiento(Number(p.id), "rechazada", quien, cuerpo.motivo || null) }));
  ruta("POST", "/api/asientos/:id/aplicar", async (q, p, cuerpo, quien, ctx) => {
    const r = await asientos.aplicar({ corridas: ctx.corridas, db: ctx.db, id: p.id, quien });
    return r.error ? error(r.codigo || 400, r.error) : r;
  });

  // --- Recurrentes: marcar un proveedor como «no recurrente» en una compañía (Error 78). Rige desde la corrida siguiente;
  // en la última corrida guardada se quita de las listas para que no siga a la vista.
  ruta("GET", "/api/recurrentes/no-recurrentes", (q, p, c, quien, ctx) => ctx.db.noRecurrentes());
  ruta("POST", "/api/recurrentes/no-recurrente", (q, p, cuerpo, quien, ctx) => {
    const companiaId = Number(cuerpo.companiaId), proveedorId = Number(cuerpo.proveedorId);
    if (!companiaId || !proveedorId) return error(400, "Faltan la compañía y el proveedor.");
    return { ok: ctx.db.marcarNoRecurrente({ companiaId, proveedorId, compania: cuerpo.compania || null, proveedor: cuerpo.proveedor || null }, quien, cuerpo.quitar === true) };
  });

  // --- cambios masivos al plan de cuentas (objetivo 5)
  ruta("GET", "/api/cambios", (q, p, c, quien, ctx) => ctx.db.cambios({ estado: q.estado || "abiertos" }));
  ruta("POST", "/api/cambios", async (q, p, cuerpo, quien, ctx) => {
    const r = await cambios.proponer({ corridas: ctx.corridas, db: ctx.db, instruccion: cuerpo, propuso: quien });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/cambios/:id/incluir", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.incluirEnCambio(Number(p.id), Number(cuerpo.compania), cuerpo.incluido !== false, quien) }));
  ruta("POST", "/api/cambios/:id/aprobar", (q, p, cuerpo, quien, ctx) => {
    const c = ctx.db.cambio(Number(p.id));
    if (!c) return error(404, "No existe ese cambio.");
    if (!c.items.some(i => i.incluido)) return error(400, "No hay ninguna compañía incluida.");
    return { ok: ctx.db.decidirCambio(c.id, "aprobada", quien, cuerpo.nota || null),
      mensaje: cambios.escrituraCuentas(ctx.cfg) ? "Aprobado. Ya se puede ejecutar en Odoo." : "Aprobado. Ejecutarlo en Odoo requiere PERMITIR_ESCRITURA_CUENTAS=si." };
  });
  ruta("POST", "/api/cambios/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirCambio(Number(p.id), "rechazada", quien, cuerpo.motivo || null) }));
  ruta("POST", "/api/cambios/:id/aplicar", async (q, p, cuerpo, quien, ctx) => {
    const r = await cambios.aplicar({ corridas: ctx.corridas, db: ctx.db, id: p.id, quien });
    return r.error ? error(r.codigo || 400, r.error) : r;
  });

  // --- gastos diferidos (ítem 15): registro en la app; las cuotas van a la cola de asientos
  ruta("GET", "/api/diferidos", (q, p, c, quien, ctx) => {
    const aplicados = ctx.db.mesesAplicadosDiferidos();
    return ctx.db.diferidos({ estado: q.estado || "activo", companiaId: q.compania ? Number(q.compania) : null })
      .map(d => ({ ...d, ...avance(d, aplicados.get(d.id) || new Set()), cuota: calendario(d)[0].cuota }));
  });
  ruta("POST", "/api/diferidos", async (q, p, cuerpo, quien, ctx) => {
    const r = await diferidosSrv.registrar({ corridas: ctx.corridas, db: ctx.db, d: cuerpo, quien });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/diferidos/importar", async (q, p, cuerpo, quien, ctx) => {
    const r = await diferidosSrv.importar({ corridas: ctx.corridas, db: ctx.db, texto: cuerpo.texto, quien, probar: cuerpo.probar === true, companiaPorDefecto: cuerpo.compania || null });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/diferidos/:id/anular", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.anularDiferido(Number(p.id), quien, cuerpo.nota || null) }));

  // --- activos fijos (ítem 16): registro en la app; la depreciación va a la cola de asientos
  ruta("GET", "/api/activos", (q, p, c, quien, ctx) => {
    const ap = ctx.db.mesesAplicadosActivos();
    return ctx.db.activos({ estado: q.estado || "activo", companiaId: q.compania ? Number(q.compania) : null }).map(a => {
      const s = { monto: Number(a.costo) - Number(a.residual || 0), meses: a.vida_meses, inicio: a.inicio }, av = avance(s, ap.get(a.id) || new Set(), { hechoHasta: a.hecho_hasta });
      return { ...a, ...av, cuota: calendario(s)[0].cuota, valorEnLibros: Math.round((Number(a.costo) - av.amortizado) * 100) / 100 };
    });
  });
  ruta("POST", "/api/activos", async (q, p, cuerpo, quien, ctx) => {
    const r = await activosSrv.registrar({ corridas: ctx.corridas, db: ctx.db, d: cuerpo, quien });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/activos/importar", async (q, p, cuerpo, quien, ctx) => {
    const r = await activosSrv.importar({ corridas: ctx.corridas, db: ctx.db, texto: cuerpo.texto, quien, probar: cuerpo.probar === true, companiaPorDefecto: cuerpo.compania || null });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/activos/:id/baja", (q, p, cuerpo, quien, ctx) => {
    if (!/^\d{4}-\d{2}$/.test(String(cuerpo.mes || ""))) return error(400, "Indique el mes de la baja (AAAA-MM).");
    return { ok: ctx.db.darDeBajaActivo(Number(p.id), cuerpo.mes, quien, cuerpo.nota || null) };
  });

  // --- extractos bancarios (fase 3C): subir, ver cómo se leyó, importar; el agente Extractos empareja
  ruta("GET", "/api/extractos", (q, p, c, quien, ctx) => ctx.db.extractos({ estado: q.estado || "activo", companiaId: q.compania ? Number(q.compania) : null }));
  ruta("GET", "/api/extractos/diarios", (q, p, c, quien, ctx) => extractosSrv.diarios({ corridas: ctx.corridas }));
  ruta("POST", "/api/extractos/vista-previa", async (q, p, cuerpo, quien, ctx) => extractosSrv.vistaPrevia({ corridas: ctx.corridas, db: ctx.db, cuerpo }));
  // Convertidor de estados de cuenta: el archivo del banco (PDF, Excel, CSV, HTML) → movimientos por cuenta y el Excel
  // que importa Odoo. No guarda nada ni escribe en Odoo; la conversión queda en la auditoría.
  ruta("GET", "/api/extractos/bancos", () => extractosSrv.bancos());
  ruta("POST", "/api/extractos/convertir", async (q, p, cuerpo, quien, ctx) => {
    const r = await extractosSrv.convertir({ corridas: ctx.corridas, cuerpo });
    if (r.error) return error(400, r.error);
    ctx.db.auditar(quien, "convertir", "estado-de-cuenta", null, { banco: r.banco, formato: r.formato, cuentas: r.grupos.length, movimientos: r.total });
    return r;
  });
  ruta("POST", "/api/extractos/convertir/excel", async (q, p, cuerpo) => {
    const r = await extractosSrv.excelDeEstado({ cuerpo });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/extractos", async (q, p, cuerpo, quien, ctx) => {
    const r = await extractosSrv.importar({ corridas: ctx.corridas, db: ctx.db, cuerpo, quien });
    if (r.error) return error(400, r.error);
    // Empareja enseguida si no hay otra corrida en curso; si la hay, queda para la próxima.
    let emparejado = null;
    if (r.nuevos && !ctx.corridas.enCurso) {
      try { const c = await ctx.corridas.correr("extractos", [], { quienPide: quien }); emparejado = { corridaId: c.corridaId, resumen: c.resumen, totales: c.resultado.totales }; }
      catch (e) { emparejado = { error: e.message }; }
    }
    return { ...r, emparejado };
  });
  ruta("GET", "/api/extractos/:id/lineas", (q, p, c, quien, ctx) => {
    const e = ctx.db.extracto(Number(p.id));
    if (!e) return error(404, "No existe ese extracto.");
    return { extracto: e, lineas: ctx.db.lineasExtracto({ extractoId: e.id }) };
  });
  ruta("POST", "/api/extractos/lineas/:id/ignorar", (q, p, cuerpo, quien, ctx) => {
    if (cuerpo.ignorar !== false && !String(cuerpo.nota || "").trim()) return error(400, "Diga por qué se ignora (por ejemplo: ya registrado en otra cuenta).");
    return { ok: ctx.db.ignorarLineaExtracto(Number(p.id), quien, cuerpo.nota || null, cuerpo.ignorar !== false) };
  });
  ruta("POST", "/api/extractos/:id/anular", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.anularExtracto(Number(p.id), quien, cuerpo.nota || null) }));
  // comprobantes en zip (PDF + XML): qué son y si ya están en Odoo; no se guardan
  ruta("POST", "/api/comprobantes/revisar", async (q, p, cuerpo, quien, ctx) => {
    const r = await comprobantesSrv.revisar({ corridas: ctx.corridas, archivo: cuerpo.archivo });
    if (r.error) return error(400, r.error);
    ctx.db.auditar(quien, "revisar", "comprobantes", null, { archivo: String(cuerpo.archivo?.nombre || "").slice(0, 120), ...r.totales });
    return r;
  });

  // --- autonomía (fase 4): historial por tipo × compañía, otorgar y revocar
  ruta("GET", "/api/autonomia", (q, p, c, quien, ctx) => ({
    filas: autonomia.historial(ctx.db, ctx.cfg), tipos: autonomia.TIPOS, revocadas: ctx.db.autonomias({ estado: "revocada" }).slice(0, 50),
    parametros: { minimo: Math.max(1, Number(ctx.cfg.AUTONOMIA_MINIMO) || 1), aplicar: String(ctx.cfg.AUTONOMIA_APLICAR || "").toLowerCase() === "si", escrituraAsientos: asientos.escrituraAsientos(ctx.cfg) } }));
  ruta("POST", "/api/autonomia/otorgar", (q, p, cuerpo, quien, ctx) => {
    const r = autonomia.otorgar({ db: ctx.db, cfg: ctx.cfg, tipo: cuerpo.tipo, companiaId: Number(cuerpo.compania), nota: cuerpo.nota, quien });
    return r.error ? error(400, r.error) : r;
  });
  ruta("POST", "/api/autonomia/:id/revocar", (q, p, cuerpo, quien, ctx) => {
    if (!String(cuerpo.motivo || "").trim()) return error(400, "Diga por qué se revoca.");
    return { ok: ctx.db.revocarAutonomia(Number(p.id), quien, String(cuerpo.motivo).slice(0, 300)) };
  });

  // --- Hacienda (TRIBU-CR): declaraciones preparadas, juez, carga del plugin, aprobación, presentación
  ruta("GET", "/api/hacienda", (q, p, c, quien, ctx) => {
    const periodos = ctx.db.periodosDeclaraciones();
    const periodo = q.periodo || periodos[0] || null;
    const lista = ctx.db.declaraciones({ periodo, impuesto: q.impuesto || null, estado: q.estado || null, companiaId: q.compania ? Number(q.compania) : null });
    const todas = q.impuesto || q.estado || q.compania ? ctx.db.declaraciones({ periodo }) : lista;
    return { periodo, periodos, declaraciones: lista.map(hacienda.resumen),
      flujo: hacienda.flujo(todas, { juezIA: Boolean(ctx.cfg.CLAUDE_API_KEY), plugin: ctx.pluginVisto || null, ultimaCorrida: ctx.db.ultimaCorridaResumen("hacienda")?.fin || null }),
      parametros: { juezIA: Boolean(ctx.cfg.CLAUDE_API_KEY), notificarA: ctx.cfg.HACIENDA_NOTIFICAR || null, smtp: Boolean(ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER && ctx.cfg.SMTP_PASS) } };
  });
  // lo que el plugin puede cargar en el portal: pendiente, sin rojo y con cifras al día
  ruta("GET", "/api/hacienda/pendientes", (q, p, c, quien, ctx) => {
    const lista = ctx.db.declaraciones({ periodo: q.periodo || null, impuesto: q.impuesto || "150", estado: "pendientes", companiaId: q.compania ? Number(q.compania) : null }).filter(hacienda.cargable);
    return { declaraciones: lista.map(d => ({ ...hacienda.resumen(d), casillas: d.paquete.casillas.map(({ rastro, ...x }) => x) })) };
  });
  // La ficha de IVA de cada cliente y el libro de saldos; y el carril alterno (resumen subido) para los que no salen de Odoo
  ruta("GET", "/api/hacienda/fichas", (q, p, c, quien, ctx) => hacienda.fichasConFactor({ db: ctx.db, companias: companiasDe(ctx) }));
  // Arrastre de DUA: la lista mensual del cliente (CSV) y su estado
  ruta("GET", "/api/hacienda/duas", (q, p, c, quien, ctx) => hacienda.duasDe({ db: ctx.db, companiaId: q.compania ? Number(q.compania) : null, estado: q.estado || null }));
  ruta("POST", "/api/hacienda/duas/importar", (q, p, cuerpo, quien, ctx) => { const r = hacienda.importarDuas({ db: ctx.db, companiaId: cuerpo.companiaId ?? cuerpo.compania, texto: cuerpo.texto, mes: cuerpo.mes || null, quien, probar: cuerpo.probar === true }); return r.error ? error(400, r.error) : r; });
  ruta("POST", "/api/hacienda/duas/:id/cerrar", (q, p, cuerpo, quien, ctx) => { try { ctx.db.cerrarDua(Number(p.id), quien, cuerpo.notas || null); return { ok: true }; } catch (e) { return error(404, e.message); } });
  ruta("GET", "/api/hacienda/fichas/:compania", (q, p, c, quien, ctx) => ctx.db.fichaIva(Number(p.compania)) || error(404, "Sin ficha para esa compañía."));
  ruta("POST", "/api/hacienda/fichas/:compania", (q, p, cuerpo, quien, ctx) => { const r = hacienda.guardarFicha({ db: ctx.db, companiaId: Number(p.compania), datos: cuerpo, quien, companias: companiasDe(ctx) }); return r.error ? error(400, r.error) : r; });
  ruta("POST", "/api/hacienda/importar", (q, p, cuerpo, quien, ctx) => { const r = hacienda.importarResumen({ db: ctx.db, texto: cuerpo.texto, periodo: cuerpo.periodo || null, quien, companias: companiasDe(ctx), probar: cuerpo.probar === true }); return r.error ? error(400, r.error) : r; });
  ruta("GET", "/api/hacienda/:id", (q, p, c, quien, ctx) => { const d = ctx.db.declaracion(Number(p.id)); return d ? { ...hacienda.resumen(d), paquete: d.paquete, juez: d.juez, ajustes: d.ajustes, cargaDetalle: d.carga, paqueteNuevo: d.paquete_nuevo ? { totales: d.paquete_nuevo.totales } : null,
    rectificativas: d.tipo === "rectificativa" ? [] : ctx.db.rectificativasDe(d.id).map(hacienda.resumen), yaAutorice: Boolean(ctx.usuario && (d.autorizaciones || []).some(a => String(a.correo || "").toLowerCase() === String(ctx.usuario.correo || "").toLowerCase())) } : error(404, "No existe esa declaración."); });
  // Rectificativas: se crea desde la presentada (recalcula ese periodo para esa compañía) y la autorizan dos personas distintas con sesión.
  ruta("POST", "/api/hacienda/:id/rectificar", async (q, p, cuerpo, quien, ctx) => { const r = await hacienda.rectificar({ db: ctx.db, corridas: ctx.corridas, id: Number(p.id), motivo: cuerpo.motivo, quien }); return r.error ? error(r.codigo || 400, r.error) : r; });
  ruta("POST", "/api/hacienda/:id/autorizar", (q, p, cuerpo, quien, ctx) => { const r = hacienda.autorizar({ db: ctx.db, id: Number(p.id), quien, correo: ctx.usuario?.correo || null, nota: cuerpo.nota || null }); return r.error ? error(r.codigo || 400, r.error) : r; });
  ruta("POST", "/api/hacienda/:id/ajustar", (q, p, cuerpo, quien, ctx) => { const r = hacienda.ajustar({ db: ctx.db, id: Number(p.id), ajustes: cuerpo, quien }); return r.error ? error(400, r.error) : { ok: true, totales: r.paquete?.totales, semaforo: r.juez?.semaforo }; });
  ruta("POST", "/api/hacienda/:id/juez", async (q, p, cuerpo, quien, ctx) => { const r = await hacienda.juezIA({ db: ctx.db, cfg: ctx.cfg, id: Number(p.id), quien }); return r.error ? error(400, r.error) : r; });
  ruta("POST", "/api/hacienda/:id/cargada", (q, p, cuerpo, quien, ctx) => { const r = hacienda.registrarCarga({ db: ctx.db, id: Number(p.id), cuerpo, quien }); return r.error ? error(r.codigo || 400, r.error) : r; });
  ruta("POST", "/api/hacienda/:id/aprobar", (q, p, cuerpo, quien, ctx) => {
    const d = ctx.db.declaracion(Number(p.id));
    if (!d) return error(404, "No existe esa declaración.");
    // Error 70 (log del 30-dic): una renta con el impuesto pendiente (sin tabla de tramos ni tarifa) no se aprueba, ni en rojo con nota
    const freno = hacienda.motivoNoAprobar(d);
    if (freno) return error(400, freno);
    if (d.juez?.semaforo === "rojo" && cuerpo.aunEnRojo !== true) return error(400, "Está en rojo: resuelva lo que marca el juez, o apruebe indicando aunEnRojo con una nota.");
    if (d.juez?.semaforo === "rojo" && !String(cuerpo.nota || "").trim()) return error(400, "Para aprobar en rojo hace falta una nota.");
    if (d.desactualizada) return error(409, "Las cifras cambiaron en la última corrida: actualice la declaración primero.");
    if (d.tipo === "rectificativa" && !hacienda.autorizada(d)) return error(409, `La rectificativa necesita la autorización de ${hacienda.AUTORIZACIONES_RECTIFICATIVA} personas distintas antes de aprobarse.`);
    return ctx.db.decidirDeclaracion(d.id, "aprobada", quien, cuerpo.nota || null) ? { ok: true, mensaje: "Aprobada. Presentar en TRIBU-CR sigue siendo un clic de una persona; después registre el número." } : error(409, `La declaración está ${d.estado}.`);
  });
  ruta("POST", "/api/hacienda/:id/rechazar", (q, p, cuerpo, quien, ctx) => { if (!String(cuerpo.motivo || "").trim()) return error(400, "Diga por qué."); return { ok: ctx.db.decidirDeclaracion(Number(p.id), "rechazada", quien, cuerpo.motivo) }; });
  ruta("POST", "/api/hacienda/:id/presentada", (q, p, cuerpo, quien, ctx) => { const r = hacienda.registrarPresentacion({ db: ctx.db, id: Number(p.id), cuerpo, quien }); return r.error ? error(r.codigo || 400, r.error) : r; });
  ruta("POST", "/api/hacienda/:id/actualizar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.tomarPaqueteNuevo(Number(p.id), quien) }));
  // --- Estados financieros NIIF (EEFF): ficha por cliente, preparar por compañía y corte, lista, detalle, revisión y libro Excel
  ruta("GET", "/api/eeff", (q, p, c, quien, ctx) => ({ eeff: ctx.db.eeffs({ companiaId: q.compania ? Number(q.compania) : null }).map(eeffSrv.resumen), rubros: eeffSrv.rubrosDisponibles(), enCurso: ctx.corridas.enCurso }));
  ruta("GET", "/api/eeff/fichas", (q, p, c, quien, ctx) => ({ fichas: ctx.db.fichasEeff() }));
  ruta("GET", "/api/eeff/fichas/:compania", (q, p, c, quien, ctx) => ctx.db.fichaEeff(Number(p.compania)) || error(404, "Sin ficha EEFF para esa compañía."));
  ruta("POST", "/api/eeff/fichas/:compania", (q, p, cuerpo, quien, ctx) => { const r = eeffSrv.guardarFicha({ db: ctx.db, companiaId: Number(p.compania), datos: cuerpo, quien, companias: companiasDe(ctx) }); return r.error ? error(400, r.error) : r; });
  ruta("POST", "/api/eeff/preparar", async (q, p, cuerpo, quien, ctx) => {
    const cia = Number(cuerpo.compania); if (!cia) return error(400, "Elija la compañía.");
    const args = [`--empresa=${cia}`];
    for (const k of ["corte", "comparativo"]) if (cuerpo[k]) { if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(cuerpo[k]))) return error(400, `${k}: AAAA-MM.`); args.push(`--${k}=${cuerpo[k]}`); }
    try {
      const { corridaId, resumen, resultado } = await ctx.corridas.correr("eeff", args, { quienPide: quien });
      const d = resumen?.eeff ? ctx.db.eeff(resumen.eeff) : null;
      return { ok: true, corridaId, id: resumen?.eeff || null, eeff: d ? eeffSrv.resumen(d) : null, totales: resultado.totales, alertas: resultado.alertas };
    } catch (e) { return error(502, e.message); }
  });
  ruta("POST", "/api/eeff/importar", (q, p, cuerpo, quien, ctx) => { const r = eeffSrv.importarBalance({ db: ctx.db, texto: cuerpo.texto, archivo: cuerpo.archivo || null, compania: cuerpo.compania, corte: cuerpo.corte, comparativo: cuerpo.comparativo || null, resultados: cuerpo.resultados || "por_periodo", quien, probar: cuerpo.probar === true }); return r.error ? error(400, r.error) : r; });
  ruta("GET", "/api/eeff/:id", (q, p, c, quien, ctx) => { const d = ctx.db.eeff(Number(p.id)); return d ? { ...eeffSrv.resumen(d), paquete: d.paquete } : error(404, "No existe ese paquete."); });
  ruta("POST", "/api/eeff/:id/revisar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.revisarEeff(Number(p.id), quien, cuerpo.nota || null) }));
  ruta("POST", "/api/eeff/:id/borrar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.borrarEeff(Number(p.id), quien) }));
  ruta("POST", "/api/hacienda/notificar", (q, p, cuerpo, quien, ctx) => {
    const para = String(cuerpo.para || ctx.cfg.HACIENDA_NOTIFICAR || "").trim();
    if (!para) return error(400, "Indique a quién va el resumen (o HACIENDA_NOTIFICAR en .env).");
    if (!cuerpo.periodo) return error(400, "Indique el periodo (AAAA-MM).");
    const r = hacienda.notificar({ db: ctx.db, periodo: cuerpo.periodo, para, quien });
    return r.error ? error(400, r.error) : { ...r, mensaje: "El resumen quedó como borrador en Correos: apruébelo y envíelo desde ahí." };
  });

  // --- cierre de mes por compañía (junta lo de todos los agentes y la cola)
  const companiasDe = ctx => { const r = join(ctx.raiz, "data", "companias.json"); return existsSync(r) ? JSON.parse(readFileSync(r, "utf8")) : []; };
  const mesValido = m => /^\d{4}-\d{2}$/.test(String(m || ""));
  ruta("GET", "/api/cierre-mes", (q, p, c, quien, ctx) => {
    const mes = q.mes || cierreMes.mesPorOmision(ctx.db);
    if (!mesValido(mes)) return error(400, "Mes inválido (AAAA-MM).");
    return cierreMes.lista(ctx.db, { mes, companias: companiasDe(ctx), companiaId: q.compania || null });
  });
  ruta("POST", "/api/cierre-mes/:compania/:mes/revisar", (q, p, cuerpo, quien, ctx) => {
    if (!mesValido(p.mes)) return error(400, "Mes inválido.");
    if (!cierreMes.ITEMS.some(i => i.id === cuerpo.item)) return error(400, "Ítem inválido.");
    if (cuerpo.nota != null && !String(cuerpo.nota).trim()) return error(400, "Escriba por qué se da por bueno.");
    const cia = companiasDe(ctx).find(c => c.id === Number(p.compania));
    return { ok: ctx.db.revisarItemCierre(Number(p.compania), cia?.name, p.mes, cuerpo.item, quien, cuerpo.nota ?? null) };
  });
  ruta("POST", "/api/cierre-mes/:compania/:mes/cerrar", (q, p, cuerpo, quien, ctx) => {
    if (!mesValido(p.mes)) return error(400, "Mes inválido.");
    const l = cierreMes.lista(ctx.db, { mes: p.mes, companias: companiasDe(ctx), companiaId: Number(p.compania) });
    const fila = l.companias[0];
    if (!fila) return error(404, "No existe esa compañía.");
    if (fila.pendientes) return error(409, `Quedan ${fila.pendientes} ítems pendientes: resuélvalos o dé por bueno cada uno con una nota.`);
    return { ok: ctx.db.cerrarMes(fila.companiaId, fila.compania, p.mes, quien, cuerpo.nota || null, fila.items) };
  });
  ruta("POST", "/api/cierre-mes/:compania/:mes/reabrir", (q, p, cuerpo, quien, ctx) => {
    if (!String(cuerpo.nota || "").trim()) return error(400, "Diga por qué se reabre.");
    return { ok: ctx.db.reabrirMes(Number(p.compania), p.mes, quien, cuerpo.nota) };
  });

  // --- correos de Victor
  ruta("GET", "/api/correos", (q, p, c, quien, ctx) => esReceptor(ctx)
    ? ctx.db.correos({ estado: "todos" }).filter(x => x.para === buzon(ctx) && ["aprobado", "enviado"].includes(x.estado))
    : ctx.db.correos({ estado: q.estado || "borrador" }), AMBOS);
  // Error 58: el mismo buzón en dos dominios. Lo que Recepción detectó y lo que ya se confirmó; confirmar deja de
  // escribirle al dominio viejo (lo no enviado a esas direcciones queda obsoleto) y une sus casos al vigente.
  ruta("GET", "/api/correos/dominios", (q, p, c, quien, ctx) => {
    const eq = equivalenciasDe(ctx.cfg, ctx.raiz), declarados = dominiosDeclarados(ctx.raiz);
    const sospechosos = parejasDeDominios(ctx.db.ultimaCorrida("recepcion")?.resultado?.dominiosSospechosos || []).filter(x => !eq.has(x.dominios[0]) && !eq.has(x.dominios[1]));
    const pendientes = ctx.db.correos({ estado: "borrador" }).concat(ctx.db.correos({ estado: "aprobado" }));
    return { equivalencias: [...eq].map(([viejo, vigente]) => ({ viejo, vigente, quien: declarados[viejo]?.quien || null, fecha: declarados[viejo]?.fecha || null, deVariable: !declarados[viejo] })),
      sospechosos: sospechosos.map(x => ({ ...x, pendientes: x.dominios.map(d => pendientes.filter(k => String(k.para).toLowerCase().endsWith("@" + d)).length) })) };
  });
  ruta("POST", "/api/correos/dominios", (q, p, cuerpo, quien, ctx) => {
    if (cuerpo.quitar) return { ok: quitarDominio(ctx.raiz, cuerpo.quitar) };
    const r = declararDominio(ctx.raiz, { viejo: cuerpo.viejo, vigente: cuerpo.vigente, quien });
    if (r.error) return error(400, r.error);
    const obsoletos = ctx.db.obsoletarCorreosDeDominio(r.viejo);
    ctx.db.auditar(quien, "declarar-dominio", "correos", null, { viejo: r.viejo, vigente: r.vigente, obsoletos });
    return { ...r, obsoletos, mensaje: `Listo: @${r.viejo} y @${r.vigente} son el mismo buzón y se escribe solo a @${r.vigente}. ${obsoletos} correo${obsoletos === 1 ? "" : "s"} sin enviar a @${r.viejo} quedaron obsoletos. Corra Recepción y Comunicación para unir sus casos en un solo aviso.` };
  });
  ruta("GET", "/api/correos/:id", (q, p, c, quien, ctx) => {
    const x = ctx.db.correo(Number(p.id));
    if (!x) return error(404, "No existe ese correo.");
    if (esReceptor(ctx) && (x.para !== buzon(ctx) || !["aprobado", "enviado"].includes(x.estado))) return error(403, "Ese correo no es suyo.");
    return x;
  }, AMBOS);
  ruta("POST", "/api/correos/:id/aprobar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirCorreo(Number(p.id), "aprobado", quien) }));
  ruta("POST", "/api/correos/:id/rechazar", (q, p, cuerpo, quien, ctx) => ({ ok: ctx.db.decidirCorreo(Number(p.id), "rechazado", quien) }));
  ruta("POST", "/api/correos/enviar", (q, p, cuerpo, quien, ctx) =>
    ctx.corridas.enviarAprobados({ quienPide: quien, prueba: cuerpo.real !== true, ids: Array.isArray(cuerpo.ids) ? cuerpo.ids.map(Number) : null }));

  // --- el Director (modelo de lenguaje con los agentes como herramientas; solo lee y propone)
  // Cada persona tiene una conversación abierta que sigue entre visitas (app y oficina 2D comparten
  // la misma); el historial se guarda DIRECTOR_RETENCION_DIAS días (30). Lo que se devuelve al
  // navegador es el "resumen" (pregunta, respuesta, pasos), nunca los mensajes crudos del modelo.
  const retencion = ctx => Number(ctx.cfg.DIRECTOR_RETENCION_DIAS || 30);
  const vista = c => c && ({ id: c.id, quien: c.quien, inicio: c.inicio, ultimo: c.ultimo, modo: c.modo, abierta: c.abierta, titulo: c.titulo, grupo: c.grupo || null, nombrada: Boolean(c.nombrada), resumen: c.resumen || [] });
  ruta("GET", "/api/director", (q, p, c, quien, ctx) => ({ disponible: Boolean(ctx.director?.disponible), modelo: ctx.director?.modelo || null, avisoModelo: ctx.director?.avisoModelo || null, modo: ctx.director?.disponible ? "llm" : "palabras",
    retencionDias: retencion(ctx), actual: vista(ctx.db.conversacionActual(quien)), conversaciones: ctx.db.conversaciones({ quien, limite: 100, dias: retencion(ctx) }).map(c => ({ ...vista(c), resumen: undefined, turnos: (c.resumen || []).length })) }));
  ruta("GET", "/api/director/actual", (q, p, c, quien, ctx) => vista(ctx.db.conversacionActual(quien)) || { id: null, resumen: [] });
  ruta("GET", "/api/director/:id", (q, p, c, quien, ctx) => {
    const x = ctx.db.conversacion(Number(p.id));
    if (!x) return error(404, "No existe esa conversación.");
    if (x.quien !== quien) return error(403, "Esa conversación es de otra persona.");
    return vista(x);
  });
  ruta("POST", "/api/director/:id/cerrar", (q, p, c, quien, ctx) => {
    const x = ctx.db.conversacion(Number(p.id));
    if (!x || x.quien !== quien) return error(404, "No existe esa conversación.");
    return { ok: ctx.db.cerrarConversacion(x.id) };
  });
  // Error 66 (log del 30-dic): la persona le pone nombre y tema (o cliente) a su conversación, para encontrarla después.
  ruta("POST", "/api/director/:id/nombre", (q, p, cuerpo, quien, ctx) => {
    const x = ctx.db.conversacion(Number(p.id));
    if (!x || x.quien !== quien) return error(404, "No existe esa conversación.");
    const limpio = t => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    const titulo = limpio(cuerpo.titulo), grupo = limpio(cuerpo.grupo);
    if (!titulo) return error(400, "Escriba el nombre de la conversación.");
    ctx.db.nombrarConversacion(x.id, quien, { titulo, grupo });
    ctx.db.auditar(quien, "nombrar", "conversacion", x.id, { grupo: grupo || null });
    return vista(ctx.db.conversacion(x.id));
  });
  ruta("POST", "/api/director/:id/reabrir", (q, p, c, quien, ctx) => ctx.db.reabrirConversacion(Number(p.id), quien) ? vista(ctx.db.conversacion(Number(p.id))) : error(404, "No existe esa conversación."));
  ruta("POST", "/api/director", async (q, p, cuerpo, quien, ctx) => {
    if (!ctx.director) return error(503, "El Director no está configurado.");
    const texto = String(cuerpo.mensaje || "").trim();
    if (!texto) return error(400, "Falta el mensaje.");
    // Sin id: sigue la conversación abierta de esta persona (salvo nueva:true). Con id: esa, si es suya.
    let previa = null;
    if (cuerpo.conversacion) { previa = ctx.db.conversacion(Number(cuerpo.conversacion)); if (previa && previa.quien !== quien) previa = null; }
    else if (!cuerpo.nueva) previa = ctx.db.conversacionActual(quien);
    const r = await ctx.director.responder(texto, { conversacion: previa?.mensajes || [], conversacionId: previa?.id || null, quien });
    // conversación nueva: si la pregunta nombra a una sola compañía, ese es su tema (la persona lo puede cambiar)
    let grupo = null;
    if (!previa) { try { const rc = join(ctx.raiz, "data", "companias.json"); grupo = existsSync(rc) ? temaDe(texto, JSON.parse(readFileSync(rc, "utf8"))) : null; } catch { grupo = null; } }
    const id = ctx.db.guardarConversacion(previa?.id || null, { quien, grupo, modo: r.modo, mensajes: r.conversacion, turno: { pregunta: texto, respuesta: r.respuesta, pasos: r.pasos, cuando: new Date().toISOString(), truncado: r.truncado || undefined } });
    if (!previa) ctx.db.purgarConversaciones(retencion(ctx));
    ctx.db.auditar(quien, "preguntar", "conversacion", id, { pregunta: texto.slice(0, 200), pasos: r.pasos.map(x => x.herramienta) });
    return { conversacion: id, respuesta: r.respuesta, pasos: r.pasos, modo: r.modo, truncado: r.truncado || false };
  });

  ruta("GET", "/api/auditoria", (q, p, c, quien, ctx) => ctx.db.auditoria(Number(q.limite || 100)));
  ruta("GET", "/api/companias", (q, p, c, quien, ctx) => {
    const r = join(ctx.raiz, "data", "companias.json");
    const todas = existsSync(r) ? JSON.parse(readFileSync(r, "utf8")) : [];
    if (!esReceptor(ctx)) return todas;
    const mias = new Set(ctx.db.casos({ receptor: buzon(ctx), seguimiento: "todos", limite: 10000 }).map(x => x.compania_id));
    return todas.filter(x => mias.has(x.id));
  }, AMBOS);

  // --- usuarios: el directorio central. En cada ambiente se ven las personas con acceso a ÉL (administradores
  // incluidos); un administrador además ve todas las cuentas con sus ambientes y puede dar o quitar acceso.
  const esAdmin = ctx => Boolean(ctx.usuario?.administrador);
  const soloAdmin = ctx => esAdmin(ctx) ? null : error(403, "Solo un administrador puede hacer esto.");
  ruta("GET", "/api/usuarios", (q, p, c, quien, ctx) => esAdmin(ctx) && q.todos === "si" ? directorio.todasLasCuentas() : directorio.usuariosDe(ctx.inquilino.id));
  // Alta en este ambiente: crea la cuenta si no existe y le da acceso aquí con el rol; por omisión con contraseña
  // temporal (se devuelve UNA vez). Con el token del servicio y desde afuera solo mientras no haya contables con
  // contraseña (el primer alta); después, crear contables pide sesión personal.
  const soloConSesion = ctx => ctx.remota && !ctx.usuario && directorio.hayContableConClave();
  ruta("POST", "/api/usuarios", (q, p, cuerpo, quien, ctx) => {
    const rol = cuerpo.rol || "receptor";
    if (!["contable", "receptor"].includes(rol)) return error(400, "Rol inválido.");
    if (rol === "contable" && soloConSesion(ctx)) return error(403, "Para crear contables entre con su propio usuario y contraseña, no con el token.");
    const existia = directorio.cuentaPorCorreo(cuerpo.correo);
    let u; try { u = directorio.crearCuenta({ correo: cuerpo.correo, nombre: cuerpo.nombre || null, quien }); directorio.darAcceso(u.id, ctx.inquilino.id, rol, quien); } catch (e) { return error(400, e.message); }
    // contraseña temporal solo si la cuenta es nueva o todavía no tiene contraseña: a una persona que ya entra en otro ambiente no se le cambia
    const claveTemporal = cuerpo.conClave === false || (existia && existia.clave_hash) ? null : directorio.claveTemporal(u.id, quien);
    return { ...directorio.usuariosDe(ctx.inquilino.id).find(x => x.id === u.id), claveTemporal, yaExistia: Boolean(existia) };
  });
  // Acceso a ambientes (administrador): {ambientes: [{id, rol}]} reemplaza las membresías de la persona.
  ruta("POST", "/api/usuarios/:id/ambientes", (q, p, cuerpo, quien, ctx) => {
    if (soloAdmin(ctx)) return soloAdmin(ctx);
    const u = directorio.cuenta(Number(p.id));
    if (!u || !u.activo) return error(404, "No existe esa cuenta o está inactiva.");
    const validos = new Set(inquilinos().map(i => i.id));
    const deseados = (Array.isArray(cuerpo.ambientes) ? cuerpo.ambientes : []).map(a => ({ id: String(a.id || "").toLowerCase(), rol: a.rol || "contable" }));
    if (deseados.some(a => !validos.has(a.id))) return error(400, "Uno de los ambientes no existe.");
    try {
      for (const m of directorio.membresias(u.id)) if (!deseados.some(a => a.id === m.inquilino)) directorio.quitarAcceso(u.id, m.inquilino, quien);
      for (const a of deseados) directorio.darAcceso(u.id, a.id, a.rol, quien);
    } catch (e) { return error(400, e.message); }
    return { id: u.id, ambientes: directorio.membresias(u.id) };
  });
  ruta("POST", "/api/usuarios/:id/administrador", (q, p, cuerpo, quien, ctx) => {
    if (soloAdmin(ctx)) return soloAdmin(ctx);
    try { directorio.hacerAdministrador(Number(p.id), cuerpo.administrador !== false, quien); } catch (e) { return error(400, e.message); }
    return { id: Number(p.id), administrador: cuerpo.administrador !== false };
  });
  // Reiniciar la contraseña de alguien: nueva temporal, se devuelve una vez, sus sesiones se cierran.
  ruta("POST", "/api/usuarios/:id/clave", (q, p, cuerpo, quien, ctx) => {
    const u = directorio.cuenta(Number(p.id));
    if (!u || !u.activo) return error(404, "No existe ese usuario o está inactivo.");
    if (soloConSesion(ctx)) return error(403, "Para reiniciar contraseñas entre con su propio usuario y contraseña, no con el token.");
    if (u.administrador && !esAdmin(ctx)) return error(403, "La contraseña de un administrador la reinicia otro administrador.");
    return { id: u.id, correo: u.correo, claveTemporal: directorio.claveTemporal(u.id, quien) };
  });
  // Tokens personales para el plugin y la API: los crea y revoca cada persona con su sesión (no con el token
  // del servicio ni con otro token personal: un token no fabrica tokens). Un token sirve en todos sus ambientes.
  const soloSesion = ctx => ctx.usuario && ctx.sesionHash ? null : error(400, "Entre con su correo y contraseña para administrar sus tokens.");
  ruta("GET", "/api/acceso/tokens", (q, p, c, quien, ctx) => soloSesion(ctx) || directorio.tokensApi(ctx.usuario.id));
  ruta("POST", "/api/acceso/tokens", (q, p, cuerpo, quien, ctx) => {
    if (soloSesion(ctx)) return soloSesion(ctx);
    if (ctx.usuario.rol !== "contable") return error(403, "Solo los contables usan el plugin.");
    try { return directorio.crearTokenApi(ctx.usuario.id, cuerpo.nombre, quien); } catch (e) { return error(400, e.message); }
  });
  // Archivo del plugin para OTRA persona: un contable con sesión emite un token personal a nombre de un contable
  // con acceso a este ambiente y recibe el oficina-hacienda.json ya armado (url, token, quien) para entregárselo.
  // El token es de esa persona (ella lo ve en su lista y lo puede revocar); queda auditado quién lo emitió.
  ruta("POST", "/api/usuarios/:id/plugin", (q, p, cuerpo, quien, ctx) => {
    if (soloSesion(ctx)) return soloSesion(ctx);
    if (ctx.usuario.rol !== "contable") return error(403, "Solo un contable emite archivos del plugin.");
    const u = directorio.cuenta(Number(p.id));
    if (!u || !u.activo) return error(404, "No existe ese usuario o está inactivo.");
    if (directorio.rolEn(u, ctx.inquilino.id) !== "contable") return error(400, "El plugin es para contables con acceso a este ambiente; los receptores no declaran.");
    const base = String(cuerpo.base || "").replace(/\/+$/, "");
    if (!/^https?:\/\//.test(base)) return error(400, "Falta la dirección de la Oficina (base).");
    const emitido = `plugin de ${u.nombre || u.correo} (emitido por ${ctx.usuario.nombre || ctx.usuario.correo})`;
    let t; try { t = directorio.crearTokenApi(u.id, emitido, quien); } catch (e) { return error(400, e.message); }
    return { archivo: { url: base + (ctx.prefijo || ""), token: t.token, quien: `plugin (${u.nombre || u.correo})` }, nombreArchivo: "oficina-hacienda.json", tokenId: t.id, para: { id: u.id, correo: u.correo, nombre: u.nombre } };
  });
  ruta("POST", "/api/acceso/tokens/:id/revocar", (q, p, cuerpo, quien, ctx) => {
    if (soloSesion(ctx)) return soloSesion(ctx);
    try { directorio.revocarTokenApi(Number(p.id), ctx.usuario.id, quien); return { ok: true }; } catch (e) { return error(404, e.message); }
  });
  // La propia: con sesión personal (token no: no hay «propia»). Cierra las otras sesiones de la persona.
  ruta("POST", "/api/acceso/cambiar-clave", (q, p, cuerpo, quien, ctx) => {
    if (!ctx.usuario) return error(400, "Entre con su correo y contraseña para cambiarla.");
    try { directorio.cambiarClave(ctx.usuario.id, cuerpo.actual, cuerpo.nueva, quien); } catch (e) { return error(400, e.message); }
    directorio.cerrarSesionesDe(ctx.usuario.id, { excepto: ctx.sesionHash || null });
    return { ok: true };
  }, AMBOS);
  // Quitar: un administrador desactiva la cuenta entera; un contable solo le quita el acceso a este ambiente.
  ruta("POST", "/api/usuarios/:id/desactivar", (q, p, cuerpo, quien, ctx) => {
    const u = directorio.cuenta(Number(p.id));
    if (!u) return error(404, "No existe esa cuenta.");
    if (u.administrador && !esAdmin(ctx)) return error(403, "A un administrador solo lo desactiva otro administrador.");
    if (ctx.usuario && u.id === ctx.usuario.id) return error(400, "No puede desactivarse a sí mismo.");
    if (esAdmin(ctx) && cuerpo.cuenta !== false) {
      if (u.administrador && directorio.administradores().length <= 1) return error(400, "Es el único administrador.");
      directorio.desactivarCuenta(u.id, quien); return { ok: true, cuenta: true };
    }
    directorio.quitarAcceso(u.id, ctx.inquilino.id, quien);
    return { ok: true, cuenta: false };
  });
  ruta("POST", "/api/usuarios/:id/invitar", async (q, p, cuerpo, quien, ctx) => {
    const u = directorio.cuenta(Number(p.id));
    if (!u || !u.activo) return error(404, "No existe ese usuario o está desactivado.");
    const token = randomBytes(24).toString("base64url");
    const vence = directorio.crearInvitacion(u.id, hash(token), { quien });
    ctx.db.auditar(quien, "invitar", "usuario", u.id, { vence });
    const base = String(cuerpo.base || "").replace(/\/+$/, "");
    const enlace = `${base}${ctx.prefijo || ""}/?t=${token}`;
    let enviado = false, errorCorreo = null;
    if (cuerpo.enviar !== false && ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER && ctx.cfg.SMTP_PASS) {
      try {
        await enviarCorreo({ cfg: ctx.cfg, para: u.correo, asunto: `Su acceso a la Oficina ${ctx.inquilino.nombre}`,
          html: `<p>Hola${u.nombre ? " " + esc(u.nombre) : ""}. Entre a la Oficina ${esc(ctx.inquilino.nombre)} con este enlace (vale una sola vez, hasta ${esc(vence.slice(0, 16).replace("T", " "))} UTC):</p><p><a href="${esc(enlace)}">${esc(enlace)}</a></p>`,
          texto: `Entre a la Oficina ${ctx.inquilino.nombre} con este enlace (una sola vez): ${enlace}` });
        enviado = true;
      } catch (e) { errorCorreo = e.message; }
    }
    return { enlace, vence, enviado, errorCorreo };
  });
  // --- conexiones probadas de verdad (Odoo, API de Claude, correo, plugin); ?probar=si fuerza la prueba
  ruta("GET", "/api/conexiones", (q, p, c, quien, ctx) => conexiones(ctx, { probar: q.probar === "si" }));

  // --- ambientes: la misma Oficina conectada a varios Odoo (iasima, sima, otros clientes). Pestaña Ambientes.
  const describirAmbiente = (i, ctx) => ({ id: i.id, nombre: i.nombre, color: i.color, prefijo: `/t/${i.id}`, actual: i.id === ctx.inquilino.id, origen: i.origen || "entorno",
    odoo: { url: i.cfg.ODOO_SIMULADO ? `simulado: ${i.cfg.ODOO_SIMULADO}` : (i.cfg.ODOO_URL || null), db: i.cfg.ODOO_DB || null, usuario: i.cfg.ODOO_USER || null }, creadoPor: i.creadoPor || null, creadoEn: i.creadoEn || null });
  // Solo los ambientes a los que la persona tiene acceso (un administrador: todos). Con el token del servicio: todos.
  const ambientesVisibles = ctx => { if (!ctx.usuario) return inquilinos(); const ok = new Set(directorio.ambientesDe(ctx.usuario, inquilinos().map(i => i.id)).map(a => a.inquilino)); return inquilinos().filter(i => ok.has(i.id)); };
  ruta("GET", "/api/ambientes", (q, p, c, quien, ctx) => ({ ambientes: ambientesVisibles(ctx).map(i => describirAmbiente(i, ctx)), sePuedenAgregar: Boolean(agregarAmbiente) && (!ctx.usuario || esAdmin(ctx)), firma: firma ? { nombre: firma.nombre } : null }), AMBOS);
  // Probar una conexión antes de guardarla: entra a Odoo y cuenta compañías. Nunca guarda nada.
  const probarOdoo = async a => {
    const odoo = new Odoo({ url: a.odooUrl, db: a.odooDb, user: a.odooUser, password: a.odooPassword, timeoutMs: 30_000, reintentos: 0 });
    await odoo.conectar();
    const companias = await odoo.leer("res.company", "search_count", [[]], {});
    const [info] = await odoo.leer("res.users", "search_read", [[["login", "=", a.odooUser]], ["name", "login"]], { limit: 1 }).catch(() => [null]);
    return { ok: true, companias, usuario: info?.name || a.odooUser };
  };
  ruta("POST", "/api/ambientes/probar", async (q, p, cuerpo, quien, ctx) => {
    let a; try { a = validarAmbiente(cuerpo); } catch (e) { return error(400, e.message); }
    try { return await probarOdoo(a); } catch (e) { return error(502, `No se pudo entrar a ${a.odooUrl} (base ${a.odooDb}, usuario ${a.odooUser}): ${e.message}`); }
  });
  ruta("POST", "/api/ambientes", async (q, p, cuerpo, quien, ctx) => {
    if (!agregarAmbiente) return error(501, "Este servicio no permite agregar ambientes en caliente.");
    if (ctx.usuario && !esAdmin(ctx)) return error(403, "Solo un administrador crea ambientes.");
    let a; try { a = validarAmbiente(cuerpo); } catch (e) { return error(400, e.message); }
    if (inquilinos().some(i => i.id === a.id)) return error(409, `Ya existe un ambiente con el identificador «${a.id}».`);
    let prueba; try { prueba = await probarOdoo(a); } catch (e) { return error(502, `No se guardó: no se pudo entrar a ${a.odooUrl} (base ${a.odooDb}, usuario ${a.odooUser}): ${e.message}`); }
    const guardado = { ...a, creadoPor: quien, creadoEn: new Date().toISOString() };
    guardarAmbientes(raizProyecto, [...leerAmbientes(raizProyecto).filter(x => x.id !== a.id), guardado]);
    const globales = Object.fromEntries(Object.entries(ctx.cfg).filter(([k]) => !/^(ODOO_|BASE_DE_DATOS)/.test(k)));
    const nuevo = agregarAmbiente(inquilinoDeAmbiente(guardado, globales, raizProyecto));
    // Entran al ambiente nuevo los administradores (de oficio) y todos los contables de la firma; los receptores no (son de un buzón).
    let copiados = 0;
    for (const c of directorio.contablesYAdministradores()) if (!c.administrador && directorio.darAcceso(c.id, a.id, "contable", quien)) copiados++;
    ctx.db.auditar(quien, "agregar-ambiente", "ambiente", null, { id: a.id, nombre: a.nombre, odooUrl: a.odooUrl, odooDb: a.odooDb, companias: prueba.companias, usuariosCopiados: copiados });
    directorio.auditar(quien, "agregar-ambiente", "ambiente", null, { id: a.id, contablesConAcceso: copiados, administradores: directorio.administradores().length });
    return { ...describirAmbiente(nuevo.inquilino, ctx), companias: prueba.companias, usuariosCopiados: copiados };
  });
  // Cambiar de ambiente: la sesión es una sola (cookie global), así que basta con verificar el acceso y decir a dónde ir.
  ruta("POST", "/api/ambientes/:id/cambiar", (q, p, cuerpo, quien, ctx) => {
    const destino = contextos.find(c => c.inquilino.id === String(p.id).toLowerCase());
    if (!destino) return error(404, "No existe ese ambiente.");
    if (destino.inquilino.id === ctx.inquilino.id) return { prefijo: ctx.prefijo || "" };
    if (ctx.usuario) {
      if (!directorio.rolEn(ctx.usuario, destino.inquilino.id)) return error(403, "No tiene acceso a ese ambiente: pídaselo a un administrador.");
      destino.db.auditar(quien, "entrar", "usuario", ctx.usuario.id, { con: "cambio de ambiente", desde: ctx.inquilino.id });
    } else if (destino.cfg.SERVICIO_TOKEN && destino.cfg.SERVICIO_TOKEN !== ctx.cfg.SERVICIO_TOKEN) return error(403, "El otro ambiente tiene otro token: entre allá con su usuario y contraseña.");
    const traslado = !ctx.usuario && destino.cfg.SERVICIO_TOKEN ? { tipo: "token" } : null;
    return { prefijo: `/t/${destino.inquilino.id}`, nombre: destino.inquilino.nombre, ...(traslado ? { __traslado: { destino, traslado } } : {}) };
  }, AMBOS);

  // Un usuario ya registrado pide su enlace por correo (solo funciona con SMTP; nunca revela si el correo existe).
  ruta("POST", "/api/acceso/pedir", async (q, p, cuerpo, quien, ctx) => {
    const u = directorio.cuentaPorCorreo(cuerpo.correo);
    if (!(ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER && ctx.cfg.SMTP_PASS)) return error(503, "El envío de correo no está configurado; pida el enlace a su contador.");
    if (u && u.activo) {
      const token = randomBytes(24).toString("base64url");
      directorio.crearInvitacion(u.id, hash(token), { minutos: 30, quien: "acceso/pedir" });
      const enlace = `${String(cuerpo.base || "").replace(/\/+$/, "")}${ctx.prefijo || ""}/?t=${token}`;
      try { await enviarCorreo({ cfg: ctx.cfg, para: u.correo, asunto: `Su enlace de acceso a la Oficina ${ctx.inquilino.nombre}`, html: `<p><a href="${esc(enlace)}">${esc(enlace)}</a> (vale 30 minutos, una sola vez)</p>`, texto: enlace }); }
      catch { /* no se revela nada */ }
    }
    return { ok: true, mensaje: "Si el correo está registrado, el enlace va en camino." };
  }, ["publico"]);

  // --- recuperar contraseña (desde un ambiente o desde la entrada de la firma). Nunca revela si el correo existe.
  // El correo sale con el SMTP del ambiente; en la raíz, con el del primer ambiente que lo tenga configurado.
  const cfgCorreo = ctx => (ctx && ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER && ctx.cfg.SMTP_PASS) ? ctx.cfg : (contextos.find(c => c.cfg.SMTP_HOST && c.cfg.SMTP_USER && c.cfg.SMTP_PASS) || {}).cfg || null;
  async function recuperarContrasena({ correo, base, ctx, ip }) {
    const cfg = cfgCorreo(ctx);
    const u = directorio.cuentaPorCorreo(correo);
    // Sin correo configurado no se puede mandar el enlace: la solicitud queda para un administrador (la ve en Usuarios)
    // y la respuesta es la misma exista o no la cuenta (Error 40 del log del 24-dic: antes solo decía «no está configurado»).
    if (!cfg) {
      if (u && u.activo) directorio.solicitarClave(u.id, { ip });
      return { ok: true, sinCorreo: true, mensaje: "Esta Oficina todavía no envía correos. Si su correo está registrado, la solicitud quedó para un administrador: le dará una contraseña temporal para entrar." };
    }
    if (u && u.activo) {
      const token = randomBytes(24).toString("base64url");
      let vence; try { vence = directorio.crearRestablecimiento(u.id, hash(token), { minutos: 30, ip }); } catch { vence = null; }
      if (vence) {
        const enlace = `${String(base || "").replace(/\/+$/, "")}${ctx?.prefijo || ""}/?r=${token}`;
        const nombre = ctx ? ctx.inquilino.nombre : (firma ? firma.nombre : "la Oficina");
        try {
          await enviarCorreo({ cfg, para: u.correo, asunto: `Restablecer su contraseña de la Oficina ${nombre}`,
            html: `<p>Hola${u.nombre ? " " + esc(u.nombre) : ""}. Alguien pidió restablecer la contraseña de su cuenta en la Oficina ${esc(nombre)}. Si fue usted, entre aquí y elija una contraseña nueva (vale 30 minutos, una sola vez):</p><p><a href="${esc(enlace)}">${esc(enlace)}</a></p><p>Si no fue usted, no haga nada: su contraseña actual sigue igual.</p>`,
            texto: `Para restablecer su contraseña de la Oficina ${nombre} entre aquí (vale 30 minutos, una sola vez): ${enlace}\nSi no fue usted, no haga nada.` });
        } catch (e) { log(`recuperar contraseña: no se pudo enviar el correo (${e.message})`); }
      }
    }
    return { ok: true, mensaje: "Si el correo está registrado, el enlace para restablecer la contraseña va en camino. Revise también el correo no deseado." };
  }
  ruta("POST", "/api/acceso/recuperar", (q, p, cuerpo, quien, ctx) => recuperarContrasena({ correo: cuerpo.correo, base: cuerpo.base, ctx, ip: ctx.ip || null }), ["publico"]);
  ruta("GET", "/api/acceso/restablecer", (q) => { const v = directorio.restablecimientoVigente(hash(String(q.token || ""))); return v ? { ok: true, correo: v.correo, nombre: v.nombre } : error(410, "El enlace no es válido, ya se usó o venció. Pida uno nuevo."); }, ["publico"]);

  // lista de inquilinos (para el selector cuando hay varios y ninguno se puede deducir)
  const listaInquilinos = () => inquilinos().map(i => ({ ...marcaDe(i), prefijo: `/t/${i.id}` }));

  // Restablecer con el enlace: define la contraseña, cierra las sesiones anteriores y deja a la persona dentro.
  async function restablecerYEntrar(req, res, { ip, auditarEn = null, vista }) {
    const cuerpo = await leerCuerpo(req);
    let u; try { u = directorio.restablecerClave(hash(String(cuerpo.token || "")), cuerpo.clave, { ip }); } catch (e) { intentos.fallo(ip); return responder(res, 400, { error: e.message }); }
    intentos.limpiar(ip);
    const id = randomBytes(24).toString("base64url"); directorio.crearSesion(hash(id), u.id);
    if (auditarEn) auditarEn.auditar(u.nombre ? `${u.nombre} <${u.correo}>` : u.correo, "entrar", "usuario", u.id, { con: "restablecer contraseña" });
    res.setHeader("Set-Cookie", `sesion_oficina=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}`);
    return responder(res, 200, { ok: true, usuario: vista(u) });
  }

  // --- la entrada de la firma (raíz del dominio en modo firma): entrar, ver los ambientes propios, salir.
  // Solo habla con el directorio; nada de un ambiente en particular. Si la persona tiene un solo ambiente, la app la
  // manda directo a él.
  const intentos = new Limitador({ maximo: 10, ventanaMs: 15 * 60 * 1000 });
  const marcaFirma = () => ({ id: "firma", nombre: firma.nombre, color: firma.color || null, logo: firma.logo || null, dominio: null, firma: true });
  async function entradaFirma(req, res, url, { remota, ip }) {
    const pathname = url.pathname;
    const algunToken = contextos.some(c => c.cfg.SERVICIO_TOKEN);
    if (remota && !algunToken && !directorio.hayContableConClave()) return responder(res, 403, { error: "Esta oficina no acepta conexiones remotas todavía: configure SERVICIO_TOKEN en el servicio para crear el primer usuario." });
    if (!pathname.startsWith("/api/")) return estatico(res, raizProyecto, pathname);
    if (req.method === "POST" && !esJSON(req)) return responder(res, 415, { error: "Las peticiones tienen que ser JSON." });
    if (req.method === "POST" && origenAjeno(req)) return responder(res, 403, { error: "Origen no permitido." });
    const nombreSesion = "sesion_oficina", seguro = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
    const todos = inquilinos().map(i => i.id);
    const ambientesDe = u => directorio.ambientesDe(u, todos).map(a => { const i = inquilinos().find(x => x.id === a.inquilino); return { id: a.inquilino, nombre: i?.nombre || a.inquilino, color: i?.color || null, prefijo: `/t/${a.inquilino}`, rol: a.rol }; });
    const vista = u => ({ correo: u.correo, nombre: u.nombre, administrador: Boolean(u.administrador), claveTemporal: Boolean(u.clave_temporal), rol: u.administrador ? "contable" : null, ambientes: ambientesDe(u) });
    const abrir = (u, con) => { const id = randomBytes(24).toString("base64url"); directorio.crearSesion(hash(id), u.id); directorio.auditar(u.nombre ? `${u.nombre} <${u.correo}>` : u.correo, "entrar", "cuenta", u.id, { con, desde: "firma" }); res.setHeader("Set-Cookie", `${nombreSesion}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${seguro}`); };
    const entradas = ["/api/acceso/entrar", "/api/acceso/clave", "/api/acceso/recuperar", "/api/acceso/restablecer"];
    if (req.method === "POST" && entradas.includes(pathname) && intentos.bloqueado(ip)) return responder(res, 429, { error: "Demasiados intentos. Espere 15 minutos." });
    if (pathname === "/api/acceso/recuperar" && req.method === "POST") { const cuerpo = await leerCuerpo(req); const out = await recuperarContrasena({ correo: cuerpo.correo, base: cuerpo.base, ctx: null, ip }); return out.__error ? responder(res, out.__error, { error: out.mensaje }) : responder(res, 200, out); }
    if (pathname === "/api/acceso/restablecer" && req.method === "GET") { const v = directorio.restablecimientoVigente(hash(String(url.searchParams.get("token") || ""))); return v ? responder(res, 200, { ok: true, correo: v.correo, nombre: v.nombre }) : responder(res, 410, { error: "El enlace no es válido, ya se usó o venció. Pida uno nuevo." }); }
    if (pathname === "/api/acceso/restablecer" && req.method === "POST") return restablecerYEntrar(req, res, { ip, vista });
    if (pathname === "/api/acceso/clave" && req.method === "POST") {
      const cuerpo = await leerCuerpo(req);
      const u = directorio.verificarClave(cuerpo.correo, cuerpo.clave);
      if (!u) { intentos.fallo(ip); log(`Contraseña incorrecta desde ${ip} (firma)`); return responder(res, 401, { error: "Correo o contraseña incorrectos." }); }
      intentos.limpiar(ip); abrir(u, "contraseña");
      return responder(res, 200, { ok: true, usuario: vista(u) });
    }
    if (pathname === "/api/acceso/entrar" && req.method === "POST") {
      const cuerpo = await leerCuerpo(req);
      const u = directorio.canjearInvitacion(hash(String(cuerpo.token || "")));
      if (!u) { intentos.fallo(ip); return responder(res, 401, { error: "El enlace no es válido, ya se usó o venció. Pida uno nuevo." }); }
      abrir(u, "enlace");
      return responder(res, 200, { ok: true, usuario: vista(u) });
    }
    if ((pathname === "/api/salir" || pathname === "/api/acceso/salir") && req.method === "POST") {
      directorio.cerrarSesion(hash(cookie(req, nombreSesion)));
      res.setHeader("Set-Cookie", `${nombreSesion}=; Path=/; HttpOnly; Max-Age=0`);
      return responder(res, 200, { ok: true });
    }
    const u = directorio.cuentaDeSesion(hash(cookie(req, nombreSesion)));
    if (pathname === "/api/acceso/cambiar-clave" && req.method === "POST") {
      if (!u) return responder(res, 400, { error: "Entre con su correo y contraseña para cambiarla." });
      const cuerpo = await leerCuerpo(req);
      try { directorio.cambiarClave(u.id, cuerpo.actual, cuerpo.nueva, u.correo); } catch (e) { return responder(res, 400, { error: e.message }); }
      directorio.cerrarSesionesDe(u.id, { excepto: hash(cookie(req, nombreSesion)) });
      return responder(res, 200, { ok: true });
    }
    if (!u) return responder(res, 401, { error: "Hace falta entrar.", entrar: true, inquilino: marcaFirma(), prefijo: "", smtp: Boolean(cfgCorreo(null)), conClaves: directorio.hayContableConClave(), firma: true });
    if (pathname === "/api/estado" || pathname === "/api/firma") return responder(res, 200, { firma: marcaFirma(), inquilino: marcaFirma(), prefijo: "", usuario: vista(u), ambientes: ambientesDe(u), inquilinos: todos.length, ahora: new Date().toISOString() });
    return responder(res, 404, { error: "En la entrada de la firma solo se entra y se elige el ambiente: /t/<id>/api/… para lo demás.", firma: true });
  }

  // --- el servidor
  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const q = Object.fromEntries(url.searchParams);
    const remota = esRemota(req), ip = ipDe(req);
    try {
      if (url.pathname === "/api/inquilinos") return responder(res, 200, listaInquilinos());
      const r0 = resolverInquilino(inquilinos(), { host: req.headers.host || "", pathname: url.pathname, firma: Boolean(firma) });
      if (!r0 && firma) return entradaFirma(req, res, url, { remota, ip });
      if (!r0) {
        // varios inquilinos y la URL no dice cuál: la app muestra el selector
        if (url.pathname.startsWith("/api/")) return responder(res, 404, { error: "Indique el inquilino: /t/<id>/api/…", inquilinos: listaInquilinos() });
        return estatico(res, raizProyecto, url.pathname);
      }
      const ctx0 = contextos.find(c => c.inquilino === r0.inquilino);
      const ctx = { ...ctx0, prefijo: r0.prefijo, remota };
      const pathname = r0.ruta;
      const token = ctx.cfg.SERVICIO_TOKEN || "";
      const nombreCookie = `oficina_${ctx.inquilino.id}`;
      // Hacia afuera (túnel, proxy u otra máquina) solo se sirve si hay con qué entrar: usuarios con contraseña
      // (y sus tokens personales) o el SERVICIO_TOKEN. Sin ninguno, la Oficina es solo de esta PC.
      const conUsuarios = directorio.hayContableConClave();
      if (remota && !token && !conUsuarios) {
        log(`Acceso remoto rechazado (${ip}) a ${url.pathname}: sin SERVICIO_TOKEN ni usuarios con contraseña`);
        return responder(res, 403, { error: "Esta oficina no acepta conexiones remotas todavía: configure SERVICIO_TOKEN en el servicio para crear el primer usuario." });
      }
      if (req.method === "POST" && !esJSON(req)) return responder(res, 415, { error: "Las peticiones tienen que ser JSON." });
      const bearer = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      const porBearer = Boolean(token) && igual(String(req.headers.authorization || ""), `Bearer ${token}`);
      // Token personal (ofi_…): la petición es de esa persona; su rol aquí sale de sus membresías (administrador: contable).
      const cuentaToken = !porBearer && bearer.startsWith("ofi_") ? directorio.cuentaDeTokenApi(bearer) : null;
      if (!porBearer && bearer && !cuentaToken) { intentos.fallo(ip); log(`Token no válido desde ${ip} a ${pathname}`); return responder(res, 401, { error: "El token no es válido o fue revocado. Cree uno nuevo en la Oficina (Hacienda → Token para el plugin)." }); }
      if (cuentaToken && !directorio.rolEn(cuentaToken, ctx.inquilino.id)) { log(`Token de ${cuentaToken.correo} sin acceso a ${ctx.inquilino.id} (${ip})`); return responder(res, 403, { error: `Su cuenta no tiene acceso al ambiente ${ctx.inquilino.nombre}: pídaselo a un administrador.`, sinAcceso: true }); }
      const porTokenPersonal = cuentaToken ? { ...directorio.enAmbiente(cuentaToken, ctx.inquilino.id), tokenApi: cuentaToken.tokenApi } : null;
      if (req.method === "POST" && !porBearer && !porTokenPersonal && origenAjeno(req)) {
        log(`POST con origen ajeno rechazado (${ip}): ${req.headers.origin} → ${url.pathname}`);
        return responder(res, 403, { error: "Origen no permitido." });
      }
      const entradas = ["/api/entrar", "/api/acceso/entrar", "/api/acceso/clave", "/api/acceso/primero", "/api/acceso/recuperar", "/api/acceso/restablecer"];
      if (req.method === "POST" && entradas.includes(pathname) && intentos.bloqueado(ip)) return responder(res, 429, { error: "Demasiados intentos. Espere 15 minutos." });
      ctx.ip = ip;
      // Una sola cookie de sesión para todos los ambientes (Path=/): la persona entra una vez y cambia de ambiente sin volver a entrar.
      const nombreSesion = "sesion_oficina";
      const seguro = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
      const cookieSesion = id => `${nombreSesion}=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${seguro}`;
      const abrirSesion = (u, con) => { const id = randomBytes(24).toString("base64url"); directorio.crearSesion(hash(id), u.id); ctx.db.auditar(u.nombre ? `${u.nombre} <${u.correo}>` : u.correo, "entrar", "usuario", u.id, { con }); res.setHeader("Set-Cookie", cookieSesion(id)); };
      const vistaUsuario = u => { const e = directorio.enAmbiente(u, ctx.inquilino.id); return { correo: u.correo, nombre: u.nombre, rol: e.rol, administrador: e.administrador, claveTemporal: Boolean(u.clave_temporal), ambientes: directorio.ambientesDe(u, inquilinos().map(i => i.id)) }; };

      // Entrar: valida el token y lo deja en una cookie (HttpOnly) para la app y la oficina 2D.
      if (pathname === "/api/entrar" && req.method === "POST") {
        const cuerpo = await leerCuerpo(req);
        if (!token) return responder(res, 200, { ok: true, token: false });
        if (!igual(String(cuerpo.token || ""), token)) { intentos.fallo(ip); log(`Token incorrecto desde ${ip}`); return responder(res, 401, { error: "Token incorrecto." }); }
        intentos.limpiar(ip);
        res.setHeader("Set-Cookie", `${nombreCookie}=${firmar(token)}; Path=${r0.prefijo || "/"}; HttpOnly; SameSite=Strict; Max-Age=2592000${seguro}`);
        return responder(res, 200, { ok: true, token: true });
      }
      // Primera vez (el directorio no tiene nadie con poder de contable y contraseña): con el token del servicio se
      // crea el primer ADMINISTRADOR, con su correo y su contraseña, y queda dentro. Después de eso el token ya no
      // sirve para personas: los demás usuarios los crea un administrador o contable en la pestaña Usuarios.
      if (pathname === "/api/acceso/primero" && req.method === "POST") {
        const cuerpo = await leerCuerpo(req);
        if (directorio.hayContableConClave()) return responder(res, 409, { error: "Esta Oficina ya tiene contables con contraseña: pídale la suya a uno de ellos (pestaña Usuarios)." });
        if (token && !igual(String(cuerpo.token || ""), token)) { intentos.fallo(ip); log(`Token incorrecto (primer alta) desde ${ip}`); return responder(res, 401, { error: "Token incorrecto." }); }
        intentos.limpiar(ip);
        const clave = String(cuerpo.clave || "");
        if (clave.length < 10) return responder(res, 400, { error: "La contraseña debe tener al menos 10 caracteres." });
        if (clave.length > 200) return responder(res, 400, { error: "Contraseña demasiado larga." });
        let u;
        try { u = directorio.crearCuenta({ correo: cuerpo.correo, nombre: String(cuerpo.nombre || "").trim() || null, administrador: true, quien: "primer alta" }); directorio.ponerClave(u.id, cuerpo.clave, { temporal: false, quien: u.correo }); }
        catch (e) { return responder(res, 400, { error: e.message }); }
        abrirSesion(u, "primer alta");
        return responder(res, 200, { ok: true, usuario: vistaUsuario(u) });
      }
      if (pathname === "/api/salir" && req.method === "POST") {
        // Sale de todo: la sesión personal (si la hay) y la cookie del token.
        directorio.cerrarSesion(hash(cookie(req, nombreSesion)));
        res.setHeader("Set-Cookie", [`${nombreCookie}=; Path=${r0.prefijo || "/"}; HttpOnly; Max-Age=0`, `${nombreSesion}=; Path=/; HttpOnly; Max-Age=0`]);
        return responder(res, 200, { ok: true });
      }
      // Canje de una invitación: POST /api/acceso/entrar {token} → sesión en cookie.
      if (pathname === "/api/acceso/entrar" && req.method === "POST") {
        const cuerpo = await leerCuerpo(req);
        const u = directorio.canjearInvitacion(hash(String(cuerpo.token || "")));
        if (!u) { intentos.fallo(ip); return responder(res, 401, { error: "El enlace no es válido, ya se usó o venció. Pida uno nuevo." }); }
        abrirSesion(u, "enlace");
        return responder(res, 200, { ok: true, usuario: vistaUsuario(u) });
      }
      // Entrar con correo y contraseña: POST /api/acceso/clave {correo, clave} → sesión en cookie.
      if (pathname === "/api/acceso/clave" && req.method === "POST") {
        const cuerpo = await leerCuerpo(req);
        const u = directorio.verificarClave(cuerpo.correo, cuerpo.clave);
        if (!u) { intentos.fallo(ip); log(`Contraseña incorrecta desde ${ip}`); return responder(res, 401, { error: "Correo o contraseña incorrectos." }); }
        intentos.limpiar(ip);
        abrirSesion(u, "contraseña");
        return responder(res, 200, { ok: true, usuario: vistaUsuario(u) });
      }
      if (pathname === "/api/acceso/salir" && req.method === "POST") {
        directorio.cerrarSesion(hash(cookie(req, nombreSesion)));
        res.setHeader("Set-Cookie", `${nombreSesion}=; Path=/; HttpOnly; Max-Age=0`);
        return responder(res, 200, { ok: true });
      }
      if (pathname === "/api/acceso/restablecer" && req.method === "POST") return restablecerYEntrar(req, res, { ip, auditarEn: ctx.db, vista: vistaUsuario });

      // ¿Quién es? (1) token de servicio: contable sin nombre fijo; (2) sesión o token personal de una cuenta del directorio.
      const porToken = porBearer || (Boolean(token) && igual(cookie(req, nombreCookie), firmar(token)));
      // El plugin se identifica en cada llamada (X-Plugin: oficina-hacienda/0.2.0): la pestaña Hacienda lo muestra en verde.
      // Error 84 (log del 30-dic): la última conexión del plugin se guarda en el ambiente; antes vivía solo en memoria y
      // tras cada reinicio (cada despliegue) volvía a «nunca conectado».
      if (ctx0.pluginVisto === undefined) { try { ctx0.pluginVisto = JSON.parse(readFileSync(join(ctx0.raiz, "data", "plugin-visto.json"), "utf8")); } catch { ctx0.pluginVisto = null; } }
      const pluginAntes = ctx0.pluginVisto;
      if (req.headers["x-plugin"]) ctx0.pluginVisto = { cuando: new Date().toISOString(), version: String(req.headers["x-plugin"]).slice(0, 60), quien: String(req.headers["x-quien"] || "").slice(0, 120) };
      const sesionHash = hash(cookie(req, nombreSesion));
      const cuentaSesion = porTokenPersonal ? null : directorio.cuentaDeSesion(sesionHash);
      // Con sesión pero sin acceso a ESTE ambiente: no está «fuera», está en el ambiente equivocado.
      if (cuentaSesion && !directorio.rolEn(cuentaSesion, ctx.inquilino.id)) {
        const suyos = directorio.ambientesDe(cuentaSesion, inquilinos().map(i => i.id)).map(a => { const i = inquilinos().find(x => x.id === a.inquilino); return { id: a.inquilino, nombre: i?.nombre || a.inquilino, prefijo: `/t/${a.inquilino}`, rol: a.rol }; });
        if (pathname.startsWith("/api/")) return responder(res, 403, { error: `Su cuenta no tiene acceso al ambiente ${ctx.inquilino.nombre}: pídaselo a un administrador.`, sinAcceso: true, inquilino: marcaDe(ctx.inquilino), ambientes: suyos, usuario: { correo: cuentaSesion.correo, nombre: cuentaSesion.nombre } });
        if (pathname === "/oficina") return redirigir(res, (r0.prefijo || "") + "/");
        return estatico(res, raizProyecto, pathname);
      }
      const usuario = porTokenPersonal || (cuentaSesion ? directorio.enAmbiente(cuentaSesion, ctx.inquilino.id) : null);
      ctx.usuario = usuario; ctx.sesionHash = usuario && !porTokenPersonal ? sesionHash : null;
      if (porTokenPersonal && ctx0.pluginVisto && req.headers["x-plugin"]) ctx0.pluginVisto.quien = usuario.nombre ? `${usuario.nombre} <${usuario.correo}>` : usuario.correo;
      // Sin SERVICIO_TOKEN ni usuarios con contraseña, todo es contable (modo local de siempre).
      const autorizado = (!token && !conUsuarios) || porToken || Boolean(usuario);
      if (req.headers["x-plugin"]) {
        if (!autorizado) ctx0.pluginVisto = pluginAntes;       // una llamada que no entra no cuenta como conexión
        else if (!ctx0.pluginGuardado || Date.now() - ctx0.pluginGuardado > 60e3 || pluginAntes?.version !== ctx0.pluginVisto.version) {
          try { mkdirSync(join(ctx0.raiz, "data"), { recursive: true }); writeFileSync(join(ctx0.raiz, "data", "plugin-visto.json"), JSON.stringify(ctx0.pluginVisto)); ctx0.pluginGuardado = Date.now(); } catch { /* sin disco: sigue en memoria */ }
        }
      }
      if (!autorizado) {
        if (pathname.startsWith("/api/")) {
          const r = rutas.find(x => x.metodo === req.method && x.re.test(pathname));
          if (r && r.roles.includes("publico")) {
            const cuerpo = req.method === "POST" ? await leerCuerpo(req) : {};
            const out = await r.fn(q, pathname.match(r.re).groups || {}, cuerpo, "anónimo", ctx);
            return out && out.__error ? responder(res, out.__error, { error: out.mensaje }) : responder(res, 200, out ?? {});
          }
          return responder(res, 401, { error: "Hace falta entrar.", entrar: true, inquilino: marcaDe(ctx.inquilino), prefijo: ctx.prefijo || "", smtp: Boolean(ctx.cfg.SMTP_HOST && ctx.cfg.SMTP_USER && ctx.cfg.SMTP_PASS), conClaves: directorio.hayContableConClave() });
        }
        if (pathname === "/oficina") return redirigir(res, (r0.prefijo || "") + "/");
        return estatico(res, raizProyecto, pathname);
      }

      // Descarga del plugin empaquetado (solo contables): un zip con el nombre .plugin que Cowork acepta.
      if (pathname === `/api/plugin/${NOMBRE_ARCHIVO}` && req.method === "GET") {
        if (usuario && usuario.rol !== "contable") return responder(res, 403, { error: "Su acceso no permite esta descarga." });
        let zip; try { zip = empaquetarPlugin(raizProyecto); } catch (e) { return responder(res, 404, { error: e.message }); }
        res.writeHead(200, cabeceras({ "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${NOMBRE_ARCHIVO}"`, "Content-Length": zip.length, "Cache-Control": "no-store" }));
        return res.end(zip);
      }
      // Libro Excel de un paquete de estados NIIF (solo contables): se arma al vuelo desde el paquete guardado.
      const libro = pathname.match(/^\/api\/eeff\/(\d+)\/libro$/);
      if (libro && req.method === "GET") {
        if (usuario && usuario.rol !== "contable") return responder(res, 403, { error: "Su acceso no permite esta descarga." });
        const d = ctx.db.eeff(Number(libro[1]));
        if (!d) return responder(res, 404, { error: "No existe ese paquete." });
        const xlsx = eeffSrv.armarLibro(d.paquete);
        res.writeHead(200, cabeceras({ "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${eeffSrv.nombreArchivo(d)}"`, "Content-Length": xlsx.length, "Cache-Control": "no-store" }));
        return res.end(xlsx);
      }
      if (pathname.startsWith("/api/")) {
        const r = rutas.find(x => x.metodo === req.method && x.re.test(pathname));
        if (!r) return responder(res, 404, { error: "No existe esa ruta." });
        const rol = usuario ? usuario.rol : "contable";
        if (!r.roles.includes(rol) && !r.roles.includes("publico")) return responder(res, 403, { error: "Su acceso no permite esta acción." });
        // Escribir en Odoo o mandar correos desde afuera: con sesión personal en el navegador, no con el token
        // compartido ni con un token personal (el plugin y la API solo leen y registran).
        if (remota && (!usuario || porTokenPersonal) && RUTAS_CON_SESION.some(re => re.test(pathname)) && String(ctx.cfg.ESCRITURA_SIN_SESION || "").toLowerCase() !== "si") {
          ctx.db.auditar(usuario ? `${usuario.correo} (token personal, ${ip})` : `token (${ip})`, "rechazado", "ruta", null, { ruta: pathname, motivo: "escritura remota sin sesión" });
          return responder(res, 403, { error: "Desde fuera de la PC del servicio, ejecutar en Odoo o enviar correos requiere entrar con su enlace personal (pestaña Usuarios): así la auditoría lleva su nombre verificado." });
        }
        let cuerpo = {};
        if (req.method === "POST") cuerpo = await leerCuerpo(req, /^\/api\/(extractos|comprobantes)(\/|$)/.test(pathname) ? 30e6 : 1e6);
        const quien = usuario ? (usuario.nombre ? `${usuario.nombre} <${usuario.correo}>` : usuario.correo) : String(req.headers["x-quien"] || cuerpo.quien || "anónimo").slice(0, 120);
        const params = pathname.match(r.re).groups || {};
        const out = await r.fn(q, params, cuerpo, quien, ctx);
        if (out && out.__error) return responder(res, out.__error, { error: out.mensaje });
        if (out && out.__traslado) {
          const { destino, traslado } = out.__traslado; delete out.__traslado;
          const ruta = `/t/${destino.inquilino.id}`;
          if (traslado.tipo === "token") {
            res.setHeader("Set-Cookie", `oficina_${destino.inquilino.id}=${firmar(destino.cfg.SERVICIO_TOKEN)}; Path=${ruta}; HttpOnly; SameSite=Strict; Max-Age=2592000${seguro}`);
          }
        }
        return responder(res, 200, out ?? {});
      }
      // la oficina 2D del inquilino, armada en cada visita con la plantilla ACTUAL y las cifras de la
      // última corrida: así un despliegue nuevo se ve sin esperar a que corra Recepción.
      if (pathname === "/oficina") {
        if (esReceptor(ctx)) return redirigir(res, (r0.prefijo || "") + "/");
        const rutaEstado = join(ctx.raiz, "data", "estado.json");
        const estado = existsSync(rutaEstado) ? JSON.parse(readFileSync(rutaEstado, "utf8")) : { agentes: [] };
        const html = generarOficina({ raizProyecto, raiz: ctx.raiz, cfg: ctx.cfg, estado, marca: ctx.corridas?.marca || ctx.inquilino, prefijo: ctx.corridas?.prefijo ?? (r0.prefijo || "") });
        res.writeHead(200, cabeceras({ "Content-Type": TIPOS[".html"], "Cache-Control": "no-store" }, { html: true, marcoPropio: true }));
        return res.end(html);
      }
      return estatico(res, raizProyecto, pathname);
    } catch (e) {
      log(`API ${req.method} ${url.pathname}: ${e.message}`);
      responder(res, 500, { error: e.message });
    }
  });
  return servidor;
}

// archivos estáticos de la app web (ui/app), compartidos por todos los inquilinos
function estatico(res, raizProyecto, pathname) {
  const base = join(raizProyecto, "ui", "app");
  const archivo = normalize(join(base, pathname === "/" ? "index.html" : pathname));
  if (!archivo.startsWith(base + sep) || !existsSync(archivo)) return responder(res, 404, { error: "No existe." });
  res.writeHead(200, cabeceras({ "Content-Type": TIPOS[extname(archivo)] || "application/octet-stream" }, { html: extname(archivo) === ".html" }));
  res.end(readFileSync(archivo));
}

function normalizar(o) {
  if (o.contextos) return { contextos: o.contextos, raizProyecto: o.raizProyecto, log: o.log, agregarAmbiente: o.agregarAmbiente || null, directorio: o.directorio || null, firma: o.firma || null };
  const inquilino = o.inquilino || { id: "iasima", nombre: "IASIMA", color: null, logo: null, dominio: null, unico: true };
  return { contextos: [{ inquilino, db: o.db, corridas: o.corridas, programador: o.programador || null, director: o.director || null, cfg: o.cfg, raiz: o.raiz }],
    raizProyecto: o.raizProyecto || o.raiz, log: o.log, directorio: o.directorio || null };
}

const error = (codigo, mensaje) => ({ __error: codigo, mensaje });
// La cookie no lleva el token en claro sino un HMAC de él: sirve para entrar, no para leer el token.
const firmar = t => createHmac("sha256", "oficina-cookie|" + t).update(t).digest("hex");
const hash = t => createHash("sha256").update(String(t)).digest("hex");
const esc = s => String(s ?? "").replace(/[<>&"]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
function igual(a, b) { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && x.length > 0 && timingSafeEqual(x, y); }
function cookie(req, nombre) {
  const m = String(req.headers.cookie || "").split(";").map(s => s.trim()).find(s => s.startsWith(nombre + "="));
  return m ? decodeURIComponent(m.slice(nombre.length + 1)) : "";
}
function redirigir(res, a) { res.writeHead(302, cabeceras({ Location: a })); res.end(); }
function responder(res, codigo, obj) {
  res.writeHead(codigo, cabeceras({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }));
  res.end(JSON.stringify(obj));
}
// Hasta 1 MB; las rutas que reciben archivos (extractos, comprobantes) hasta 30 MB.
function leerCuerpo(req, max = 1e6) {
  return new Promise((ok, mal) => {
    let s = "";
    req.on("data", c => { s += c; if (s.length > max) { mal(new Error("Cuerpo demasiado grande")); req.destroy(); } });
    req.on("end", () => { try { ok(s ? JSON.parse(s) : {}); } catch { mal(new Error("JSON inválido")); } });
    req.on("error", mal);
  });
}
