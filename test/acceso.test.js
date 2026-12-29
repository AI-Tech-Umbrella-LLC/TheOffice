// Usuarios, invitaciones de un solo uso, sesiones por cookie y lo que cada rol puede ver.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { BaseDeDatos } from "../src/servicio/db.js";
import { Corridas } from "../src/servicio/corridas.js";
import { crearApi } from "../src/servicio/api.js";
import { Directorio } from "../src/servicio/directorio.js";

const AQUI = dirname(fileURLToPath(import.meta.url));
const RAIZ = join(AQUI, "..");

function proyectoTemporal() {
  const r = mkdtempSync(join(tmpdir(), "acceso-"));
  mkdirSync(join(r, "data")); mkdirSync(join(r, "ui", "app"), { recursive: true }); mkdirSync(join(r, "src")); mkdirSync(join(r, "test", "simulado"), { recursive: true });
  for (const f of ["roster.json", "reglas.json"]) copyFileSync(join(RAIZ, "data", f), join(r, "data", f));
  copyFileSync(join(RAIZ, "ui", "plantilla.html"), join(r, "ui", "plantilla.html"));
  copyFileSync(join(RAIZ, "src", "director-core.cjs"), join(r, "src", "director-core.cjs"));
  copyFileSync(join(AQUI, "simulado", "instancia.json"), join(r, "test", "simulado", "instancia.json"));
  writeFileSync(join(r, "ui", "app", "index.html"), "<!doctype html><title>app</title>");
  return r;
}

