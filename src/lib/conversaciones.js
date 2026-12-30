// Conversaciones con el Director: el tema (o cliente) que se propone solo para agruparlas (Error 66 del log del
// 30-dic). Determinista: si la primera pregunta nombra a UNA compañía, ese es el tema; si calzan varias o ninguna
// no se adivina y queda sin tema hasta que la persona lo ponga.
const sinTildes = t => String(t ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const FORMA = /\b(s\.?\s?a\.?|s\.?\s?r\.?\s?l\.?|ltda\.?|limitada|sociedad anonima|sociedad de responsabilidad limitada|s\.?\s?c\.?|inc\.?|corp\.?|llc|e\.?\s?i\.?\s?r\.?\s?l\.?)\b/g;
// Palabras que llevan muchas razones sociales: solas no identifican a nadie.
const GENERICAS = new Set(["grupo", "inversiones", "inversion", "servicios", "servicio", "comercial", "comercializadora", "corporacion", "compania", "empresa", "empresas", "soluciones", "consultores", "consultoria", "asociados", "internacional", "nacional", "costa", "rica", "centro", "desarrollos", "desarrollo", "propiedades", "inmobiliaria", "distribuidora", "holding", "global", "hotel", "banco", "casa", "finca", "taller", "tienda", "clinica", "restaurante", "transportes", "constructora", "agencia", "asociacion", "fundacion", "bufete", "farmacia", "super", "auto", "autos", "club", "cuentas", "cierre", "buzon", "factura", "facturas", "del", "de", "la", "las", "los", "el", "y", "sur", "norte", "este", "oeste"]);
const palabras = t => sinTildes(t).replace(FORMA, " ").replace(/[^a-z0-9ñ ]+/g, " ").split(/\s+/).filter(Boolean);

export function temaDe(texto, companias = []) {
  const dichas = new Set(palabras(texto));
  if (!dichas.size) return null;
  const frase = ` ${[...palabras(texto)].join(" ")} `, calzan = [];
  for (const c of companias || []) {
    const nombre = c?.name || c?.nombre; if (!nombre) continue;
    const ps = palabras(nombre), propias = ps.filter(p => p.length >= 4 && !GENERICAS.has(p));
    // Cuenta si se dijo la primera palabra propia del nombre (la que lo distingue); el peso es cuánto del nombre se dijo.
    if (!propias.length || !dichas.has(propias[0])) continue;
    calzan.push({ nombre, peso: ps.filter(p => dichas.has(p)).length + (frase.includes(` ${ps.join(" ")} `) ? 100 : 0) });
  }
  if (!calzan.length) return null;
  calzan.sort((a, b) => b.peso - a.peso);
  return calzan.length === 1 || calzan[0].peso > calzan[1].peso ? calzan[0].nombre : null;   // empate: no se adivina
}
