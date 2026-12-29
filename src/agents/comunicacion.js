// VICTOR — COMUNICACIÓN. Redacta y despacha. No entra a Odoo.
//
// Recoge la bandeja que le deja Marta (data/bandeja-victor.json) y arma dos clases de piezas
// (Errores 59 y 60 del log del 27-dic):
//
//   · AVISOS AL CLIENTE (frente «afuera») — uno por receptor, solo con lo que el cliente puede
//     resolver: tiquetes, documentos rechazados, facturas a nombre de otra cédula y XML dañados.
//     En palabras del cliente: qué pasó y qué tiene que hacer. Nada de textos técnicos de Odoo.
//   · TEMAS INTERNOS (frente «interno») — uno por causa, para la oficina: impuestos que no existen
//     en Odoo, periodos fiscales, proveedores duplicados, cuentas obsoletas, unidades de medida,
//     errores del programa. NO van al cliente: antes se le mandaban a su buzón como «revisión interna».
//
// Doble candado, igual que el agente que escribe en Odoo: sin --enviar y sin SMTP
// configurado, Victor deja los correos redactados en ./reportes/borradores-victor-<fecha>/
// y no manda nada. Así se lee lo que iba a salir antes de que salga.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { diagnosticar } from "./diagnostico.js";

export const meta = {
  id: "comunicacion",
  nombre: "Victor",
  rol: "COMUNICACIÓN",
  puesto: "Redacta y despacha",
  modelo: null,
  escribe: false,          // no escribe en Odoo
  mandaCorreo: true,
  recibeDe: "recepcion"
};

const esc = s => String(s ?? "").replace(/[<>&]/g, c => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]));
const ETIQUETA_ESTADO = {
  isticket: "Tiquete electrónico", rejected: "Rechazado",
  duplicate: "Duplicidad", error: "Error de proceso",
  process: "En cola", vatiderror: "Error de identificación"
};

// Lo que ve el cliente en «Qué pasó» (Errores 45 y 59): sin jerga del buzón.
const QUE_PASO_CLIENTE = {
  isticket: "Es un tiquete electrónico, no se puede registrar en la contabilidad",
  rejected: "Fue rechazada y no entró a la contabilidad"
};
// Causas que resuelve el cliente con su proveedor: qué pasó y qué hacer, en llano (Error 59).
export const PARA_EL_CLIENTE = {
  "receptor-otra-cedula": detalle => ({
    titulo: "Facturas a nombre de otra cédula",
    que: `El proveedor emitió la factura a una cédula que no es la de la compañía${detalle ? ` (puso la ${String(detalle).replace(/^cédula\s*/i, "")})` : ""}, y por eso no se puede registrar en su contabilidad.`,
    hacer: "Pídale al proveedor que la anule con una nota de crédito y la emita de nuevo con la cédula correcta de la compañía. Si la factura era para otra de sus empresas, reenvíela al correo de facturas de esa empresa." }),
  "xml-danado": () => ({
    titulo: "Facturas que llegaron dañadas o incompletas",
    que: "El archivo de la factura electrónica (XML) llegó incompleto o dañado y no se puede leer.",
    hacer: "Pídale al proveedor que la reenvíe completa (el XML y el PDF) a este mismo correo." })
};
const esInterno = p => String(p.frente).startsWith("interno:");
export const esDelCliente = causaId => Object.prototype.hasOwnProperty.call(PARA_EL_CLIENTE, causaId);

