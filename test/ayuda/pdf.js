// PDF mínimo para las pruebas, sin dependencias: texto en Helvetica puesto en coordenadas dadas. Sirve para armar
// estados de cuenta sintéticos (ningún dato real) y pasarlos por el convertidor de punta a punta.
// paginas: [[ [y, [x, "texto"], [x, "texto"], …], … ], …]   (y crece hacia arriba, como en el PDF)
const aWinAnsi = s => Buffer.from(String(s).replace(/—/g, "-"), "latin1");
const escapar = b => { const out = []; for (const c of b) { if (c === 0x28 || c === 0x29 || c === 0x5c) out.push(0x5c); out.push(c); } return Buffer.from(out); };

export function pdfDeLineas(paginas, { tam = 9 } = {}) {
  const objetos = [];                                   // cada uno: Buffer del cuerpo
  const agregar = b => { objetos.push(Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1")); return objetos.length; };
  const fuente = agregar("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const idPaginas = objetos.length + 1 + paginas.length * 2;   // el árbol de páginas va al final
  const hijos = [];
  for (const lineas of paginas) {
    const partes = [Buffer.from(`BT /F1 ${tam} Tf\n`, "latin1")];
    for (const [y, ...trozos] of lineas) for (const [x, t] of trozos) partes.push(Buffer.from(`1 0 0 1 ${x} ${y} Tm (`, "latin1"), escapar(aWinAnsi(t)), Buffer.from(") Tj\n", "latin1"));
    partes.push(Buffer.from("ET", "latin1"));
    const flujo = Buffer.concat(partes);
    const contenido = agregar(Buffer.concat([Buffer.from(`<< /Length ${flujo.length} >>\nstream\n`, "latin1"), flujo, Buffer.from("\nendstream", "latin1")]));
    hijos.push(agregar(`<< /Type /Page /Parent ${idPaginas} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fuente} 0 R >> >> /Contents ${contenido} 0 R >>`));
  }
  agregar(`<< /Type /Pages /Kids [${hijos.map(h => `${h} 0 R`).join(" ")}] /Count ${hijos.length} >>`);
  const catalogo = agregar(`<< /Type /Catalog /Pages ${idPaginas} 0 R >>`);
  const trozos = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")], pos = [];
  let largo = trozos[0].length;
  objetos.forEach((o, i) => { pos.push(largo); const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), o, Buffer.from("\nendobj\n", "latin1")]); trozos.push(b); largo += b.length; });
  const xref = `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n${pos.map(p => `${String(p).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objetos.length + 1} /Root ${catalogo} 0 R >>\nstartxref\n${largo}\n%%EOF\n`;
  trozos.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(trozos);
}