async function servidor() { return servidorCon({}); }
async function servidorCon(extra) {
  const raiz = proyectoTemporal();
  const db = new BaseDeDatos(":memory:");
  const cfg = { ODOO_SIMULADO: "test/simulado/instancia.json", ALERTA_REFERENCIA: "ultimo-correo", SERVICIO_TOKEN: "admin-token", ...extra };
  const corridas = new Corridas({ db, cfg, raiz, raizProyecto: raiz });
  const directorio = new Directorio(":memory:");
  const srv = crearApi({ db, corridas, cfg, raiz, raizProyecto: raiz, directorio });
  await new Promise(ok => srv.listen(0, ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const llamar = (p, { metodo = "GET", cuerpo, token, cookie } = {}) => fetch(base + p, {
    method: metodo, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: cuerpo ? JSON.stringify(cuerpo) : undefined, redirect: "manual"
  });
  return { raiz, db, directorio, srv, base, llamar };
}

test("base: crear usuarios, invitaciones de un solo uso que vencen, sesiones", () => {
  const db = new BaseDeDatos(":memory:");
  const u = db.crearUsuario({ correo: " Finanzas@RefugioVerde.org ", nombre: "Ana", rol: "receptor", quien: "memo" });
  assert.equal(u.correo, "finanzas@refugioverde.org");
  assert.throws(() => db.crearUsuario({ correo: "no-es-correo" }), /Correo inválido/);
  assert.throws(() => db.crearUsuario({ correo: "x@y.cr", rol: "dios" }), /Rol inválido/);
  // volver a crear el mismo correo actualiza, no duplica
  const u2 = db.crearUsuario({ correo: "finanzas@refugioverde.org", rol: "contable" });
  assert.equal(u2.id, u.id); assert.equal(u2.rol, "contable"); assert.equal(db.usuarios().length, 1);

  db.crearInvitacion(u.id, "hash-1");
  assert.equal(db.canjearInvitacion("hash-1").id, u.id);
  assert.equal(db.canjearInvitacion("hash-1"), null, "una sola vez");
  db.crearInvitacion(u.id, "hash-vencida", { minutos: -1 });
  assert.equal(db.canjearInvitacion("hash-vencida"), null, "vencida");
  assert.equal(db.canjearInvitacion("no-existe"), null);

  db.crearSesion("s1", u.id);
  assert.equal(db.usuarioDeSesion("s1").correo, "finanzas@refugioverde.org");
  db.desactivarUsuario(u.id, "memo");
  assert.equal(db.usuarioDeSesion("s1"), null, "desactivar cierra sesiones");
  db.crearInvitacion(u.id, "hash-2");
  assert.equal(db.canjearInvitacion("hash-2"), null, "un usuario desactivado no canjea");
});

test("API: el contable invita, el receptor entra por enlace y solo ve lo suyo", async () => {
  const { db, srv, llamar } = await servidor();
  try {
    const admin = { token: "admin-token" };
    assert.equal((await llamar("/api/corridas/recepcion", { metodo: "POST", cuerpo: {}, ...admin })).status, 200);

    // alta + invitación (sin SMTP: el enlace se devuelve para copiarlo)
    const alta = await (await llamar("/api/usuarios", { metodo: "POST", cuerpo: { correo: "contabilidad@ceiba.cr", nombre: "Pati", rol: "receptor" }, ...admin })).json();
    assert.equal(alta.rol, "receptor");
    const inv = await (await llamar(`/api/usuarios/${alta.id}/invitar`, { metodo: "POST", cuerpo: { base: "https://oficina.cr" }, ...admin })).json();
    assert.match(inv.enlace, /^https:\/\/oficina\.cr\/\?t=[A-Za-z0-9_-]{20,}$/);
    assert.equal(inv.enviado, false);
    assert.equal(db.auditoria().find(a => a.accion === "invitar").quien, "anónimo");
    const t = new URL(inv.enlace).searchParams.get("t");

    // canje → cookie de sesión; el mismo enlace no sirve dos veces
    const entrar = await llamar("/api/acceso/entrar", { metodo: "POST", cuerpo: { token: t } });
    assert.equal(entrar.status, 200);
    assert.equal((await entrar.json()).usuario.rol, "receptor");
    const sesion = entrar.headers.get("set-cookie").split(";")[0];
    assert.match(sesion, /^sesion_oficina=/);
    assert.equal((await llamar("/api/acceso/entrar", { metodo: "POST", cuerpo: { token: t } })).status, 401);
    assert.equal((await llamar("/api/acceso/entrar", { metodo: "POST", cuerpo: { token: "inventado" } })).status, 401);

    // lo que ve el receptor
    const estado = await (await llamar("/api/estado", { cookie: sesion })).json();
    assert.equal(estado.usuario.correo, "contabilidad@ceiba.cr");
    assert.equal(estado.usuario.rol, "receptor");
    assert.equal(estado.pendientes, undefined, "sin aprobaciones ni cifras globales");
    assert.ok(estado.casos.afuera >= 1 && estado.casos.adentro >= 1);
    assert.deepEqual(estado.casos.porCompania.map(c => c.compania), ["Ceiba"]);

    const casos = await (await llamar("/api/casos?receptor=admin@refugioverde.org", { cookie: sesion })).json();
    assert.ok(casos.length > 0);
    assert.ok(casos.every(c => c.receptor === "contabilidad@ceiba.cr"), "el filtro por otro receptor se ignora");
    const cias = await (await llamar("/api/companias", { cookie: sesion })).json();
    assert.deepEqual(cias.map(c => c.name), ["Ceiba"]);

    // resolver lo suyo sí, lo ajeno no
    const ajeno = db.casos({ receptor: "admin@refugioverde.org" })[0];
    assert.equal((await llamar(`/api/casos/${ajeno.id}/resolver`, { metodo: "POST", cuerpo: {}, cookie: sesion })).status, 403);
    const r = await llamar(`/api/casos/${casos[0].id}/resolver`, { metodo: "POST", cuerpo: { nota: "listo" }, cookie: sesion });
    assert.equal(r.status, 200);
    assert.equal(db.casos({ seguimiento: "resuelto" })[0].resuelto_por, "Pati <contabilidad@ceiba.cr>", "queda firmado con su nombre");

    // nada de contable
    for (const p of ["/api/propuestas", "/api/corridas", "/api/auditoria", "/api/usuarios", "/api/director"]) {
      assert.equal((await llamar(p, { cookie: sesion })).status, 403, p);
    }
    assert.equal((await llamar("/api/corridas/recepcion", { metodo: "POST", cuerpo: {}, cookie: sesion })).status, 403);
    assert.equal((await llamar("/oficina", { cookie: sesion })).status, 302, "la oficina 2D no es para receptores");

    // correos: solo los dirigidos a él y ya aprobados/enviados
    await llamar("/api/corridas/comunicacion", { metodo: "POST", cuerpo: {}, ...admin });
    assert.deepEqual(await (await llamar("/api/correos", { cookie: sesion })).json(), [], "los borradores no se ven");
    const mio = db.correos({ estado: "borrador" }).find(c => c.para === "contabilidad@ceiba.cr");
    const otro = db.correos({ estado: "borrador" }).find(c => c.para !== "contabilidad@ceiba.cr");
    db.decidirCorreo(mio.id, "aprobado", "memo"); db.decidirCorreo(otro.id, "aprobado", "memo");
    const visibles = await (await llamar("/api/correos", { cookie: sesion })).json();
    assert.deepEqual(visibles.map(c => c.id), [mio.id]);
    assert.equal((await llamar(`/api/correos/${otro.id}`, { cookie: sesion })).status, 403);
    assert.equal((await llamar(`/api/correos/${mio.id}`, { cookie: sesion })).status, 200);

    // salir
    assert.equal((await llamar("/api/acceso/salir", { metodo: "POST", cuerpo: {}, cookie: sesion })).status, 200);
    assert.equal((await llamar("/api/estado", { cookie: sesion })).status, 401);

    // un contable invitado por enlace tiene todo, y queda su nombre en la auditoría
    const memo = await (await llamar("/api/usuarios", { metodo: "POST", cuerpo: { correo: "memo@iasima.cr", nombre: "Memo", rol: "contable" }, ...admin })).json();
    const inv2 = await (await llamar(`/api/usuarios/${memo.id}/invitar`, { metodo: "POST", cuerpo: { base: "http://x" }, ...admin })).json();
    const e2 = await llamar("/api/acceso/entrar", { metodo: "POST", cuerpo: { token: new URL(inv2.enlace).searchParams.get("t") } });
    const sesion2 = e2.headers.get("set-cookie").split(";")[0];
    assert.equal((await llamar("/api/propuestas", { cookie: sesion2 })).status, 200);
    const prop = db.propuestas({ estado: "todas" });
    await llamar("/api/corridas/cuentas", { metodo: "POST", cuerpo: { empresa: 144 }, cookie: sesion2 });
    assert.equal(db.auditoria().find(a => a.accion === "correr").quien, "Memo <memo@iasima.cr>");
    assert.ok(prop.length >= 0);

    // pedir enlace sin SMTP: mensaje claro; con correo desconocido no revela nada
    assert.equal((await llamar("/api/acceso/pedir", { metodo: "POST", cuerpo: { correo: "nadie@x.cr" } })).status, 503);
  } finally { srv.close(); }
});

test("Contraseñas: alta con temporal que se muestra una vez, entrar con correo y contraseña, cambio obligatorio, reinicio por el contable, candado del token desde afuera", async () => {
  const { db, directorio, srv, llamar } = await servidor();
  try {
    const admin = { token: "admin-token" };
    const remoto = { "X-Forwarded-For": "190.10.10.10" };
    const llamarRemoto = (p, o = {}) => fetch(`${srv.address().address === "::" ? "http://127.0.0.1" : "http://127.0.0.1"}:${srv.address().port}${p}`, { method: o.metodo || "GET", headers: { "Content-Type": "application/json", ...remoto, ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}), ...(o.cookie ? { Cookie: o.cookie } : {}) }, body: o.cuerpo ? JSON.stringify(o.cuerpo) : undefined });

    // Primer alta desde afuera con el token: permitida (todavía no hay contables con contraseña)
    const alta = await (await llamarRemoto("/api/usuarios", { metodo: "POST", cuerpo: { correo: "victor@contadores.example", nombre: "Victor", rol: "contable" }, ...admin })).json();
    assert.equal(alta.rol, "contable"); assert.equal(alta.con_clave, 1); assert.equal(alta.clave_temporal, 1);
    assert.match(alta.claveTemporal, /^[a-zA-Z0-9]{12}$/, "contraseña temporal legible de 12");
    assert.ok(!JSON.stringify(directorio.usuariosDe("iasima")).includes(alta.claveTemporal), "la lista de usuarios nunca trae la contraseña");
    assert.ok(!JSON.stringify(db.auditoria()).includes(alta.claveTemporal) && !JSON.stringify(directorio.auditoria()).includes(alta.claveTemporal), "la auditoría tampoco");

    // Entrar: contraseña mala 401 (y cuenta para el límite), buena 200 con cookie y aviso de temporal
    assert.equal((await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "victor@contadores.example", clave: "incorrecta123" } })).status, 401);
    assert.equal((await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "nadie@x.cr", clave: alta.claveTemporal } })).status, 401);
    const entrar = await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "VICTOR@contadores.example", clave: alta.claveTemporal } });
    assert.equal(entrar.status, 200);
    const j = await entrar.json(); assert.equal(j.usuario.claveTemporal, true); assert.equal(j.usuario.rol, "contable");
    const sesion = entrar.headers.get("set-cookie").split(";")[0];
    assert.equal((await (await llamar("/api/estado", { cookie: sesion })).json()).usuario.claveTemporal, true);

    // Cambio: la actual tiene que calzar, la nueva mínimo 10, y deja de ser temporal
    assert.equal((await llamar("/api/acceso/cambiar-clave", { metodo: "POST", cuerpo: { actual: "otra", nueva: "MiClaveNueva2026" }, cookie: sesion })).status, 400);
    assert.equal((await llamar("/api/acceso/cambiar-clave", { metodo: "POST", cuerpo: { actual: alta.claveTemporal, nueva: "corta" }, cookie: sesion })).status, 400);
    assert.equal((await llamar("/api/acceso/cambiar-clave", { metodo: "POST", cuerpo: { actual: alta.claveTemporal, nueva: "MiClaveNueva2026" }, cookie: sesion })).status, 200);
    assert.equal((await (await llamar("/api/estado", { cookie: sesion })).json()).usuario.claveTemporal, false, "la sesión propia sigue viva");
    assert.equal((await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "victor@contadores.example", clave: alta.claveTemporal } })).status, 401, "la temporal ya no sirve");
    assert.equal((await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "victor@contadores.example", clave: "MiClaveNueva2026" } })).status, 200);
    assert.equal((await llamar("/api/acceso/cambiar-clave", { metodo: "POST", cuerpo: { actual: "x", nueva: "y" }, ...admin })).status, 400, "con el token no hay contraseña propia");

    // Ya hay un contable con contraseña: desde afuera, con el token, no se crean contables ni se reinician contraseñas
    assert.equal((await llamarRemoto("/api/usuarios", { metodo: "POST", cuerpo: { correo: "otro@contadores.example", rol: "contable" }, ...admin })).status, 403);
    assert.equal((await llamarRemoto(`/api/usuarios/${alta.id}/clave`, { metodo: "POST", cuerpo: {}, ...admin })).status, 403);
    // …pero sí con la sesión personal de Victor, y desde la PC del servicio con el token
    const rossana = await (await llamarRemoto("/api/usuarios", { metodo: "POST", cuerpo: { correo: "rossana@contadores.example", nombre: "Rossana", rol: "contable" }, cookie: sesion })).json();
    assert.equal(rossana.rol, "contable"); assert.ok(rossana.claveTemporal);
    const reinicio = await (await llamar(`/api/usuarios/${rossana.id}/clave`, { metodo: "POST", cuerpo: {}, ...admin })).json();
    assert.ok(reinicio.claveTemporal && reinicio.claveTemporal !== rossana.claveTemporal);
    assert.equal((await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "rossana@contadores.example", clave: rossana.claveTemporal } })).status, 401, "la anterior murió con el reinicio");
    assert.equal((await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "rossana@contadores.example", clave: reinicio.claveTemporal } })).status, 200);
    assert.equal(directorio.auditoria().filter(a => a.accion === "clave-temporal").length, 3);
    assert.deepEqual(db.auditoria().filter(a => a.accion === "entrar" && a.detalle?.con === "contraseña").map(a => a.objeto_id), [rossana.id, alta.id, alta.id], "cada entrada con contraseña queda auditada");
    // Desactivar borra el acceso
    directorio.desactivarCuenta(rossana.id, "victor");
    assert.equal((await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "rossana@contadores.example", clave: reinicio.claveTemporal } })).status, 401);
  } finally { srv.close(); }
});