function marco(titulo, subtitulo, cuerpo) {
  return `<!doctype html><html><body style="margin:0;background:#F4F7F5;font-family:Helvetica,Arial,sans-serif;color:#0E1614">
<div style="max-width:660px;margin:0 auto;padding:28px 22px">
  <div style="border-bottom:2px solid #0B4A3F;padding-bottom:14px;margin-bottom:20px">
    <div style="font-size:11px;letter-spacing:.15em;text-transform:uppercase;color:#0B4A3F;font-weight:700">Oficina IASIMA · Victor, comunicación</div>
    <h1 style="margin:9px 0 0;font-size:22px;line-height:1.2">${esc(titulo)}</h1>
    <div style="margin-top:7px;color:#6B7C77;font-size:13px">${esc(subtitulo)}</div>
  </div>${cuerpo}
  <div style="margin-top:26px;padding-top:14px;border-top:1px solid #D6E0DC;font-size:11.5px;color:#6B7C77;line-height:1.6">
    Este aviso lo preparó Marta, del puesto de recepción, leyendo el buzón de facturas electrónicas.
    Si algo de lo listado ya se resolvió, respóndale a este correo para que deje de aparecer.
  </div>
</div></body></html>`;
}

function tabla(cabeceras, filas) {
  return `<table style="width:100%;border-collapse:collapse;background:#FFF;margin-bottom:14px"><tr>` +
    cabeceras.map((h, i) => `<th style="text-align:${i ? "right" : "left"};padding:7px 10px;font-size:10px;letter-spacing:.06em;text-transform:uppercase;color:#6B7C77;border-bottom:2px solid #C4D0CC">${esc(h)}</th>`).join("") +
    `</tr>` + filas.map(f => `<tr>` + f.map((c, i) =>
      `<td style="padding:7px 10px;border-bottom:1px solid #E1E8E5;font-size:12.5px;text-align:${i ? "right" : "left"}">${c}</td>`).join("") + `</tr>`).join("") + `</table>`;
}

