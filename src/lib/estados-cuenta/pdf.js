// Texto de un PDF con su posición, para los parsers de estados de cuenta. Usa pdf.js (pdfjs-dist) en el servidor:
// solo se extrae el texto, no se dibuja nada ni se ejecuta código del PDF (isEvalSupported apagado).
import { expandItems } from "./parsers.js";

let pdfjs = null;
async function cargar() {
  if (!pdfjs) pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return pdfjs;
}

export const LIMITES_PDF = { bytes: 40 * 1024 * 1024, paginas: 600 };

// Buffer → { paginas, crudos (items por página, como los da pdf.js), pageItems (partidos por palabra), plainText, tieneTexto }
export async function leerPDF(buf, { limites = LIMITES_PDF } = {}) {
  if (buf.length > limites.bytes) throw new Error("El PDF es demasiado grande.");
  const { getDocument } = await cargar();
  let pdf;
  try {
    pdf = await getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  } catch (e) {
    if (/password/i.test(e?.name || "") || /password/i.test(e?.message || "")) throw new Error("El PDF está protegido con contraseña: pida al cliente el estado sin contraseña o ábralo y guárdelo de nuevo sin ella.");
    throw new Error("No se pudo leer el PDF (archivo dañado o no es un PDF).");
  }
  try {
    if (pdf.numPages > limites.paginas) throw new Error(`El PDF tiene ${pdf.numPages} páginas; el máximo es ${limites.paginas}.`);
    const crudos = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const pagina = await pdf.getPage(i);
      const tc = await pagina.getTextContent();
      crudos.push(tc.items.filter(it => typeof it.str === "string").map(it => ({ str: it.str, transform: it.transform, width: it.width })));
      pagina.cleanup();
    }
    const pageItems = crudos.map(expandItems);
    const plainText = pageItems.map(items => items.map(it => it.str).join(" ")).join("\n");
    return { paginas: pdf.numPages, crudos, pageItems, plainText, tieneTexto: plainText.replace(/\s/g, "").length > 80 };
  } finally { await pdf.destroy().catch(() => {}); }
}

// Líneas de texto ordenadas por altura y luego de izquierda a derecha (lo que usa el parser de Promerica).
export function lineasOrdenadas(crudos) {
  const lineas = [];
  for (const pagina of crudos) {
    const items = pagina.slice().sort((a, b) => (Math.abs(a.transform[5] - b.transform[5]) > 2 ? b.transform[5] - a.transform[5] : a.transform[4] - b.transform[4]));
    let actual = "", yPrevia = null;
    for (const it of items) {
      const y = Math.round(it.transform[5]);
      if (yPrevia !== null && Math.abs(y - yPrevia) > 5) { if (actual.trim()) lineas.push(actual.trim()); actual = it.str; }
      else actual = actual ? actual + " " + it.str : it.str;
      yPrevia = y;
    }
    if (actual.trim()) lineas.push(actual.trim());
  }
  return lineas;
}