test("Ambientes: se agrega un Odoo desde la app (probado antes de guardar), el selector cambia de ambiente llevando la sesión, y Salir cierra todo", async () => {
  const { createServer } = await import("node:http");
  const { cargarInquilinos } = await import("../src/servicio/inquilinos.js");
  // Un Odoo de mentira: acepta admin/clave-buena, 3 compañías
  const odooFalso = createServer((req, res) => {
    let b = ""; req.on("data", c => b += c); req.on("end", () => {
      const { params } = JSON.parse(b); let result = false;
      if (params.service === "common" && params.method === "login") result = params.args[1] === "admin" && params.args[2] === "clave-buena" ? 2 : false;
      else if (params.args[4] === "search_count") result = 3;
      else if (params.args[4] === "search_read") result = [{ id: 2, name: "Administrator", login: "admin" }];
      res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
    });
  });
  await new Promise(ok => odooFalso.listen(0, ok));
  const urlOdoo = `http://127.0.0.1:${odooFalso.address().port}`;

  const raiz = proyectoTemporal();
  const db = new BaseDeDatos(":memory:");
  const cfg = { ODOO_SIMULADO: "test/simulado/instancia.json", ALERTA_REFERENCIA: "ultimo-correo", SERVICIO_TOKEN: "admin-token" };
  const corridas = new Corridas({ db, cfg, raiz, raizProyecto: raiz });
  const contextos = [{ inquilino: { id: "iasima", nombre: "IASIMA", color: null, logo: null, dominio: null, unico: true, cfg, origen: "entorno" }, db, corridas, programador: null, director: null, cfg, raiz }];
  const agregados = [];
  const agregarAmbiente = inq => { for (const x of contextos) x.inquilino.unico = false; const c = { inquilino: inq, db: new BaseDeDatos(":memory:"), corridas: new Corridas({ db: new BaseDeDatos(":memory:"), cfg: inq.cfg, raiz: inq.raiz, raizProyecto: raiz }), programador: null, director: null, cfg: inq.cfg, raiz: inq.raiz }; contextos.push(c); agregados.push(inq); return c; };
  const directorio = new Directorio(":memory:");
  const srv = crearApi({ contextos, raizProyecto: raiz, agregarAmbiente, directorio });
  await new Promise(ok => srv.listen(0, ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const llamar = (p, { metodo = "GET", cuerpo, token, cookie, remoto } = {}) => fetch(base + p, { method: metodo, headers: { "Content-Type": "application/json", ...(remoto ? { "X-Forwarded-For": "190.1.1.1" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined, redirect: "manual" });
  try {
    const admin = { token: "admin-token" };
    // un contable con contraseña y su sesión
    const alta = await (await llamar("/api/usuarios", { metodo: "POST", cuerpo: { correo: "victor@contadores.example", nombre: "Victor", rol: "contable" }, ...admin })).json();
    directorio.hacerAdministrador(alta.id, true, "prueba");   // crear ambientes es de administradores
    const ana = await (await llamar("/api/usuarios", { metodo: "POST", cuerpo: { correo: "ana@contadores.example", nombre: "Ana", rol: "contable" }, ...admin })).json();
    const entrar = await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "victor@contadores.example", clave: alta.claveTemporal } });
    const sesion = entrar.headers.get("set-cookie").split(";")[0];
    const entrarAna = await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "ana@contadores.example", clave: ana.claveTemporal } });
    const sesionAna = entrarAna.headers.get("set-cookie").split(";")[0];

    const lista0 = await (await llamar("/api/ambientes", admin)).json();
    assert.equal(lista0.ambientes.length, 1); assert.equal(lista0.ambientes[0].actual, true); assert.equal(lista0.sePuedenAgregar, true);
    // probar: credenciales malas → 502 con explicación; buenas → compañías
    const mala = await llamar("/api/ambientes/probar", { metodo: "POST", cuerpo: { id: "sima", odooUrl: urlOdoo, odooDb: "sima", odooUser: "admin", odooPassword: "mala" }, ...admin });
    assert.equal(mala.status, 502); assert.match((await mala.json()).error, /Usuario o contraseña incorrectos/);
    assert.equal((await llamar("/api/ambientes/probar", { metodo: "POST", cuerpo: { id: "SIMA con espacios", odooUrl: urlOdoo, odooDb: "sima", odooUser: "admin", odooPassword: "x" }, ...admin })).status, 400);
    const prueba = await (await llamar("/api/ambientes/probar", { metodo: "POST", cuerpo: { id: "sima", odooUrl: urlOdoo, odooDb: "sima", odooUser: "admin", odooPassword: "clave-buena" }, ...admin })).json();
    assert.equal(prueba.companias, 3);
    // agregar desde afuera con el token: no (pide sesión personal); con la sesión de Victor: sí
    assert.equal((await llamar("/api/ambientes", { metodo: "POST", cuerpo: { id: "sima", odooUrl: urlOdoo, odooDb: "sima", odooUser: "admin", odooPassword: "clave-buena" }, remoto: true, ...admin })).status, 403);
    const nuevo = await (await llamar("/api/ambientes", { metodo: "POST", cuerpo: { id: "sima", nombre: "SIMA", odooUrl: urlOdoo + "/", odooDb: "sima", odooUser: "admin", odooPassword: "clave-buena", color: "#123456" }, cookie: sesion, remoto: true })).json();
    assert.equal(nuevo.id, "sima"); assert.equal(nuevo.prefijo, "/t/sima"); assert.equal(nuevo.companias, 3); assert.equal(nuevo.usuariosCopiados, 1, "Ana (contable) recibe acceso al ambiente nuevo; Victor entra como administrador");
    // una contable sin el rol de administradora no puede crear ambientes
    assert.equal((await llamar("/t/iasima/api/ambientes", { metodo: "POST", cuerpo: { id: "otro", odooUrl: urlOdoo, odooDb: "x", odooUser: "admin", odooPassword: "clave-buena" }, cookie: sesionAna })).status, 403);
    assert.equal(agregados[0].cfg.ODOO_URL, urlOdoo, "sin la barra final"); assert.equal(agregados[0].cfg.ODOO_SIMULADO, undefined);
    // quedó en el archivo y lo carga el arranque siguiente; sin la contraseña en la lista pública
    assert.equal(JSON.parse(readFileSync(join(raiz, "inquilinos", "ambientes.json"), "utf8"))[0].odooDb, "sima");
    const recargados = cargarInquilinos({ ...cfg, INQUILINOS: "iasima" }, raiz);
    assert.deepEqual(recargados.map(i => [i.id, i.unico, i.origen]), [["iasima", false, "entorno"], ["sima", false, "app"]]);
    const lista1 = await (await llamar("/t/iasima/api/ambientes", { cookie: sesion })).json();
    assert.equal(lista1.ambientes.length, 2); assert.ok(!JSON.stringify(lista1).includes("clave-buena"));
    // cambiar de ambiente: la sesión es una sola (cookie global); solo se verifica el acceso
    const cambio = await llamar("/t/iasima/api/ambientes/sima/cambiar", { metodo: "POST", cuerpo: {}, cookie: sesion });
    assert.equal(cambio.status, 200); assert.equal((await cambio.json()).prefijo, "/t/sima");
    assert.equal(cambio.headers.get("set-cookie"), null, "no hace falta otra cookie");
    const enSima = await (await llamar("/t/sima/api/estado", { cookie: sesion })).json();
    assert.equal(enSima.usuario.correo, "victor@contadores.example"); assert.equal(enSima.inquilino.id, "sima"); assert.equal(enSima.inquilinos, 2);
    assert.equal(enSima.usuario.administrador, true); assert.deepEqual(enSima.usuario.ambientes.map(a => a.inquilino), ["iasima", "sima"]);
    // Ana entra a sima porque se le dio acceso al crearlo; si se lo quitan, el ambiente le responde 403 con la lista de los suyos
    assert.equal((await llamar("/t/sima/api/estado", { cookie: sesionAna })).status, 200);
    const quitar = await llamar(`/t/iasima/api/usuarios/${ana.id}/ambientes`, { metodo: "POST", cuerpo: { ambientes: [{ id: "iasima", rol: "contable" }] }, cookie: sesion });
    assert.equal(quitar.status, 200);
    const sinAcceso = await llamar("/t/sima/api/estado", { cookie: sesionAna });
    assert.equal(sinAcceso.status, 403);
    const cuerpoSin = await sinAcceso.json(); assert.equal(cuerpoSin.sinAcceso, true); assert.deepEqual(cuerpoSin.ambientes.map(a => a.id), ["iasima"]);
    assert.equal((await llamar("/t/iasima/api/ambientes/sima/cambiar", { metodo: "POST", cuerpo: {}, cookie: sesionAna })).status, 403);
    assert.deepEqual((await (await llamar("/t/iasima/api/ambientes", { cookie: sesionAna })).json()).ambientes.map(a => a.id), ["iasima"], "el selector solo muestra los suyos");
    assert.equal((await llamar(`/t/iasima/api/usuarios/${alta.id}/ambientes`, { metodo: "POST", cuerpo: { ambientes: [] }, cookie: sesionAna })).status, 403, "dar o quitar acceso es de administradores");
    // con el token también se traslada (mismo token)
    const cambioTok = await llamar("/t/iasima/api/ambientes/sima/cambiar", { metodo: "POST", cuerpo: {}, ...admin });
    assert.match(cambioTok.headers.get("set-cookie"), /^oficina_sima=[0-9a-f]{64}; Path=\/t\/sima/);
    // Salir: una sola llamada cierra la sesión y borra la cookie del token
    const salir = await llamar("/t/iasima/api/salir", { metodo: "POST", cuerpo: {}, cookie: sesion });
    assert.equal(salir.status, 200);
    assert.equal((await llamar("/t/iasima/api/estado", { cookie: sesion })).status, 401, "la sesión ya no existe");
  } finally { srv.close(); odooFalso.close(); }
});

