// Escribe un libro .xlsx sin dependencias (OOXML mínimo): varias hojas, números, textos, fórmulas con su valor
// calculado en caché (Excel y LibreOffice recalculan al abrir: fullCalcOnLoad), anchos de columna, paneles
// congelados y unos pocos estilos (título, encabezado, negrita, monto, porcentaje, texto largo).
import { crearZip } from "./zip.js";

const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const col = n => { let s = ""; n = Number(n); while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
export const ref = (fila, columna) => `${col(columna)}${fila}`;
export const hojaRef = nombre => `'${String(nombre).replace(/'/g, "''")}'`;

// 10 fecha (dd/mm/aaaa sobre el número de serie), 11 monto con dos decimales.
// Estilos (índice en cellXfs): 0 normal, 1 título, 2 encabezado, 3 negrita, 4 monto, 5 monto negrita, 6 porcentaje, 7 texto ajustado, 8 gris, 9 monto con borde superior (total)
const ESTILOS = { normal: 0, titulo: 1, encabezado: 2, negrita: 3, monto: 4, montoNegrita: 5, pct: 6, texto: 7, sub: 8, total: 9, fecha: 10, monto2: 11 };
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="4"><numFmt numFmtId="164" formatCode="#,##0;(#,##0);&quot;-&quot;"/><numFmt numFmtId="165" formatCode="0.00%"/><numFmt numFmtId="166" formatCode="dd/mm/yyyy"/><numFmt numFmtId="167" formatCode="#,##0.00"/></numFmts>
<fonts count="4"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="14"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font><font><sz val="9"/><color rgb="FF666666"/><name val="Arial"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF4"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"/><bottom style="double"/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="12">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="2" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="2" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/>
<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function celdaXML(fila, columna, c) {
  if (c == null || c === "") return "";
  const r = ref(fila, columna);
  const o = typeof c === "object" && !Array.isArray(c) ? c : { v: c };
  const s = o.estilo ? ESTILOS[o.estilo] ?? 0 : (typeof o.v === "number" && !o.f ? 0 : 0);
  const st = s ? ` s="${s}"` : "";
  if (o.f) { const v = typeof o.v === "number" && Number.isFinite(o.v) ? `<v>${o.v}</v>` : typeof o.v === "string" && o.v !== "" ? `<v>${esc(o.v)}</v>` : ""; return `<c r="${r}"${st}${typeof o.v === "string" && o.v !== "" ? ' t="str"' : ""}><f>${esc(o.f)}</f>${v}</c>`; }
  if (typeof o.v === "number") return Number.isFinite(o.v) ? `<c r="${r}"${st}><v>${o.v}</v></c>` : "";
  if (typeof o.v === "boolean") return `<c r="${r}"${st} t="b"><v>${o.v ? 1 : 0}</v></c>`;
  return `<c r="${r}"${st} t="inlineStr"><is><t xml:space="preserve">${esc(o.v)}</t></is></c>`;
}

function hojaXML(h) {
  const anchos = (h.columnas || []).map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
  const filas = (h.filas || []).map((f, i) => {
    const celdas = (f || []).map((c, j) => celdaXML(i + 1, j + 1, c)).join("");
    const alto = h.altos && h.altos[i] ? ` ht="${h.altos[i]}" customHeight="1"` : "";
    return `<row r="${i + 1}"${alto}>${celdas}</row>`;
  }).join("");
  const congelar = h.congelar ? `<sheetViews><sheetView workbookViewId="0"${h.activa ? ' tabSelected="1"' : ""}><pane ySplit="${Number(h.congelar) - 1}" topLeftCell="A${h.congelar}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` : `<sheetViews><sheetView workbookViewId="0"${h.activa ? ' tabSelected="1"' : ""} showGridLines="${h.sinCuadricula ? 0 : 1}"/></sheetViews>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${congelar}<sheetFormatPr defaultRowHeight="13"/>${anchos ? `<cols>${anchos}</cols>` : ""}<sheetData>${filas}</sheetData><pageSetup orientation="portrait" paperSize="9" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

const nombreHoja = n => String(n).replace(/[\\/?*[\]:]/g, " ").slice(0, 31);

// hojas: [{ nombre, columnas: [ancho,…], filas: [[celda,…],…], congelar: n (fila), altos: {idx: alto} }]
// celda: número | texto | { v, estilo } | { f: "fórmula", v: valorCalculado, estilo }
export function crearXLSX(hojas, { titulo = "Libro", autor = "Oficina (TheOffice)" } = {}) {
  const archivos = {};
  const nombres = hojas.map(h => nombreHoja(h.nombre));
  archivos["[Content_Types].xml"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${hojas.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`;
  archivos["_rels/.rels"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>`;
  const ahora = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  archivos["docProps/core.xml"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(titulo)}</dc:title><dc:creator>${esc(autor)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${ahora}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${ahora}</dcterms:modified></cp:coreProperties>`;
  archivos["docProps/app.xml"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Oficina</Application></Properties>`;
  archivos["xl/workbook.xml"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView xWindow="0" yWindow="0" windowWidth="20000" windowHeight="12000"/></bookViews><sheets>${nombres.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;
  archivos["xl/_rels/workbook.xml.rels"] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${hojas.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${hojas.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  archivos["xl/styles.xml"] = STYLES;
  hojas.forEach((h, i) => { archivos[`xl/worksheets/sheet${i + 1}.xml`] = hojaXML({ ...h, activa: i === 0 }); });
  return crearZip(archivos);
}
