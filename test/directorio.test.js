// Directorio central: cuentas, membresías por ambiente, administradores y la migración desde la tabla de usuarios
// de cada ambiente (una sola vez, conservando contraseñas y tokens del plugin).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BaseDeDatos, hashToken } from "../src/servicio/db.js";
import { Directorio } from "../src/servicio/directorio.js";

test("Membresías: el rol depende del ambiente; el administrador es contable en todos; sin membresía no hay acceso", () => {
  const d = new Directorio(":memory:");
  const ana = d.crearCuenta({ correo: "Ana@Firma.cr", nombre: "Ana", quien: "prueba" });
  assert.equal(ana.correo, "ana@firma.cr");
  assert.equal(d.rolEn(ana, "iasima"), null);
  assert.equal(d.darAcceso(ana.id, "iasima", "contable", "prueba"), true);
  assert.equal(d.darAcceso(ana.id, "iasima", "contable", "prueba"), false, "repetir no cambia nada");
  d.darAcceso(ana.id, "sima", "receptor", "prueba");
  assert.equal(d.rolEn(ana, "iasima"), "contable"); assert.equal(d.rolEn(ana, "SIMA"), "receptor"); assert.equal(d.rolEn(ana, "otro"), null);
  assert.deepEqual(d.ambientesDe(ana, ["iasima", "sima", "otro"]).map(a => `${a.inquilino}:${a.rol}`), ["iasima:contable", "sima:receptor"]);
  assert.throws(() => d.darAcceso(ana.id, "iasima", "jefe", "prueba"), /Rol inválido/);
  const david = d.crearCuenta({ correo: "david@firma.cr", nombre: "David", administrador: true, quien: "prueba" });
  assert.equal(d.rolEn(david, "cualquiera"), "contable");
  assert.deepEqual(d.ambientesDe(david, ["iasima", "sima"]).map(a => a.inquilino), ["iasima", "sima"]);
  assert.deepEqual(d.usuariosDe("sima").map(u => `${u.correo}:${u.rol}:${u.administrador}`), ["david@firma.cr:contable:true", "ana@firma.cr:receptor:false"]);
  assert.deepEqual(d.usuariosDe("otro").map(u => u.correo), ["david@firma.cr"], "en un ambiente sin miembros solo se ve al administrador");
  // el único administrador no se puede degradar; con otro sí
  assert.throws(() => d.hacerAdministrador(david.id, false, "prueba"), /único administrador/);
  d.hacerAdministrador(ana.id, true, "prueba"); d.hacerAdministrador(david.id, false, "prueba");
  assert.equal(d.rolEn(d.cuenta(david.id), "sima"), null, "sin el rol de administrador vuelve a depender de sus membresías");
  // quitar acceso y desactivar
  assert.equal(d.quitarAcceso(ana.id, "sima", "prueba"), true);
  d.hacerAdministrador(david.id, true, "prueba"); d.hacerAdministrador(ana.id, false, "prueba");
  assert.equal(d.rolEn(d.cuenta(ana.id), "sima"), null);
  d.desactivarCuenta(ana.id, "prueba");
  assert.equal(d.rolEn(d.cuenta(ana.id), "iasima"), null);
  assert.equal(d.hayContableConClave(), false, "nadie tiene contraseña todavía");
  d.ponerClave(david.id, "una-clave-larga");
  assert.equal(d.hayContableConClave(), true);
  assert.equal(d.verificarClave("david@firma.cr", "una-clave-larga").id, david.id);
  assert.equal(d.verificarClave("david@firma.cr", "otra-clave-larga"), null);
});

test("Migración: los usuarios de un ambiente pasan una sola vez; los contables con contraseña quedan administradores si no había ninguno; tokens del plugin y roles se conservan", () => {
  const d = new Directorio(":memory:");
  const iasima = new BaseDeDatos(":memory:"), sima = new BaseDeDatos(":memory:");
  const v = iasima.crearUsuario({ correo: "victor@firma.cr", nombre: "Victor", rol: "contable", quien: "p" }); iasima.ponerClave(v.id, "clave-de-victor-1");
  const r = iasima.crearUsuario({ correo: "cliente@empresa.cr", nombre: "Cliente", rol: "receptor", quien: "p" });
  const inactivo = iasima.crearUsuario({ correo: "ex@firma.cr", nombre: "Ex", rol: "contable", quien: "p" }); iasima.ponerClave(inactivo.id, "clave-del-ex-12"); iasima.desactivarUsuario(inactivo.id, "p");
  const tok = iasima.crearTokenApi(v.id, "plugin en mi PC", "p");
  const v2 = sima.crearUsuario({ correo: "victor@firma.cr", nombre: "Victor M.", rol: "contable", quien: "p" }); sima.ponerClave(v2.id, "otra-clave-sima-9");
  const s = sima.crearUsuario({ correo: "sima@firma.cr", nombre: "Solo SIMA", rol: "contable", quien: "p" });
  const m1 = d.importarDe(iasima, "iasima");
  assert.deepEqual(m1, { cuentas: 3, tokens: 1, usuarios: 3 });
  assert.equal(d.importarDe(iasima, "iasima"), null, "la segunda vez no hace nada");
  const m2 = d.importarDe(sima, "sima");
  assert.deepEqual(m2, { cuentas: 1, tokens: 0, usuarios: 2 }, "Victor ya existía: no se duplica");
  const victor = d.cuentaPorCorreo("victor@firma.cr");
  assert.equal(victor.administrador, 1, "contable con contraseña de antes → administrador");
  assert.equal(d.verificarClave("victor@firma.cr", "clave-de-victor-1").id, victor.id, "gana la primera contraseña que llegó");
  assert.equal(d.verificarClave("victor@firma.cr", "otra-clave-sima-9"), null);
  assert.deepEqual(d.membresias(victor.id).map(m => `${m.inquilino}:${m.rol}`), ["iasima:contable", "sima:contable"]);
  const cliente = d.cuentaPorCorreo("cliente@empresa.cr");
  assert.equal(cliente.administrador, 0); assert.equal(d.rolEn(cliente, "iasima"), "receptor"); assert.equal(d.rolEn(cliente, "sima"), null);
  const ex = d.cuentaPorCorreo("ex@firma.cr");
  assert.equal(ex.activo, 0); assert.equal(d.rolEn(ex, "iasima"), null); assert.equal(ex.administrador, 0, "un inactivo no asciende");
  const soloSima = d.cuentaPorCorreo("sima@firma.cr");
  assert.equal(soloSima.administrador, 0, "ya había administrador cuando llegó SIMA: los contables nuevos no ascienden");
  assert.equal(d.rolEn(soloSima, "sima"), "contable");
  // el token viejo del plugin sigue entrando a nombre de Victor
  const porToken = d.cuentaDeTokenApi(tok.token);
  assert.equal(porToken.correo, "victor@firma.cr"); assert.equal(porToken.tokenApi.nombre, "plugin en mi PC");
  assert.equal(d.tokensApi(victor.id)[0].hash, undefined, "la lista no expone hashes");
  assert.equal(iasima.exportarTokensApi(v.id)[0].hash, hashToken(tok.token));
});
