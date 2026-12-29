// Directorio central de personas: una sola cuenta por persona (correo, contraseña, tokens del plugin) para todos
// los ambientes (IASIMA, SIMA, otros), y las membresías que dicen a qué ambiente entra cada quien y con qué rol.
//
//   · Rol de firma: `administrador` (crea ambientes, da y quita acceso, ve todos los ambientes) o persona común.
//   · Rol por ambiente (membresía): `contable` o `receptor`. Un administrador es contable en todos sin membresía.
//   · La base vive en inquilinos/directorio.db (el volumen del host), fuera del repositorio.
//   · Lo que cada ambiente guardaba en su tabla `usuarios` (contraseñas, tokens, sesiones) se trae aquí una vez
//     al arrancar (`importarDe`); los contables con contraseña que ya existían quedan como administradores si
//     todavía no hay ninguno, porque hasta hoy tenían ese poder.
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { hashClave, compararClave, HASH_SENUELO, generarClave, hashToken, sinTildes } from "./db.js";

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS cuentas (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  correo        TEXT NOT NULL UNIQUE,
  nombre        TEXT,
  administrador INTEGER NOT NULL DEFAULT 0,
  activo        INTEGER NOT NULL DEFAULT 1,
  clave_hash    TEXT,
  clave_temporal INTEGER NOT NULL DEFAULT 0,
  clave_cambiada_en TEXT,
  creado_en     TEXT NOT NULL,
  creado_por    TEXT,
  ultimo_acceso TEXT
);
CREATE TABLE IF NOT EXISTS membresias (
  cuenta_id  INTEGER NOT NULL REFERENCES cuentas(id),
  inquilino  TEXT NOT NULL,
  rol        TEXT NOT NULL,            -- contable | receptor
  creado_en  TEXT NOT NULL,
  creado_por TEXT,
  PRIMARY KEY (cuenta_id, inquilino)
);
CREATE TABLE IF NOT EXISTS sesiones (
  id         TEXT PRIMARY KEY,          -- hash del id que viaja en la cookie
  cuenta_id  INTEGER NOT NULL REFERENCES cuentas(id),
  creada_en  TEXT NOT NULL,
  vence      TEXT NOT NULL,
  ultimo_uso TEXT
);
CREATE TABLE IF NOT EXISTS invitaciones (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  cuenta_id  INTEGER NOT NULL REFERENCES cuentas(id),
  token_hash TEXT NOT NULL UNIQUE,
  vence      TEXT NOT NULL,
  usada_en   TEXT,
  creada_en  TEXT NOT NULL,
  creada_por TEXT
);
CREATE TABLE IF NOT EXISTS restablecimientos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  cuenta_id  INTEGER NOT NULL REFERENCES cuentas(id),
  token_hash TEXT NOT NULL UNIQUE,
  vence      TEXT NOT NULL,
  usado_en   TEXT,
  creado_en  TEXT NOT NULL,
  ip         TEXT
);
CREATE TABLE IF NOT EXISTS solicitudes_clave (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  cuenta_id   INTEGER NOT NULL REFERENCES cuentas(id),
  creado_en   TEXT NOT NULL,
  atendida_en TEXT,
  ip          TEXT
);
CREATE TABLE IF NOT EXISTS tokens_api (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  cuenta_id  INTEGER NOT NULL REFERENCES cuentas(id),
  hash       TEXT NOT NULL UNIQUE,
  nombre     TEXT NOT NULL,
  creado_en  TEXT NOT NULL,
  ultimo_uso TEXT,
  revocado_en TEXT
);
CREATE TABLE IF NOT EXISTS importaciones (inquilino TEXT PRIMARY KEY, cuando TEXT NOT NULL, cuentas INTEGER, tokens INTEGER);
CREATE TABLE IF NOT EXISTS auditoria (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  cuando    TEXT NOT NULL,
  quien     TEXT NOT NULL,
  accion    TEXT NOT NULL,
  objeto    TEXT NOT NULL,
  objeto_id INTEGER,
  detalle   TEXT
);
`;
const ROLES = ["contable", "receptor"];
const correoLimpio = c => String(c || "").trim().toLowerCase();

export class Directorio {
  #db;
  constructor(ruta = ":memory:") {
    if (ruta !== ":memory:") mkdirSync(dirname(ruta), { recursive: true });
    this.#db = new DatabaseSync(ruta);
    this.#db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
    this.#db.exec(ESQUEMA);
  }
  cerrar() { this.#db.close(); }
  #ahora() { return new Date().toISOString(); }
  #uno(sql, ...p) { return this.#db.prepare(sql).get(...p) ?? null; }
  #todos(sql, ...p) { return this.#db.prepare(sql).all(...p); }
  #correr(sql, ...p) { return this.#db.prepare(sql).run(...p); }
  auditar(quien, accion, objeto, objetoId, detalle = null) {
    this.#correr("INSERT INTO auditoria (cuando, quien, accion, objeto, objeto_id, detalle) VALUES (?,?,?,?,?,?)", this.#ahora(), quien, accion, objeto, objetoId, detalle == null ? null : JSON.stringify(detalle));
  }
  auditoria(limite = 100) { return this.#todos("SELECT * FROM auditoria ORDER BY id DESC LIMIT ?", limite).map(f => ({ ...f, detalle: f.detalle ? JSON.parse(f.detalle) : null })); }

  // --- cuentas
  cuenta(id) { return this.#uno("SELECT * FROM cuentas WHERE id=?", id); }
  cuentaPorCorreo(correo) { return this.#uno("SELECT * FROM cuentas WHERE correo=?", correoLimpio(correo)); }
  crearCuenta({ correo, nombre = null, administrador = false, quien = "sistema" }) {
    const c = correoLimpio(correo);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c)) throw new Error("Correo inválido.");
    const existe = this.cuentaPorCorreo(c);
    if (existe) {
      this.#correr("UPDATE cuentas SET nombre=COALESCE(?, nombre), activo=1, administrador=MAX(administrador, ?) WHERE id=?", nombre, administrador ? 1 : 0, existe.id);
      return this.cuenta(existe.id);
    }
    const r = this.#correr("INSERT INTO cuentas (correo, nombre, administrador, creado_en, creado_por) VALUES (?,?,?,?,?)", c, nombre, administrador ? 1 : 0, this.#ahora(), quien);
    this.auditar(quien, "crear-cuenta", "cuenta", Number(r.lastInsertRowid), { correo: c, administrador: Boolean(administrador) });
    return this.cuenta(Number(r.lastInsertRowid));
  }
  desactivarCuenta(id, quien) {
    this.#correr("UPDATE cuentas SET activo=0 WHERE id=?", id);
    this.#correr("DELETE FROM sesiones WHERE cuenta_id=?", id);
    this.auditar(quien, "desactivar-cuenta", "cuenta", id);
  }
  hacerAdministrador(id, valor, quien) {
    const c = this.cuenta(id);
    if (!c || !c.activo) throw new Error("No existe esa cuenta o está inactiva.");
    if (!valor && c.administrador && this.administradores().length <= 1) throw new Error("Es el único administrador: nombre a otro antes de quitarle el rol.");
    this.#correr("UPDATE cuentas SET administrador=? WHERE id=?", valor ? 1 : 0, id);
    this.auditar(quien, valor ? "hacer-administrador" : "quitar-administrador", "cuenta", id);
  }
  administradores() { return this.#todos("SELECT id, correo, nombre FROM cuentas WHERE administrador=1 AND activo=1"); }
  hayAdministradorConClave() { return Boolean(this.#uno("SELECT id FROM cuentas WHERE administrador=1 AND activo=1 AND clave_hash IS NOT NULL LIMIT 1")); }
  // ¿Alguien con poder de contable (administrador o miembro contable) tiene contraseña? Decide si lo remoto está abierto.
  hayContableConClave() {
    return Boolean(this.#uno("SELECT c.id FROM cuentas c WHERE c.activo=1 AND c.clave_hash IS NOT NULL AND (c.administrador=1 OR EXISTS (SELECT 1 FROM membresias m WHERE m.cuenta_id=c.id AND m.rol='contable')) LIMIT 1"));
  }

  // --- membresías
  membresias(cuentaId) { return this.#todos("SELECT inquilino, rol, creado_en, creado_por FROM membresias WHERE cuenta_id=? ORDER BY inquilino", cuentaId); }
  darAcceso(cuentaId, inquilino, rol, quien) {
    if (!ROLES.includes(rol)) throw new Error("Rol inválido.");
    const c = this.cuenta(cuentaId);
    if (!c || !c.activo) throw new Error("No existe esa cuenta o está inactiva.");
    const i = String(inquilino || "").toLowerCase();
    if (!i) throw new Error("Falta el ambiente.");
    const prev = this.#uno("SELECT rol FROM membresias WHERE cuenta_id=? AND inquilino=?", cuentaId, i);
    if (prev && prev.rol === rol) return false;
    if (prev) this.#correr("UPDATE membresias SET rol=? WHERE cuenta_id=? AND inquilino=?", rol, cuentaId, i);
    else this.#correr("INSERT INTO membresias (cuenta_id, inquilino, rol, creado_en, creado_por) VALUES (?,?,?,?,?)", cuentaId, i, rol, this.#ahora(), quien);
    this.auditar(quien, "dar-acceso", "cuenta", cuentaId, { inquilino: i, rol, antes: prev?.rol || null });
    return true;
  }
  quitarAcceso(cuentaId, inquilino, quien) {
    const r = this.#correr("DELETE FROM membresias WHERE cuenta_id=? AND inquilino=?", cuentaId, String(inquilino || "").toLowerCase());
    if (r.changes) this.auditar(quien, "quitar-acceso", "cuenta", cuentaId, { inquilino });
    return r.changes > 0;
  }
  // Rol de una cuenta en un ambiente: administrador → contable en todos; si no, el de su membresía; null = sin acceso.
  rolEn(cuenta, inquilino) {
    if (!cuenta || !cuenta.activo) return null;
    if (cuenta.administrador) return "contable";
    const m = this.#uno("SELECT rol FROM membresias WHERE cuenta_id=? AND inquilino=?", cuenta.id, String(inquilino || "").toLowerCase());
    return m ? m.rol : null;
  }
  // La cuenta vista desde un ambiente: con su rol allí (o null) y la marca de administrador.
  enAmbiente(cuenta, inquilino) {
    if (!cuenta) return null;
    const rol = this.rolEn(cuenta, inquilino);
    return { id: cuenta.id, correo: cuenta.correo, nombre: cuenta.nombre, activo: cuenta.activo, administrador: Boolean(cuenta.administrador), rol, clave_temporal: cuenta.clave_temporal, conAcceso: Boolean(rol) };
  }
  // Ambientes a los que entra una cuenta (ids). Administrador: todos los que existan (lo decide quien llama con la lista viva).
  ambientesDe(cuenta, todos = []) {
    if (!cuenta || !cuenta.activo) return [];
    if (cuenta.administrador) return todos.map(id => ({ inquilino: id, rol: "contable" }));
    const ids = new Set(todos);
    return this.membresias(cuenta.id).filter(m => !ids.size || ids.has(m.inquilino)).map(m => ({ inquilino: m.inquilino, rol: m.rol }));
  }
  // Personas de un ambiente (administradores incluidos), para la pestaña Usuarios.
  usuariosDe(inquilino) {
    const i = String(inquilino || "").toLowerCase();
    const filas = this.#todos(`SELECT c.id, c.correo, c.nombre, c.administrador, c.activo, c.creado_en, c.creado_por, c.ultimo_acceso, (c.clave_hash IS NOT NULL) AS con_clave, c.clave_temporal, c.clave_cambiada_en,
      (SELECT MIN(s.creado_en) FROM solicitudes_clave s WHERE s.cuenta_id=c.id AND s.atendida_en IS NULL) AS pidio_clave,
      COALESCE(m.rol, CASE WHEN c.administrador=1 THEN 'contable' END) AS rol FROM cuentas c LEFT JOIN membresias m ON m.cuenta_id=c.id AND m.inquilino=? WHERE c.administrador=1 OR m.rol IS NOT NULL ORDER BY c.administrador DESC, rol, c.correo`, i);
    return filas.map(f => ({ ...f, administrador: Boolean(f.administrador), ambientes: this.membresias(f.id) }));
  }
  todasLasCuentas() {
    return this.#todos("SELECT id, correo, nombre, administrador, activo, creado_en, creado_por, ultimo_acceso, (clave_hash IS NOT NULL) AS con_clave, clave_temporal, (SELECT MIN(s.creado_en) FROM solicitudes_clave s WHERE s.cuenta_id=cuentas.id AND s.atendida_en IS NULL) AS pidio_clave FROM cuentas ORDER BY administrador DESC, correo").map(f => ({ ...f, administrador: Boolean(f.administrador), ambientes: this.membresias(f.id) }));
  }
  // Correos de las cuentas cuyo nombre contiene el texto (todas las palabras, sin tildes ni mayúsculas).
  correosPorNombre(texto) {
    const palabras = sinTildes(texto).trim().split(/\s+/).filter(Boolean);
    if (!palabras.length) return [];
    return this.#todos("SELECT correo, nombre FROM cuentas WHERE activo=1 AND nombre IS NOT NULL").filter(c => palabras.every(w => sinTildes(c.nombre).includes(w))).map(c => c.correo);
  }
  // Todas las cuentas con poder de contable en algún lado (para abrirles un ambiente nuevo).
  contablesYAdministradores() {
    return this.#todos("SELECT DISTINCT c.id, c.correo, c.administrador FROM cuentas c LEFT JOIN membresias m ON m.cuenta_id=c.id WHERE c.activo=1 AND (c.administrador=1 OR m.rol='contable')");
  }

  // --- contraseñas
  ponerClave(id, clave, { temporal = false, quien = "sistema" } = {}) {
    const c = String(clave || "");
    if (c.length < 10) throw new Error("La contraseña debe tener al menos 10 caracteres.");
    if (c.length > 200) throw new Error("Contraseña demasiado larga.");
    this.#correr("UPDATE cuentas SET clave_hash=?, clave_temporal=?, clave_cambiada_en=? WHERE id=?", hashClave(c), temporal ? 1 : 0, this.#ahora(), id);
    this.#correr("UPDATE solicitudes_clave SET atendida_en=? WHERE cuenta_id=? AND atendida_en IS NULL", this.#ahora(), id);   // quien pidió contraseña ya la tiene
    if (!temporal) this.auditar(quien, "cambiar-clave", "cuenta", id);
    else { this.#correr("DELETE FROM sesiones WHERE cuenta_id=?", id); this.auditar(quien, "clave-temporal", "cuenta", id); }
  }
  claveTemporal(id, quien) { const clave = generarClave(); this.ponerClave(id, clave, { temporal: true, quien }); return clave; }
  verificarClave(correo, clave) {
    const u = this.cuentaPorCorreo(correo);
    const guardado = u && u.activo && u.clave_hash ? u.clave_hash : HASH_SENUELO;
    const ok = compararClave(String(clave || ""), guardado);
    return ok && u && u.activo && u.clave_hash ? u : null;
  }
  cambiarClave(id, actual, nueva, quien) {
    const u = this.cuenta(id);
    if (!u || !u.clave_hash || !compararClave(String(actual || ""), u.clave_hash)) throw new Error("La contraseña actual no es correcta.");
    if (String(nueva) === String(actual)) throw new Error("La contraseña nueva tiene que ser distinta de la actual.");
    this.ponerClave(id, nueva, { temporal: false, quien });
  }

  // --- sesiones (una sola cookie para todos los ambientes)
  crearSesion(idHash, cuentaId, { dias = 30 } = {}) {
    const ahora = this.#ahora();
    this.#correr("INSERT INTO sesiones (id, cuenta_id, creada_en, vence, ultimo_uso) VALUES (?,?,?,?,?)", idHash, cuentaId, ahora, new Date(Date.now() + dias * 864e5).toISOString(), ahora);
    this.#correr("UPDATE cuentas SET ultimo_acceso=? WHERE id=?", ahora, cuentaId);
  }
  cuentaDeSesion(idHash) {
    if (!idHash) return null;
    const s = this.#uno("SELECT * FROM sesiones WHERE id=?", idHash);
    if (!s || s.vence < this.#ahora()) return null;
    const u = this.cuenta(s.cuenta_id);
    if (!u || !u.activo) return null;
    this.#correr("UPDATE sesiones SET ultimo_uso=? WHERE id=?", this.#ahora(), idHash);
    return u;
  }
  cerrarSesion(idHash) { if (idHash) this.#correr("DELETE FROM sesiones WHERE id=?", idHash); }
  cerrarSesionesDe(cuentaId, { excepto = null } = {}) {
    if (excepto) this.#correr("DELETE FROM sesiones WHERE cuenta_id=? AND id<>?", cuentaId, excepto); else this.#correr("DELETE FROM sesiones WHERE cuenta_id=?", cuentaId);
  }

  // --- invitaciones (enlace de un solo uso)
  crearInvitacion(cuentaId, tokenHash, { minutos = 60 * 24 * 3, quien = "sistema" } = {}) {
    const vence = new Date(Date.now() + minutos * 60e3).toISOString();
    this.#correr("INSERT INTO invitaciones (cuenta_id, token_hash, vence, creada_en, creada_por) VALUES (?,?,?,?,?)", cuentaId, tokenHash, vence, this.#ahora(), quien);
    this.auditar(quien, "invitar", "cuenta", cuentaId, { vence });
    return vence;
  }
  canjearInvitacion(tokenHash) {
    const inv = this.#uno("SELECT * FROM invitaciones WHERE token_hash=?", tokenHash);
    if (!inv || inv.usada_en || inv.vence < this.#ahora()) return null;
    const u = this.cuenta(inv.cuenta_id);
    if (!u || !u.activo) return null;
    this.#correr("UPDATE invitaciones SET usada_en=? WHERE id=?", this.#ahora(), inv.id);
    return u;
  }

  // --- recuperar contraseña: enlace de 30 minutos al correo de la cuenta; al usarlo se define una contraseña nueva,
  // se cierran todas las sesiones anteriores y la persona queda dentro. Cada enlace sirve una vez; pedir otro anula los
  // anteriores. Por cuenta, máximo 3 pedidos por hora (el que recibe el correo no nota nada; el que lo abusa, sí).
  crearRestablecimiento(cuentaId, tokenHash, { minutos = 30, ip = null } = {}) {
    const u = this.cuenta(cuentaId);
    if (!u || !u.activo) throw new Error("Cuenta inexistente o inactiva.");
    const hace1h = new Date(Date.now() - 3600e3).toISOString();
    const recientes = this.#uno("SELECT COUNT(*) n FROM restablecimientos WHERE cuenta_id=? AND creado_en>?", cuentaId, hace1h).n;
    if (recientes >= 3) throw new Error("Demasiados pedidos: espere una hora.");
    this.#correr("UPDATE restablecimientos SET usado_en=COALESCE(usado_en, ?) WHERE cuenta_id=? AND usado_en IS NULL", this.#ahora(), cuentaId);
    const vence = new Date(Date.now() + minutos * 60e3).toISOString();
    this.#correr("INSERT INTO restablecimientos (cuenta_id, token_hash, vence, creado_en, ip) VALUES (?,?,?,?,?)", cuentaId, tokenHash, vence, this.#ahora(), ip);
    this.auditar(u.correo, "pedir-restablecer", "cuenta", cuentaId, { vence, ip });
    return vence;
  }
  // Sin correo configurado (Error 40 del log del 24-dic): «¿Olvidó su contraseña?» deja la solicitud para un
  // administrador, que la ve en Usuarios y le da una contraseña temporal. Una abierta por cuenta; máximo 3 por hora.
  solicitarClave(cuentaId, { ip = null } = {}) {
    const u = this.cuenta(cuentaId);
    if (!u || !u.activo) return false;
    if (this.#uno("SELECT id FROM solicitudes_clave WHERE cuenta_id=? AND atendida_en IS NULL", cuentaId)) return false;
    const hace1h = new Date(Date.now() - 3600e3).toISOString();
    if (this.#uno("SELECT COUNT(*) n FROM solicitudes_clave WHERE cuenta_id=? AND creado_en>?", cuentaId, hace1h).n >= 3) return false;
    this.#correr("INSERT INTO solicitudes_clave (cuenta_id, creado_en, ip) VALUES (?,?,?)", cuentaId, this.#ahora(), ip);
    this.auditar(u.correo, "pedir-clave-al-administrador", "cuenta", cuentaId, { ip });
    return true;
  }
  solicitudesClave() {
    return this.#todos("SELECT s.id, s.cuenta_id, s.creado_en, c.correo, c.nombre, c.administrador FROM solicitudes_clave s JOIN cuentas c ON c.id=s.cuenta_id WHERE s.atendida_en IS NULL AND c.activo=1 ORDER BY s.creado_en");
  }
  // ¿El enlace sirve? (para mostrar el formulario sin gastarlo)
  restablecimientoVigente(tokenHash) {
    const r = this.#uno("SELECT * FROM restablecimientos WHERE token_hash=?", tokenHash);
    if (!r || r.usado_en || r.vence < this.#ahora()) return null;
    const u = this.cuenta(r.cuenta_id);
    return u && u.activo ? { correo: u.correo, nombre: u.nombre } : null;
  }
  restablecerClave(tokenHash, clave, { ip = null } = {}) {
    const r = this.#uno("SELECT * FROM restablecimientos WHERE token_hash=?", tokenHash);
    if (!r || r.usado_en || r.vence < this.#ahora()) throw new Error("El enlace no es válido, ya se usó o venció. Pida uno nuevo.");
    const u = this.cuenta(r.cuenta_id);
    if (!u || !u.activo) throw new Error("La cuenta no está activa.");
    this.ponerClave(u.id, clave, { temporal: false, quien: `${u.correo} (restablecer)` });
    this.#correr("UPDATE restablecimientos SET usado_en=? WHERE id=?", this.#ahora(), r.id);
    this.cerrarSesionesDe(u.id);
    this.auditar(u.correo, "restablecer-clave", "cuenta", u.id, { ip });
    return this.cuenta(u.id);
  }

  // --- tokens personales (plugin y API): uno sirve en todos los ambientes donde la persona tenga acceso
  crearTokenApi(cuentaId, nombre, quien) {
    const u = this.cuenta(cuentaId);
    if (!u || !u.activo) throw new Error("Cuenta inexistente o inactiva.");
    const n = String(nombre || "").trim().slice(0, 80) || "plugin";
    const token = "ofi_" + randomBytes(30).toString("base64url");
    const r = this.#correr("INSERT INTO tokens_api (cuenta_id, hash, nombre, creado_en) VALUES (?,?,?,?)", cuentaId, hashToken(token), n, this.#ahora());
    this.auditar(quien, "crear-token", "cuenta", cuentaId, { nombre: n, token: Number(r.lastInsertRowid) });
    return { id: Number(r.lastInsertRowid), nombre: n, token };
  }
  cuentaDeTokenApi(token) {
    if (!token || !String(token).startsWith("ofi_")) return null;
    const t = this.#uno("SELECT * FROM tokens_api WHERE hash=? AND revocado_en IS NULL", hashToken(token));
    if (!t) return null;
    const u = this.cuenta(t.cuenta_id);
    if (!u || !u.activo) return null;
    this.#correr("UPDATE tokens_api SET ultimo_uso=? WHERE id=?", this.#ahora(), t.id);
    return { ...u, tokenApi: { id: t.id, nombre: t.nombre } };
  }
  tokensApi(cuentaId) { return this.#todos("SELECT id, nombre, creado_en, ultimo_uso, revocado_en FROM tokens_api WHERE cuenta_id=? ORDER BY id DESC", cuentaId); }
  revocarTokenApi(id, cuentaId, quien) {
    const t = this.#uno("SELECT * FROM tokens_api WHERE id=? AND cuenta_id=?", id, cuentaId);
    if (!t) throw new Error("No existe ese token.");
    if (!t.revocado_en) { this.#correr("UPDATE tokens_api SET revocado_en=? WHERE id=?", this.#ahora(), id); this.auditar(quien, "revocar-token", "cuenta", cuentaId, { token: id, nombre: t.nombre }); }
  }

  // --- arranque: ADMIN_CORREO crea o reactiva un administrador con contraseña temporal (igual que antes el contable)
  asegurarAdministrador({ correo, nombre = null, clave = null }) {
    const c = correoLimpio(correo);
    if (!c) return null;
    const existe = this.cuentaPorCorreo(c);
    if (existe && existe.activo && existe.administrador && existe.clave_hash) return { correo: c, creado: false };
    const u = this.crearCuenta({ correo: c, nombre, administrador: true, quien: "arranque (ADMIN_CORREO)" });
    if (existe && existe.clave_hash) return { correo: c, creado: false, ascendido: true };
    const propia = String(clave || "").length >= 10;
    const temporal = propia ? (this.ponerClave(u.id, clave, { temporal: true, quien: "arranque (ADMIN_CORREO)" }), null) : this.claveTemporal(u.id, "arranque (ADMIN_CORREO)");
    return { correo: c, creado: true, claveTemporal: temporal, claveDeVariable: propia };
  }

  // --- migración: lo que un ambiente tenía en su propia tabla de usuarios entra una sola vez al directorio.
  // Contables con contraseña → administradores si todavía no hay ninguno (tenían ese poder); todos conservan su
  // contraseña (la primera que llega gana si el correo ya existe) y su acceso al ambiente con su rol; los tokens del
  // plugin siguen valiendo (mismo hash). Las sesiones viejas no se traen: la gente entra de nuevo una vez.
  importarDe(db, inquilino) {
    const i = String(inquilino || "").toLowerCase();
    if (this.#uno("SELECT inquilino FROM importaciones WHERE inquilino=?", i)) return null;
    let cuentas = 0, tokens = 0;
    const sinAdmin = !this.#uno("SELECT id FROM cuentas WHERE administrador=1 LIMIT 1");
    const usuarios = typeof db.exportarUsuarios === "function" ? db.exportarUsuarios() : [];
    for (const u of usuarios) {
      if (!u || !u.correo) continue;
      const esContable = u.rol === "contable";
      let c = this.cuentaPorCorreo(u.correo);
      if (!c) {
        const r = this.#correr("INSERT INTO cuentas (correo, nombre, administrador, activo, clave_hash, clave_temporal, creado_en, creado_por) VALUES (?,?,?,?,?,?,?,?)",
          correoLimpio(u.correo), u.nombre || null, sinAdmin && esContable && u.activo && u.clave_hash ? 1 : 0, u.activo ? 1 : 0, u.clave_hash || null, u.clave_temporal ? 1 : 0, this.#ahora(), `migración ${i}`);
        c = this.cuenta(Number(r.lastInsertRowid)); cuentas++;
      } else {
        if (!c.clave_hash && u.clave_hash) this.#correr("UPDATE cuentas SET clave_hash=?, clave_temporal=? WHERE id=?", u.clave_hash, u.clave_temporal ? 1 : 0, c.id);
        if (sinAdmin && esContable && u.activo && (u.clave_hash || c.clave_hash) && !c.administrador) this.#correr("UPDATE cuentas SET administrador=1 WHERE id=?", c.id);
        if (!c.nombre && u.nombre) this.#correr("UPDATE cuentas SET nombre=? WHERE id=?", u.nombre, c.id);
      }
      if (u.activo) this.#correr("INSERT OR IGNORE INTO membresias (cuenta_id, inquilino, rol, creado_en, creado_por) VALUES (?,?,?,?,?)", c.id, i, esContable ? "contable" : "receptor", this.#ahora(), `migración ${i}`);
      if (typeof db.exportarTokensApi === "function") for (const t of db.exportarTokensApi(u.id)) {
        if (this.#uno("SELECT id FROM tokens_api WHERE hash=?", t.hash)) continue;
        this.#correr("INSERT INTO tokens_api (cuenta_id, hash, nombre, creado_en, ultimo_uso, revocado_en) VALUES (?,?,?,?,?,?)", c.id, t.hash, t.nombre, t.creado_en, t.ultimo_uso, t.revocado_en); tokens++;
      }
    }
    this.#correr("INSERT INTO importaciones (inquilino, cuando, cuentas, tokens) VALUES (?,?,?,?)", i, this.#ahora(), cuentas, tokens);
    this.auditar("sistema", "importar-ambiente", "ambiente", null, { inquilino: i, cuentas, tokens, usuarios: usuarios.length });
    return { cuentas, tokens, usuarios: usuarios.length };
  }
}
