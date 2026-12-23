// El servicio arranca de verdad (node src/servicio/index.js) con el Odoo simulado, responde y se apaga. Atrapa lo que las
// pruebas de módulos no ven: un import que falta en index.js, una variable mal leída al arrancar.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, cpSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");

async function arrancar(env) {
  const raiz = mkdtempSync(join(tmpdir(), "arranque-"));
  for (const d of ["src", "ui", "data", "plugin", "test/simulado"]) cpSync(join(RAIZ, d), join(raiz, d), { recursive: true });
  cpSync(join(RAIZ, "package.json"), join(raiz, "package.json"));
  mkdirSync(join(raiz, "reportes"), { recursive: true });
  writeFileSync(join(raiz, ".env"), "");
  const elegido = 40000 + Math.floor(Math.random() * 20000);
  const p = spawn(process.execPath, [join(raiz, "src", "servicio", "index.js")], { cwd: raiz, env: { ...process.env, PUERTO: String(elegido), SERVICIO_HOST: "127.0.0.1", ODOO_SIMULADO: "test/simulado/instancia.json", CORRIDA_DIARIA: "", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let salida = "";
  p.stdout.on("data", d => salida += d); p.stderr.on("data", d => salida += d);
  const puerto = await new Promise((ok, no) => {
    const t = setTimeout(() => no(new Error("no arrancó en 20 s:\n" + salida)), 20000);
    const mirar = () => { if (/Escucha en /.test(salida)) { clearTimeout(t); ok(elegido); } };
    p.stdout.on("data", mirar); p.on("exit", code => { clearTimeout(t); no(new Error(`se murió al arrancar (código ${code}):\n` + salida)); });
    mirar();
  });
  return { p, puerto, salida: () => salida, raiz };
}

test("node src/servicio/index.js arranca con el directorio, atiende /api/estado y la entrada de la firma, y se apaga limpio", async () => {
  const s = await arrancar({ FIRMA_NOMBRE: "Firma de Prueba", INQUILINOS: "iasima", IASIMA_NOMBRE: "IASIMA" });
  try {
    assert.ok(s.puerto > 0);
    const raiz = await fetch(`http://127.0.0.1:${s.puerto}/api/estado`);
    assert.equal(raiz.status, 401, "la raíz es la firma: pide entrar");
    const j = await raiz.json(); assert.equal(j.firma, true); assert.equal(j.inquilino.nombre, "Firma de Prueba");
    const amb = await fetch(`http://127.0.0.1:${s.puerto}/t/iasima/api/estado`);
    assert.equal(amb.status, 200, "sin usuarios ni token, en la propia PC el ambiente es abierto");
    assert.equal((await amb.json()).inquilino.id, "iasima");
    assert.match(s.salida(), /Oficina · servicio/);
    assert.ok(!/ReferenceError|TypeError|SyntaxError/.test(s.salida()), s.salida());
  } finally {
    s.p.kill("SIGTERM");
    await new Promise(ok => s.p.on("exit", ok));
  }
});
