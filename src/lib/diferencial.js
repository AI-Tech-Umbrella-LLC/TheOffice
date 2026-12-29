// Cuentas de diferencial cambiario «como las tienen los demás clientes» (Error 46 del log del 27-dic).
//
// Una compañía con saldos en dólares y sin cuentas de ganancia o pérdida cambiaria configuradas dejaba el
// asiento con la contrapartida «por definir» y nada más. Aquí se mira qué cuenta usa la mayoría de los
// clientes que sí la tienen (código, nombre y tipo) para sugerir esa misma: si la compañía ya la tiene en
// su plan se usa con un clic; si no, se crea desde la misma ventana (con el permiso de escribir cuentas).
import { canon } from "../catalogo.js";

const idDe = v => (Array.isArray(v) ? v[0] : v);
const masComun = mapa => [...mapa.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

// companias: res.company con income_/expense_currency_exchange_account_id y currency_exchange_journal_id.
// cuentas: Map id → { codigo, nombre, tipo } de esas cuentas (el código leído en su compañía).
export function estandarDiferencial(companias, cuentas) {
  const moda = campo => {
    const porCodigo = new Map();
    let con = 0;
    for (const c of companias) {
      const k = cuentas.get(idDe(c[campo]));
      if (!k || !k.codigo) continue;
      con++;
      const llave = canon(k.codigo);
      const x = porCodigo.get(llave) || { codigos: new Map(), nombres: new Map(), tipos: new Map(), n: 0 };
      x.n++;
      x.codigos.set(String(k.codigo), (x.codigos.get(String(k.codigo)) || 0) + 1);
      if (k.nombre) x.nombres.set(String(k.nombre), (x.nombres.get(String(k.nombre)) || 0) + 1);
      if (k.tipo) x.tipos.set(k.tipo, (x.tipos.get(k.tipo) || 0) + 1);
      porCodigo.set(llave, x);
    }
    const mejor = [...porCodigo.values()].sort((a, b) => b.n - a.n)[0];
    // con un solo cliente de referencia no hay «estructura de los demás»: hacen falta al menos dos que coincidan
    if (!mejor || mejor.n < 2) return null;
    return { codigo: masComun(mejor.codigos), nombre: masComun(mejor.nombres), tipoCuenta: masComun(mejor.tipos), usadaPor: mejor.n, de: con };
  };
  const diarios = new Map();
  for (const c of companias) { const d = c.currency_exchange_journal_id; if (Array.isArray(d) && d[1]) diarios.set(String(d[1]), (diarios.get(String(d[1])) || 0) + 1); }
  return { ganancia: moda("income_currency_exchange_account_id"), perdida: moda("expense_currency_exchange_account_id"), diario: masComun(diarios) };
}

// La sugerencia para una compañía: la cuenta estándar y, si ya existe en su plan (mismo código), cuál es.
export function sugerenciaPara(estandar, plan) {
  if (!estandar) return null;
  const propia = (plan || []).find(c => !c.deprecated && c.code && canon(c.code) === canon(estandar.codigo)) || null;
  return { codigo: estandar.codigo, nombre: estandar.nombre, tipoCuenta: estandar.tipoCuenta, usadaPor: estandar.usadaPor, de: estandar.de,
    existe: propia ? { id: propia.id, codigo: propia.code, nombre: propia.name } : null };
}

export const textoSugerencia = s => !s ? "" : s.existe
  ? `Sugerida: ${s.existe.codigo} «${s.existe.nombre}», que ya está en el plan de esta compañía (${s.usadaPor} de ${s.de} clientes usan ese código para esto).`
  : `Sugerida: crear ${s.codigo} «${s.nombre}», como la tienen ${s.usadaPor} de ${s.de} clientes; no existe todavía en el plan de esta compañía.`;
