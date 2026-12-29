import { test } from "node:test";
import assert from "node:assert/strict";
import { receptores, remitenteVisible, unificarDocumentos, causasDominantes, fechaOdoo, horasEntre,
         DOMINIO_HACIENDA, REMITENTE_AUTOMATICO } from "../src/lib/correo.js";

test("receptores() limpia comillas, ángulos, mayúsculas y duplicados", () => {
  assert.deepEqual(receptores('"alea@x.com" <Alea@X.com>'), ["alea@x.com"]);
  assert.deepEqual(receptores("a@x.com, b@y.com; a@x.com"), ["a@x.com", "b@y.com"]);
  assert.deepEqual(receptores("sin arroba"), []);
  assert.deepEqual(receptores(null), []);
});

test("remitenteVisible() separa nombre, dirección y dominio", () => {
  assert.deepEqual(remitenteVisible('"Bodegas del Valle" <facturas@bodegasdelvalle.com>'),
    { nombre: "Bodegas del Valle", direccion: "facturas@bodegasdelvalle.com", dominio: "bodegasdelvalle.com" });
  assert.deepEqual(remitenteVisible("ventas@vega.cr"),
    { nombre: null, direccion: "ventas@vega.cr", dominio: "vega.cr" });
  assert.equal(remitenteVisible("").dominio, null);
});

test("Hacienda y remitentes automáticos se reconocen", () => {
  assert.ok(DOMINIO_HACIENDA.test("comprobantes.hacienda.go.cr"));
  assert.ok(!DOMINIO_HACIENDA.test("hacienda.go.cr.evil.com"));
  assert.ok(REMITENTE_AUTOMATICO.test("Facturación Electrónica"));
  assert.ok(REMITENTE_AUTOMATICO.test("no-reply"));
  assert.ok(!REMITENTE_AUTOMATICO.test("Bodegas del Valle"));
});

test("unificarDocumentos() agrupa por clave y, sin clave, por estado+archivo+asunto", () => {
  const k = "5".repeat(50);
  const u = unificarDocumentos([
    { clave: k, estado: "isticket", fecha: "2026-03-01" },
    { clave: k, estado: "isticket", fecha: "2026-03-05" },
    { clave: null, estado: "rejected", archivo: "a.xml", asunto: "x", fecha: "2026-02-01" },
    { clave: null, estado: "rejected", archivo: "a.xml", asunto: "x", fecha: "2026-02-02" },
    { clave: null, estado: "error", archivo: "a.xml", asunto: "x", fecha: "2026-02-02" }
  ]);
  assert.equal(u.length, 3);
  assert.equal(u[0].veces, 2);
  assert.equal(u[0].fecha, "2026-03-05", "se queda con la fecha más reciente");
  assert.equal(u[1].veces, 2);
  assert.equal(u[2].veces, 1);
});

test("causasDominantes() normaliza fechas y números largos", () => {
  const c = causasDominantes([
    { estado: "error", error: "periodo fiscal 2025-11-01 cerrado" },
    { estado: "error", error: "periodo fiscal 2025-12-01 cerrado" },
    { estado: "error", error: "proveedor 3101555555 no existe" },
    { estado: "process", error: "" }
  ], { descripcionEstado: { process: "En cola" } });
  assert.equal(c[0].causa, "periodo fiscal «fecha» cerrado");
  assert.equal(c[0].correos, 2);
  assert.equal(c[1].causa, "proveedor «número» no existe");
  assert.equal(c[2].causa, "En cola");
});

test("fechaOdoo() interpreta el datetime de Odoo como UTC", () => {
  const d = fechaOdoo("2026-03-11 14:00:00");
  assert.equal(d.toISOString(), "2026-03-11T14:00:00.000Z");
  assert.equal(horasEntre(d, new Date("2026-03-12T14:00:00Z")), 24);
  assert.equal(fechaOdoo(null), null);
});

test("cambio de dominio de los receptores (error 5 del log): un solo receptor, y alerta si no se declaró", async () => {
  const { receptores, dominiosEquivalentes, canonizarCorreo, dominiosSospechosos } = await import("../src/lib/correo.js");
  const eq = dominiosEquivalentes("contadores.example=nuevo.cr, @viejo.org=nuevo.cr");
  assert.equal(eq.get("contadores.example"), "nuevo.cr");
  assert.equal(eq.get("viejo.org"), "nuevo.cr");
  assert.deepEqual(receptores("RV <rv@contadores.example>, rv@nuevo.cr", eq), ["rv@nuevo.cr"], "los dos son uno");
  assert.deepEqual(receptores("rv@contadores.example, rv@nuevo.cr"), ["rv@contadores.example", "rv@nuevo.cr"], "sin declarar, siguen siendo dos");
  assert.equal(canonizarCorreo("FE@Contadores.Example", eq), "fe@nuevo.cr");
  assert.equal(canonizarCorreo("otro@gmail.com", eq), "otro@gmail.com");
  const sosp = dominiosSospechosos([
    { receptor: "rv@contadores.example", companias: ["RV"] }, { receptor: "rv@nuevo.cr", companias: ["RV", "Ceiba"] },
    { receptor: "facturas@a.com", companias: ["X"] }, { receptor: "facturas@b.com", companias: ["Y"] }]);
  assert.equal(sosp.length, 1, "misma casilla y mismas compañías; 'facturas@' de compañías distintas no cuenta");
  assert.deepEqual(sosp[0].companias, ["RV"]);
});