// ---------- AVISO AL CLIENTE: lo que el cliente resuelve con su proveedor ----------
// extras: [{ causa, detalle, d }] — documentos del buzón cuya causa la arregla el emisor (otra cédula, XML dañado).
function seccionesPorCorregir(extras) {
  if (!extras.length) return "";
  const porCausa = new Map();
  for (const x of extras) { const k = `${x.causa.id}|${x.detalle || ""}`; porCausa.set(k, [...(porCausa.get(k) || []), x]); }
  let c = "";
  for (const grupo of porCausa.values()) {
    const t = PARA_EL_CLIENTE[grupo[0].causa.id](grupo[0].detalle);
    c += `<div style="font-size:13px;font-weight:700;margin:20px 0 4px;color:#0B4A3F">${esc(t.titulo)} — ${grupo.length} documento${grupo.length === 1 ? "" : "s"}</div>
      <div style="font-size:13.5px;color:#22322D;margin-bottom:4px;line-height:1.6"><b>Qué pasó:</b> ${esc(t.que)}</div>
      <div style="font-size:13.5px;color:#22322D;margin-bottom:8px;line-height:1.6"><b>Qué hacer:</b> ${esc(t.hacer)}</div>`;
    c += tabla(["Fecha", "Documento", "Proveedor"], grupo.slice(0, 40).map(({ d }) => [
      esc(d.fechaDocumento || d.fecha || "—"),
      d.consecutivo ? `<span style="font-family:monospace;font-size:11.5px">${esc(d.consecutivo)}</span>` : `<span style="font-size:11.5px;color:#3C4B47">${esc(String(d.asunto || "sin referencia").slice(0, 70))}</span>`,
      `<span style="font-size:12px">${esc(d.establecimiento || (d.cedulaEmisor ? `Cédula ${d.cedulaEmisor}` : "—"))}</span><br><span style="font-size:10.5px;color:#6B7C77">${esc(d.compania || "")}</span>`]));
    if (grupo.length > 40) c += `<div style="font-size:12px;color:#6B7C77;margin:-8px 0 12px">…y ${grupo.length - 40} más.</div>`;
  }
  return c;
}
function correoSoloCorregir(extras) {
  const receptor = extras[0].receptor, companias = [...new Set(extras.map(x => x.d.compania).filter(Boolean))];
  const n = extras.length;
  const c = `<p style="font-size:14.5px;line-height:1.65;color:#22322D">Buen día. Revisando el buzón de facturas electrónicas de <b>${esc(companias.join(", "))}</b>
    ${n === 1 ? "quedó <b>1 factura</b> que no se puede" : `quedaron <b>${n} facturas</b> que no se pueden`} registrar en la contabilidad hasta que el proveedor la${n === 1 ? "" : "s"} corrija. Abajo está qué pasó con cada una y qué hacer.</p>` + seccionesPorCorregir(extras);
  return { asunto: `Facturas que su proveedor tiene que corregir — ${n} documento${n === 1 ? "" : "s"} (${receptor})`, html: marco("Hay facturas que el proveedor tiene que corregir", `${receptor} · ${companias.join(", ")}`, c) };
}
function correoCliente(r, extras = []) {
  if (!r) return correoSoloCorregir(extras);
  const docs = r.documentosUnicos || r.total;
  const asunto = `Facturas pendientes de recibir — ${docs} documento${docs === 1 ? "" : "s"} (${r.receptor})`;
  const desglose = [r.tiquetes ? `<b>${r.tiquetes}</b> llegaron como tiquete electrónico` : null,
                    r.rechazados ? `<b>${r.rechazados}</b> fueron rechazados` : null]
                   .filter(Boolean).join(" y ");
  let c = `<p style="font-size:14.5px;line-height:1.65;color:#22322D">Buen día. Revisando el buzón de facturas electrónicas de
    <b>${esc(r.companias.join(", "))}</b> quedaron <b>${docs} documento${docs === 1 ? "" : "s"}</b> que no se pueden registrar
    en la contabilidad tal como llegaron${r.total !== docs ? ` (entraron ${r.total} veces al buzón)` : ""}: ${desglose}.</p>`;
  c += r.tiquetes
    ? `<p style="font-size:14.5px;line-height:1.65;color:#22322D">El tiquete electrónico no sirve para respaldar un gasto: hay que pedirle al establecimiento
       que emita la <b>factura electrónica</b> a nombre de la compañía y la envíe a este mismo correo. Lo mismo con los documentos
       rechazados, que hay que pedir de nuevo. Abajo está el detalle, agrupado por establecimiento para que sea una sola gestión con cada uno.</p>`
    : `<p style="font-size:14.5px;line-height:1.65;color:#22322D">Estos documentos no entraron a la contabilidad: hay que pedirle al establecimiento
       que emita de nuevo la <b>factura electrónica</b> a nombre de la compañía y la envíe a este mismo correo.
       Abajo está el detalle, agrupado por establecimiento para que sea una sola gestión con cada uno.</p>`;

  for (const e of r.establecimientos) {
    const quien = e.establecimiento || (e.cedula ? `Cédula ${e.cedula}` : "Emisor sin identificar");
    const pista = e.cedula && e.establecimiento ? `· cédula ${e.cedula}`
      : e.identificadoPor && e.identificadoPor !== "clave" ? `· identificado por el ${e.identificadoPor}` : "";
    c += `<div style="font-size:13px;font-weight:700;margin:18px 0 7px;color:#0B4A3F">${esc(quien)}${pista ? ` <span style="font-weight:400;color:#6B7C77">${esc(pista)}</span>` : ""} — ${e.documentos.length} documento${e.documentos.length === 1 ? "" : "s"}</div>`;
    c += tabla(["Fecha", "Documento", "Qué pasó"], e.documentos.slice(0, 40).map(d => [
      esc(d.fecha || "—"),
      d.consecutivo
        ? `<span style="font-family:monospace;font-size:11.5px">${esc(d.consecutivo)}</span>`
        : `<span style="font-size:11.5px;color:#3C4B47">${esc((d.asunto || "sin referencia").slice(0, 70))}</span>`,
      `<span style="color:${d.estado === "isticket" ? "#8A6410" : "#B3402E"}">${esc(QUE_PASO_CLIENTE[d.estado] || ETIQUETA_ESTADO[d.estado] || d.estado)}</span>${d.veces > 1 ? `<br><span style="font-size:10.5px;color:#6B7C77">llegó ${d.veces} veces</span>` : ""}`
    ]));
    if (e.documentos.length > 40) c += `<div style="font-size:12px;color:#6B7C77;margin:-8px 0 12px">…y ${e.documentos.length - 40} más.</div>`;
  }
  c += seccionesPorCorregir(extras);
  return { asunto, html: marco("Hay facturas que el establecimiento todavía no ha emitido", `${r.receptor} · ${r.companias.join(", ")}`, c) };
}

