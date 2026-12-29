// Cambio de dominio de los receptores (Error 58 del log del 27-dic): el mismo buzón en dos dominios es UNA cuenta y se le
// escribe solo al dominio vigente. Las equivalencias salen de dos lados y se suman:
//   · RECEPTORES_DOMINIOS=viejo.com=nuevo.com  (variable del ambiente; lo que ya había), y
//   · data/dominios.json del ambiente, que se llena desde la pestaña Correos cuando una persona confirma un cambio de
//     dominio que Recepción detectó (la misma casilla en dos dominios para las mismas compañías).
// Los dominios de los clientes no van en el código ni en las pruebas: viven en la configuración de cada ambiente.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { dominiosEquivalentes } from "./correo.js";

const RE_DOMINIO = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const limpio = d => String(d || "").trim().toLowerCase().replace(/^@/, "");
const archivo = raiz => join(raiz, "data", "dominios.json");

export function dominiosDeclarados(raiz) {
  try { const j = raiz && existsSync(archivo(raiz)) ? JSON.parse(readFileSync(archivo(raiz), "utf8")) : {}; return j && typeof j === "object" && j.equivalencias ? j.equivalencias : {}; }
  catch { return {}; }
}
// Map dominio viejo → dominio vigente, sumando la variable y lo declarado en la Oficina; las cadenas se siguen (a→b, b→c ⇒ a→c).
export function equivalenciasDe(cfg = {}, raiz = null) {
  const m = dominiosEquivalentes(cfg.RECEPTORES_DOMINIOS);
  for (const [viejo, x] of Object.entries(dominiosDeclarados(raiz))) { const v = limpio(viejo), n = limpio(x && x.vigente); if (v && n && v !== n) m.set(v, n); }
  for (const [v, n] of m) { let fin = n, pasos = 0; while (m.has(fin) && pasos++ < 8) fin = m.get(fin); if (fin === v) m.delete(v); else m.set(v, fin); }
  return m;
}
export function declararDominio(raiz, { viejo, vigente, quien }) {
  const v = limpio(viejo), n = limpio(vigente);
  if (!RE_DOMINIO.test(v) || !RE_DOMINIO.test(n)) return { error: "Dominio inválido: escriba solo el dominio, como empresa.com." };
  if (v === n) return { error: "Los dos dominios son el mismo." };
  const actuales = dominiosDeclarados(raiz);
  if (limpio(actuales[n]?.vigente) === v) delete actuales[n];          // se invirtió la decisión: no puede quedar un ciclo
  actuales[v] = { vigente: n, quien: quien || null, fecha: new Date().toISOString().slice(0, 10) };
  mkdirSync(join(raiz, "data"), { recursive: true });
  writeFileSync(archivo(raiz), JSON.stringify({ equivalencias: actuales }, null, 2) + "\n");
  return { ok: true, viejo: v, vigente: n };
}
export function quitarDominio(raiz, viejo) {
  const actuales = dominiosDeclarados(raiz), v = limpio(viejo);
  if (!actuales[v]) return false;
  delete actuales[v];
  writeFileSync(archivo(raiz), JSON.stringify({ equivalencias: actuales }, null, 2) + "\n");
  return true;
}
// Los pares «misma casilla en dos dominios» que detectó Recepción, agrupados por pareja de dominios.
export function parejasDeDominios(sospechosos = []) {
  const g = new Map();
  for (const s of sospechosos) {
    const a = String(s.a).split("@")[1], b = String(s.b).split("@")[1];
    if (!a || !b) continue;
    const [x, y] = [a, b].sort(), k = `${x}|${y}`;
    const p = g.get(k) || { dominios: [x, y], buzones: 0, ejemplos: [] };
    p.buzones++; if (p.ejemplos.length < 3) p.ejemplos.push(s.local);
    g.set(k, p);
  }
  return [...g.values()].sort((a, b) => b.buzones - a.buzones);
}