test("Error 58 (log del 27-dic): dos dominios confirmados como el mismo buzón — se escribe solo al vigente y lo no enviado al viejo queda obsoleto", async () => {
  const { mkdtempSync } = await import("node:fs"); const { tmpdir } = await import("node:os"); const { join } = await import("node:path");
  const { equivalenciasDe, declararDominio, quitarDominio, parejasDeDominios } = await import("../src/lib/dominios.js");
  const { BaseDeDatos } = await import("../src/servicio/db.js");
  const raiz = mkdtempSync(join(tmpdir(), "dominios-"));
  assert.equal(equivalenciasDe({}, raiz).size, 0);
  assert.match(declararDominio(raiz, { viejo: "no es un dominio", vigente: "nuevo.com" }).error, /Dominio inválido/);
  assert.match(declararDominio(raiz, { viejo: "nuevo.com", vigente: "@Nuevo.com" }).error, /el mismo/);
  assert.deepEqual(declararDominio(raiz, { viejo: "@Viejo.com", vigente: "nuevo.com", quien: "victor" }), { ok: true, viejo: "viejo.com", vigente: "nuevo.com" });
  // lo confirmado en la Oficina se suma a la variable del ambiente, y las cadenas se siguen hasta el vigente
  const eq = equivalenciasDe({ RECEPTORES_DOMINIOS: "otro.cr=viejo.com" }, raiz);
  assert.deepEqual([...eq].sort(), [["otro.cr", "nuevo.com"], ["viejo.com", "nuevo.com"]]);
  assert.deepEqual(receptores("RV@viejo.com, rv@nuevo.com; rv@otro.cr", eq), ["rv@nuevo.com"], "una sola cuenta: una sola carta");
  // si se invierte la decisión no queda un ciclo
  declararDominio(raiz, { viejo: "nuevo.com", vigente: "viejo.com", quien: "victor" });
  assert.deepEqual([...equivalenciasDe({}, raiz)], [["nuevo.com", "viejo.com"]]);
  assert.equal(quitarDominio(raiz, "nuevo.com"), true); assert.equal(equivalenciasDe({}, raiz).size, 0);
  // lo que Recepción detecta se agrupa por pareja de dominios
  assert.deepEqual(parejasDeDominios([{ local: "rv", a: "rv@viejo.com", b: "rv@nuevo.com" }, { local: "ana", a: "ana@nuevo.com", b: "ana@viejo.com" }, { local: "x", a: "x@a.cr", b: "x@b.cr" }]).map(p => [p.dominios, p.buzones]),
    [[["nuevo.com", "viejo.com"], 2], [["a.cr", "b.cr"], 1]]);

  const db = new BaseDeDatos(":memory:");
  const pieza = (frente, para) => ({ frente, para, asunto: `${frente} ${para}`, html: "<p>x</p>", casos: 1, companias: ["Uno"], proveedores: ["Proveedor A"] });
  const c1 = db.abrirCorrida("comunicacion");
  db.registrarCorreos(c1, [pieza("afuera", "rv@viejo.com"), pieza("afuera", "rv@nuevo.com"), pieza("adentro", "rv@nuevo.com"), pieza("afuera", "sin-casos@nuevo.com")]);
  assert.equal(db.obsoletarCorreosDeDominio("Viejo.com"), 1);
  assert.deepEqual(db.correos({ estado: "borrador" }).map(c => c.para).sort(), ["rv@nuevo.com", "rv@nuevo.com", "sin-casos@nuevo.com"]);
  assert.deepEqual(db.correos({ estado: "borrador" })[0].proveedores, ["Proveedor A"], "cada correo guarda sus proveedores para filtrarlo (Error 50)");
  // la corrida siguiente: lo que ya no se redacta (y la carta «adentro» del formato anterior) deja de estar pendiente;
  // los temas internos son uno por causa y no se pisan entre sí
  const c2 = db.abrirCorrida("comunicacion");
  db.registrarCorreos(c2, [pieza("afuera", "rv@nuevo.com"), pieza("interno:periodo-fiscal", "oficina (interno)"), pieza("interno:cuenta-obsoleta", "oficina (interno)")]);
  assert.equal(db.obsoletarCorreosAnteriores(c2), 2, "la «adentro» vieja y el receptor que ya no tiene casos");
  assert.deepEqual(db.correos({ estado: "borrador" }).map(c => c.frente).sort(), ["afuera", "interno:cuenta-obsoleta", "interno:periodo-fiscal"]);
});