// ---------- TEMA INTERNO: una causa que se arregla en la oficina (no va al cliente) ----------
const ARREGLO = { "configuración": "Configuración de Odoo", datos: "Datos en Odoo", reproceso: "Reproceso", revisar: "Por revisar", ninguno: "Nada que corregir", emisor: "Emisor" };
function correoInterno(g) {
  const cias = [...g.companias.entries()].sort((a, b) => b[1].docs - a[1].docs);
  const asunto = `Tema interno — ${g.causa.titulo}: ${g.docs.length} documento${g.docs.length === 1 ? "" : "s"} en ${cias.length} compañía${cias.length === 1 ? "" : "s"}`;
  let c = `<p style="font-size:14.5px;line-height:1.65;color:#22322D"><b>Esto no se le envía al cliente.</b> Son documentos del buzón que no se registraron por una causa que se arregla en la oficina o en Odoo, no pidiéndole nada al proveedor.</p>
    <div style="font-size:13.5px;color:#22322D;margin-bottom:4px;line-height:1.6"><b>Qué hacer:</b> ${esc(g.causa.accion)}</div>
    <div style="font-size:13.5px;color:#22322D;margin-bottom:12px;line-height:1.6"><b>A quién le toca:</b> ${esc(g.causa.responsable)} · ${esc(ARREGLO[g.causa.arreglo] || g.causa.arreglo || "")}</div>`;
  c += tabla(["Compañía", "Detalle", "Documentos"], cias.slice(0, 80).map(([nombre, x]) => [esc(nombre), `<span style="font-size:12px;color:#3C4B47">${esc([...x.detalles].slice(0, 4).join("; ") || "—")}</span>`, `<b>${x.docs}</b>`]));
  if (cias.length > 80) c += `<div style="font-size:12px;color:#6B7C77;margin:-8px 0 12px">…y ${cias.length - 80} compañías más.</div>`;
  c += `<div style="font-size:13px;font-weight:700;margin:18px 0 7px;color:#0B4A3F">Documentos</div>`;
  c += tabla(["Documento", "Establecimiento", "Compañía"], g.docs.slice(0, 60).map(({ d }) => [
    `<b style="font-size:12px">${esc(d.consecutivo || String(d.asunto || "").slice(0, 40) || "—")}</b><br><span style="color:#6B7C77;font-size:11px">${esc(d.fechaDocumento || d.fecha || "")}${d.veces > 1 ? ` · llegó ${d.veces} veces` : ""}</span>`,
    `<span style="font-size:12px">${esc(d.establecimiento || d.cedulaEmisor || "—")}</span>`, `<span style="font-size:12px">${esc(d.compania || "")}</span>`]));
  if (g.docs.length > 60) c += `<div style="font-size:12px;color:#6B7C77;margin:-8px 0 12px">…y ${g.docs.length - 60} más: están todos en Casos, con el filtro «Revisar en la oficina».</div>`;
  if (g.causa.desconocida) c += `<div style="font-size:12px;color:#6B7C77;margin-top:6px">Texto que devolvió Odoo: ${esc(g.ejemplo || "")}</div>`;
  return { asunto, html: marco(`Tema interno: ${g.causa.titulo}`, "No se envía al cliente · para la oficina", c) };
}