test("Entrada de la firma: con FIRMA_NOMBRE la raíz es de la firma (entrar, ver los ambientes propios), aun con un solo ambiente; los ambientes van en /t/<id>/ con la misma sesión", async () => {
  const raiz = proyectoTemporal();
  const cfg = { ODOO_SIMULADO: "test/simulado/instancia.json", ALERTA_REFERENCIA: "ultimo-correo" };
  const ctxDe = (id, nombre) => { const db = new BaseDeDatos(":memory:"); return { inquilino: { id, nombre, color: null, logo: null, dominio: null, unico: false, cfg, origen: "entorno" }, db, corridas: new Corridas({ db, cfg, raiz, raizProyecto: raiz }), programador: null, director: null, cfg, raiz }; };
  const contextos = [ctxDe("iasima", "IASIMA")];
  const directorio = new Directorio(":memory:");
  const admin = directorio.crearCuenta({ correo: "david@firma.cr", nombre: "David", administrador: true, quien: "p" }); directorio.ponerClave(admin.id, "clave-de-david-1");
  const ana = directorio.crearCuenta({ correo: "ana@firma.cr", nombre: "Ana", quien: "p" }); directorio.ponerClave(ana.id, "clave-de-ana-123");
  const srv = crearApi({ contextos, raizProyecto: raiz, directorio, firma: { nombre: "AI Tech Umbrella", color: "#112233" } });
  await new Promise(ok => srv.listen(0, ok));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const llamar = (p, { metodo = "GET", cuerpo, cookie } = {}) => fetch(base + p, { method: metodo, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: cuerpo ? JSON.stringify(cuerpo) : undefined });
  try {
    // la raíz no es IASIMA aunque sea el único ambiente: pide entrar con la marca de la firma
    const sin = await llamar("/api/estado");
    assert.equal(sin.status, 401); const j0 = await sin.json(); assert.equal(j0.entrar, true); assert.equal(j0.firma, true); assert.equal(j0.inquilino.nombre, "AI Tech Umbrella");
    assert.equal((await llamar("/")).status, 200, "la app se sirve en la raíz");
    assert.equal((await llamar("/api/companias")).status, 401, "nada de un ambiente se contesta en la raíz sin entrar");
    // entrar en la raíz → sesión única; el estado de la raíz trae la firma y los ambientes de la persona
    const entrar = await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "david@firma.cr", clave: "clave-de-david-1" } });
    assert.equal(entrar.status, 200); const sesion = entrar.headers.get("set-cookie").split(";")[0]; assert.match(sesion, /^sesion_oficina=/);
    const est = await (await llamar("/api/estado", { cookie: sesion })).json();
    assert.equal(est.firma.nombre, "AI Tech Umbrella"); assert.equal(est.usuario.administrador, true); assert.deepEqual(est.ambientes.map(a => a.prefijo), ["/t/iasima"]);
    assert.equal((await llamar("/api/companias", { cookie: sesion })).status, 404, "en la raíz no hay ambiente: lo demás va en /t/<id>/");
    // la misma cookie sirve dentro del ambiente, y el selector ofrece volver a la firma
    const dentro = await (await llamar("/t/iasima/api/estado", { cookie: sesion })).json();
    assert.equal(dentro.inquilino.id, "iasima"); assert.equal(dentro.usuario.correo, "david@firma.cr");
    assert.equal((await (await llamar("/t/iasima/api/ambientes", { cookie: sesion })).json()).firma.nombre, "AI Tech Umbrella");
    // Ana sin ambientes: entra a la firma y ve la lista vacía; el ambiente le dice que no tiene acceso
    const ea = await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "ana@firma.cr", clave: "clave-de-ana-123" } });
    const sesionAna = ea.headers.get("set-cookie").split(";")[0];
    assert.deepEqual((await (await llamar("/api/estado", { cookie: sesionAna })).json()).ambientes, []);
    assert.equal((await llamar("/t/iasima/api/estado", { cookie: sesionAna })).status, 403);
    // salir en la raíz cierra la sesión para todo
    assert.equal((await llamar("/api/salir", { metodo: "POST", cuerpo: {}, cookie: sesion })).status, 200);
    assert.equal((await llamar("/t/iasima/api/estado", { cookie: sesion })).status, 401);
  } finally { srv.close(); }
});