export async function ejecutar({ cfg, log, raiz, args = [] }) {
  const t0 = Date.now();
  const ahora = new Date();
  const ruta = join(raiz, "data", "bandeja-victor.json");
  if (!existsSync(ruta)) {
    throw new Error("No hay bandeja que despachar. Marta (recepción) tiene que correr primero: node src/run.js recepcion");
  }
  const bandeja = JSON.parse(readFileSync(ruta, "utf8"));
  log(`Bandeja de ${bandeja.de}, corrida ${bandeja.corrida}`);

  const smtpListo = Boolean(cfg.SMTP_HOST && cfg.SMTP_USER && cfg.SMTP_PASS);
  const enviar = args.includes("--enviar") && smtpListo;
  // Mientras se afina el texto, todo va a una sola bandeja de prueba.
  const pruebaA = cfg.COMUNICACION_PRUEBA_A || cfg.REPORTE_PARA || "";
  const modoPrueba = !args.includes("--a-los-receptores");
  log(enviar
    ? `Modo ENVÍO${modoPrueba ? ` (de prueba: todo va a ${pruebaA})` : " REAL a cada receptor"}`
    : `Modo BORRADOR — ${smtpListo ? "falta --enviar" : "SMTP sin configurar"}. No sale ningún correo.`);

  // Cada documento «de adentro» se diagnostica: lo que arregla el emisor va en el aviso al cliente; lo demás es tema interno.
  const delCliente = new Map(), internos = new Map();
  for (const r of bandeja.interno.receptores) for (const bloque of r.porEstado) for (const d of bloque.detalle) {
    const { causa, detalle } = diagnosticar({ state: bloque.estado, error: d.error });
    if (esDelCliente(causa.id)) { delCliente.set(r.receptor, [...(delCliente.get(r.receptor) || []), { receptor: r.receptor, causa, detalle, d }]); continue; }
    const g = internos.get(causa.id) || { causa: { ...causa, re: undefined }, docs: [], companias: new Map(), proveedores: new Set(), ejemplo: d.error || "" };
    g.docs.push({ d, detalle });
    const cia = g.companias.get(d.compania || "(sin compañía)") || { docs: 0, detalles: new Set() };
    cia.docs++; if (detalle) cia.detalles.add(detalle);
    g.companias.set(d.compania || "(sin compañía)", cia);
    if (d.establecimiento) g.proveedores.add(d.establecimiento);
    internos.set(causa.id, g);
  }
  const internoA = cfg.COMUNICACION_INTERNO_A || cfg.REPORTE_PARA || "oficina (interno)";
  const piezas = [];
  const vistos = new Set();
  for (const r of bandeja.externo.receptores) {
    const extras = delCliente.get(r.receptor) || [];
    vistos.add(r.receptor);
    const { asunto, html } = correoCliente(r, extras);
    piezas.push({ frente: "afuera", para: r.receptor, asunto, html, casos: r.total + extras.length,
      companias: [...new Set([...r.companias, ...extras.map(x => x.d.compania).filter(Boolean)])], establecimientos: r.establecimientos.length,
      proveedores: [...new Set([...r.establecimientos.map(e => e.establecimiento), ...extras.map(x => x.d.establecimiento)].filter(Boolean))] });
  }
  for (const [receptor, extras] of delCliente) {
    if (vistos.has(receptor)) continue;
    const { asunto, html } = correoCliente(null, extras);
    piezas.push({ frente: "afuera", para: receptor, asunto, html, casos: extras.length, companias: [...new Set(extras.map(x => x.d.compania).filter(Boolean))], establecimientos: 0,
      proveedores: [...new Set(extras.map(x => x.d.establecimiento).filter(Boolean))] });
  }
  for (const g of [...internos.values()].sort((a, b) => b.docs.length - a.docs.length)) {
    const { asunto, html } = correoInterno(g);
    // un borrador por causa: el frente lleva la causa para que el de la corrida siguiente reemplace al suyo y no a los demás
    piezas.push({ frente: `interno:${g.causa.id}`.slice(0, 80), para: internoA, asunto, html, casos: g.docs.length, companias: [...g.companias.keys()], establecimientos: 0, proveedores: [...g.proveedores],
      causa: g.causa.id, responsable: g.causa.responsable });
  }
  log(`${piezas.length} piezas redactadas: ${piezas.filter(p => p.frente === "afuera").length} avisos al cliente, ${piezas.filter(esInterno).length} temas internos`);

  // Los borradores siempre quedan en disco, se envíen o no.
  const fecha = ahora.toISOString().slice(0, 10);
  const carpeta = join(raiz, "reportes", `borradores-victor-${fecha}`);
  mkdirSync(carpeta, { recursive: true });
  piezas.forEach((p, i) => {
    const nombre = `${String(i + 1).padStart(3, "0")}-${esInterno(p) ? "interno" : p.frente}-${(esInterno(p) ? p.causa : p.para).replace(/[^a-z0-9]+/gi, "_")}.html`;
    writeFileSync(join(carpeta, nombre), p.html);
    p.archivo = nombre;
  });
  log(`Borradores en reportes/borradores-victor-${fecha}/`);

  let enviados = 0;
  const fallos = [];
  if (enviar) {
    const nodemailer = (await import("nodemailer")).default;
    const port = Number(cfg.SMTP_PORT || 465);
    const tr = nodemailer.createTransport({
      host: cfg.SMTP_HOST, port, secure: port === 465,
      auth: { user: cfg.SMTP_USER, pass: cfg.SMTP_PASS }
    });
    for (const p of piezas) {
      const destino = modoPrueba ? pruebaA : p.para;
      if (esInterno(p) && !String(destino).includes("@")) continue;      // sin buzón interno configurado, el tema interno se lee en la Oficina
      if (!destino) { fallos.push({ para: p.para, motivo: "sin destinatario" }); continue; }
      try {
        await tr.sendMail({
          from: cfg.REPORTE_DE || cfg.SMTP_USER, to: destino,
          subject: (modoPrueba ? `[PRUEBA · iba a ${p.para}] ` : "") + p.asunto,
          html: p.html
        });
        enviados++; p.enviadoA = destino;
      } catch (e) { fallos.push({ para: p.para, motivo: e.message }); }
    }
    log(`${enviados} enviados, ${fallos.length} fallos`);
  }

  const casosAfuera  = piezas.filter(p => p.frente === "afuera").reduce((s, p) => s + p.casos, 0);
  const casosAdentro = piezas.filter(esInterno).reduce((s, p) => s + p.casos, 0);

  const alertas = [];
  if (!enviar) alertas.push({
    nivel: "alto",
    texto: `Los ${piezas.length} correos quedaron redactados pero NO se enviaron.`,
    detalle: [smtpListo
      ? "Falta el permiso explícito: node src/run.js comunicacion --enviar"
      : "Falta configurar SMTP en el archivo .env (use «Configurar correo.command»).",
      `Se pueden leer en reportes/borradores-victor-${fecha}/`]
  });
  if (enviar && modoPrueba) alertas.push({
    nivel: "alto",
    texto: `Envío de prueba: los ${enviados} correos fueron a ${pruebaA}, no a los receptores.`,
    detalle: ["Para que salgan de verdad, agregue --a-los-receptores."]
  });
  if (fallos.length) alertas.push({
    nivel: "critico", texto: `${fallos.length} correos no salieron.`,
    detalle: fallos.slice(0, 10).map(f => `${f.para} — ${f.motivo}`)
  });
  if (!alertas.length) alertas.push({ nivel: "ok", texto: `${enviados} correos despachados a sus receptores.`, detalle: [] });

  return {
    agente: meta.nombre,
    rol: meta.rol,
    titulo: "Avisos al cliente y temas internos",
    corrida: ahora.toISOString(),
    segundos: Math.round((Date.now() - t0) / 100) / 10,
    llamadasOdoo: 0,
    modo: enviar ? (modoPrueba ? "envío de prueba" : "envío real") : "borrador",
    totales: {
      correos: piezas.length,
      correosAfuera: piezas.filter(p => p.frente === "afuera").length,
      correosAdentro: piezas.filter(esInterno).length,
      casosAfuera, casosAdentro, enviados
    },
    carpeta: `reportes/borradores-victor-${fecha}`,
    correos: piezas.map(({ html, ...resto }) => resto),
    alertas
  };
}