test("Recuperar contraseña por correo: la API nunca revela si el correo existe, sin SMTP avisa; con el enlace se define la nueva y la persona queda dentro (ambiente y entrada de la firma)", async () => {
  const { createHash } = await import("node:crypto");
  const h = t => createHash("sha256").update(t).digest("hex");
  const { db, directorio, srv, llamar } = await servidor();
  try {
    const ana = directorio.crearCuenta({ correo: "ana@firma.cr", nombre: "Ana", quien: "p" }); directorio.darAcceso(ana.id, "iasima", "contable", "p"); directorio.ponerClave(ana.id, "clave-vieja-123");
    // Error 40 (log del 24-dic): sin SMTP ya no responde «no está configurado» y nada más: la solicitud queda para un
    // administrador, que la ve en Usuarios; la respuesta es la misma exista o no el correo.
    const sinSmtp = await llamar("/api/acceso/recuperar", { metodo: "POST", cuerpo: { correo: "ana@firma.cr", base: "https://oficina.cr" } });
    assert.equal(sinSmtp.status, 200);
    const rs = await sinSmtp.json(); assert.equal(rs.sinCorreo, true); assert.match(rs.mensaje, /administrador/);
    const nadie = await (await llamar("/api/acceso/recuperar", { metodo: "POST", cuerpo: { correo: "nadie@firma.cr", base: "https://oficina.cr" } })).json();
    assert.deepEqual(nadie, rs, "misma respuesta exista o no el correo");
    await llamar("/api/acceso/recuperar", { metodo: "POST", cuerpo: { correo: "ana@firma.cr", base: "https://oficina.cr" } });
    assert.equal(directorio.solicitudesClave().length, 1, "pedir dos veces deja una sola solicitud abierta");
    assert.equal(directorio.usuariosDe("iasima").find(u => u.correo === "ana@firma.cr").pidio_clave != null, true);
    assert.ok(directorio.auditoria().some(x => x.accion === "pedir-clave-al-administrador" && x.objeto_id === ana.id));
    directorio.ponerClave(ana.id, "clave-vieja-123", { temporal: true, quien: "admin" });
    assert.equal(directorio.solicitudesClave().length, 0, "al darle una contraseña la solicitud queda atendida");
    directorio.ponerClave(ana.id, "clave-vieja-123");
    // el restablecimiento en sí, con un enlace emitido por el directorio (como lo haría el correo)
    directorio.crearRestablecimiento(ana.id, h("enlace-1"));
    const mirar = await llamar("/api/acceso/restablecer?token=enlace-1");
    assert.equal(mirar.status, 200); assert.equal((await mirar.json()).correo, "ana@firma.cr");
    assert.equal((await llamar("/api/acceso/restablecer?token=nada")).status, 410);
    const corta = await llamar("/api/acceso/restablecer", { metodo: "POST", cuerpo: { token: "enlace-1", clave: "corta" } });
    assert.equal(corta.status, 400);
    const ok = await llamar("/api/acceso/restablecer", { metodo: "POST", cuerpo: { token: "enlace-1", clave: "clave-nueva-456" } });
    assert.equal(ok.status, 200);
    const sesion = ok.headers.get("set-cookie").split(";")[0]; assert.match(sesion, /^sesion_oficina=/);
    const j = await ok.json(); assert.equal(j.usuario.correo, "ana@firma.cr"); assert.equal(j.usuario.claveTemporal, false);
    assert.equal((await (await llamar("/api/estado", { cookie: sesion })).json()).usuario.correo, "ana@firma.cr");
    assert.equal((await llamar("/api/acceso/clave", { metodo: "POST", cuerpo: { correo: "ana@firma.cr", clave: "clave-vieja-123" } })).status, 401);
    assert.equal((await llamar("/api/acceso/restablecer", { metodo: "POST", cuerpo: { token: "enlace-1", clave: "clave-otra-789" } })).status, 400, "no se usa dos veces");
    assert.ok(db.auditoria().some(a => a.accion === "entrar" && a.detalle?.con === "restablecer contraseña"));
  } finally { srv.close(); }
  // con SMTP configurado (a un servidor que no existe): la respuesta es la misma exista o no el correo, y queda el pedido
  const dos = await servidorCon({ SMTP_HOST: "127.0.0.1", SMTP_PORT: "1", SMTP_USER: "x", SMTP_PASS: "y" });
  try {
    const ana = dos.directorio.crearCuenta({ correo: "ana@firma.cr", nombre: "Ana", quien: "p" }); dos.directorio.ponerClave(ana.id, "clave-vieja-123");
    const a = await (await dos.llamar("/api/acceso/recuperar", { metodo: "POST", cuerpo: { correo: "ana@firma.cr", base: "https://oficina.cr" } })).json();
    const b = await (await dos.llamar("/api/acceso/recuperar", { metodo: "POST", cuerpo: { correo: "nadie@firma.cr", base: "https://oficina.cr" } })).json();
    assert.deepEqual(a, b, "misma respuesta exista o no el correo");
    assert.ok(dos.directorio.auditoria().some(x => x.accion === "pedir-restablecer" && x.objeto_id === ana.id));
  } finally { dos.srv.close(); }
});
