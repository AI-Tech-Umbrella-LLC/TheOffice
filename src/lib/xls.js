// Lector de Excel antiguo (.xls, formato binario BIFF8 dentro de un contenedor OLE2), sin dependencias. Varios bancos
// todavía entregan el estado de cuenta así. Solo saca lo que hace falta para leer una tabla: por hoja, las celdas
// de texto, número, fecha y el resultado de las fórmulas. Sin formatos, gráficos ni macros (no se ejecuta nada).
//
// Todo es puro (Buffer → datos) y con límites, porque los archivos vienen de afuera.

export const LIMITES_XLS = { bytes: 40 * 1024 * 1024, celdas: 2_000_000, hojas: 60 };
const FIRMA = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
export const esXLS = buf => buf.length > 8 && buf.subarray(0, 8).equals(FIRMA);

// --- contenedor OLE2 (CFB): devuelve el flujo «Workbook» (o «Book») ---------------------------------------------
function flujoDelLibro(buf) {
  if (!esXLS(buf)) throw new Error("No es un Excel .xls.");
  const tamSector = 1 << buf.readUInt16LE(0x1e), tamMini = 1 << buf.readUInt16LE(0x20);
  const corteMini = buf.readUInt32LE(0x38), sector = n => buf.subarray((n + 1) * tamSector, (n + 2) * tamSector);
  const FIN = 0xfffffffe, LIBRE = 0xffffffff;
  // DIFAT: 109 entradas en el encabezado y, si hace falta, sectores encadenados
  const difat = [];
  for (let i = 0; i < 109; i++) { const v = buf.readUInt32LE(0x4c + i * 4); if (v !== LIBRE && v !== FIN) difat.push(v); }
  let sig = buf.readUInt32LE(0x44), vueltas = 0;
  while (sig !== FIN && sig !== LIBRE && vueltas++ < 4096) {
    const s = sector(sig);
    for (let i = 0; i < tamSector / 4 - 1; i++) { const v = s.readUInt32LE(i * 4); if (v !== LIBRE && v !== FIN) difat.push(v); }
    sig = s.readUInt32LE(tamSector - 4);
  }
  const fat = [];
  for (const n of difat) { const s = sector(n); for (let i = 0; i + 4 <= s.length; i += 4) fat.push(s.readUInt32LE(i)); }
  const cadena = (inicio, tabla) => { const out = []; let n = inicio, k = 0; while (n !== FIN && n !== LIBRE && n < tabla.length && k++ < tabla.length + 1) { out.push(n); n = tabla[n]; } return out; };
  const leerCadena = inicio => Buffer.concat(cadena(inicio, fat).map(sector));
  // directorio
  const dir = leerCadena(buf.readUInt32LE(0x30)), entradas = [];
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const largo = dir.readUInt16LE(o + 0x40);
    if (largo < 2 || largo > 64) continue;
    entradas.push({ nombre: dir.subarray(o, o + largo - 2).toString("utf16le"), tipo: dir[o + 0x42], inicio: dir.readUInt32LE(o + 0x74), tam: dir.readUInt32LE(o + 0x78) });
  }
  const raiz = entradas.find(e => e.tipo === 5), libro = entradas.find(e => e.tipo === 2 && /^(workbook|book)$/i.test(e.nombre));
  if (!libro) throw new Error("El .xls no trae un libro de Excel legible (puede estar protegido con contraseña o ser de una versión muy vieja).");
  if (libro.tam >= corteMini) return leerCadena(libro.inicio).subarray(0, libro.tam);
  // flujo pequeño: vive en el mini-flujo de la raíz, con su propia tabla
  const miniFat = []; const mf = leerCadena(buf.readUInt32LE(0x3c));
  for (let i = 0; i + 4 <= mf.length; i += 4) miniFat.push(mf.readUInt32LE(i));
  const mini = leerCadena(raiz.inicio);
  return Buffer.concat(cadena(libro.inicio, miniFat).map(n => mini.subarray(n * tamMini, (n + 1) * tamMini))).subarray(0, libro.tam);
}

// --- BIFF8 --------------------------------------------------------------------------------------------------
// Formatos de número que son fecha: los incorporados y los propios que tengan d, m o y fuera de comillas y corchetes.
const FECHA_INCORPORADA = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
export const esFormatoFecha = (id, texto) => FECHA_INCORPORADA.has(id) || (texto != null && /[dy]|m(?!\w*\])/i.test(String(texto).replace(/"[^"]*"|\[[^\]]*\]|\\./g, "").replace(/general/i, "")) && !/^[#0?.,\s%E+\-()_*"$¢]*$/i.test(String(texto)));
const dos = n => String(n).padStart(2, "0");
// Número de serie de Excel → «dd/mm/aaaa» (con hora si la trae).
export function fechaDeSerie(v, base1904 = false) {
  const dias = Math.floor(v) + (base1904 ? 1462 : 0);
  const d = new Date(Date.UTC(1899, 11, 30) + dias * 86400000);
  return `${dos(d.getUTCDate())}/${dos(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
}
const rk = v => { const entero = v & 2, cien = v & 1; let n; if (entero) n = v >> 2; else { const b = Buffer.alloc(8); b.writeUInt32LE(v & 0xfffffffc, 4); n = b.readDoubleLE(0); } return cien ? n / 100 : n; };

// Cadena Unicode de BIFF8 dentro de un solo registro (nombre de hoja, LABEL, FORMAT): largo de 1 o 2 bytes.
function cadena(d, o, bytesLargo) {
  const n = bytesLargo === 1 ? d[o] : d.readUInt16LE(o); o += bytesLargo;
  const f = d[o]; o += 1;
  let corridas = 0, ext = 0;
  if (f & 0x08) { corridas = d.readUInt16LE(o); o += 2; }
  if (f & 0x04) { ext = d.readUInt32LE(o); o += 4; }
  const ancho = f & 0x01 ? 2 : 1, fin = Math.min(d.length, o + n * ancho);
  const texto = ancho === 2 ? d.subarray(o, fin).toString("utf16le") : d.subarray(o, fin).toString("latin1");
  return { texto, fin: fin + corridas * 4 + ext };
}

// Tabla de cadenas compartidas: puede seguir en registros CONTINUE; cuando el texto de una cadena se parte entre
// dos registros, el siguiente empieza con un byte que dice de nuevo si viene en 1 o 2 bytes por carácter.
function cadenasCompartidas(trozos) {
  let t = 0, o = 8;                                   // salta los dos contadores del registro SST
  const total = trozos[0].length >= 8 ? trozos[0].readUInt32LE(4) : 0, out = [];
  const queda = () => trozos[t].length - o;
  const avanzar = () => { while (t < trozos.length && o >= trozos[t].length) { t++; o = 0; } return t < trozos.length; };
  const leer = n => {                                 // n bytes de estructura, que pueden cruzar registros sin byte extra
    const partes = []; let falta = n;
    while (falta > 0 && avanzar()) { const k = Math.min(falta, queda()); partes.push(trozos[t].subarray(o, o + k)); o += k; falta -= k; }
    return Buffer.concat(partes);
  };
  for (let i = 0; i < total && avanzar(); i++) {
    const cab = leer(3); if (cab.length < 3) break;
    let n = cab.readUInt16LE(0), f = cab[2], corridas = 0, ext = 0, texto = "";
    if (f & 0x08) corridas = leer(2).readUInt16LE(0);
    if (f & 0x04) ext = leer(4).readUInt32LE(0);
    let ancho = f & 0x01 ? 2 : 1;
    while (n > 0) {
      if (o >= trozos[t].length) {                    // el texto sigue en el registro siguiente: su primer byte repite el ancho
        if (++t >= trozos.length) break;
        ancho = trozos[t][0] & 0x01 ? 2 : 1; o = 1;
      }
      const caben = Math.min(n, Math.floor(queda() / ancho));
      if (caben <= 0) { o = trozos[t].length; continue; }
      const b = trozos[t].subarray(o, o + caben * ancho);
      texto += ancho === 2 ? b.toString("utf16le") : b.toString("latin1");
      o += caben * ancho; n -= caben;
    }
    leer(corridas * 4 + ext);
    out.push(texto);
  }
  return out;
}

// Un .xls → [{ nombre, filas }]. Las fechas salen como texto «dd/mm/aaaa»; los números, como number.
export function leerLibroXLS(buf, { limites = LIMITES_XLS } = {}) {
  if (buf.length > limites.bytes) throw new Error("El .xls es demasiado grande.");
  const wb = flujoDelLibro(buf);
  const registros = function* (desde) { let o = desde; while (o + 4 <= wb.length) { const id = wb.readUInt16LE(o), n = wb.readUInt16LE(o + 2); yield { id, d: wb.subarray(o + 4, o + 4 + n), pos: o }; o += 4 + n; } };
  // --- globales: hojas, formatos, estilos y cadenas compartidas
  const hojas = [], formatos = new Map(), xfs = []; let sst = null, base1904 = false, enSst = false, cifrado = false;
  for (const r of registros(0)) {
    if (r.id !== 0x003c) enSst = false;
    if (r.id === 0x002f) cifrado = true;
    else if (r.id === 0x0022) base1904 = r.d.length >= 2 && r.d.readUInt16LE(0) === 1;
    else if (r.id === 0x041e && r.d.length > 4) formatos.set(r.d.readUInt16LE(0), cadena(r.d, 2, 2).texto);
    else if (r.id === 0x00e0 && r.d.length >= 4) xfs.push(r.d.readUInt16LE(2));
    else if (r.id === 0x0085 && r.d.length > 7) hojas.push({ pos: r.d.readUInt32LE(0), tipo: r.d[5], nombre: cadena(r.d, 6, 1).texto });
    else if (r.id === 0x00fc) { sst = [r.d]; enSst = true; }
    else if (r.id === 0x003c && enSst) sst.push(r.d);
    else if (r.id === 0x000a) break;
  }
  if (cifrado) throw new Error("El .xls está protegido con contraseña: ábralo en Excel y guárdelo sin contraseña.");
  const compartidas = sst ? cadenasCompartidas(sst) : [];
  const esFecha = xf => { const id = xfs[xf]; return id != null && esFormatoFecha(id, formatos.get(id)); };
  const numero = (v, xf) => (esFecha(xf) && v > 59 && v < 80000 ? fechaDeSerie(v, base1904) : v);
  // --- cada hoja
  const out = []; let celdas = 0;
  for (const h of hojas.slice(0, limites.hojas)) {
    if (h.tipo !== 0) continue;                       // solo hojas de cálculo (no gráficos ni macros)
    const filas = []; let formulaTexto = null;
    const poner = (f, c, v) => { if (f > 1_048_576 || c > 16_384) return; if (++celdas > limites.celdas) throw new Error("El .xls tiene demasiadas celdas."); (filas[f] = filas[f] || [])[c] = v; };
    let primero = true;
    for (const { id, d } of registros(h.pos)) {
      if (primero) { primero = false; if (id !== 0x0809) break; continue; }
      if (id === 0x000a) break;
      if (id === 0x00fd && d.length >= 10) poner(d.readUInt16LE(0), d.readUInt16LE(2), compartidas[d.readUInt32LE(6)] ?? "");
      else if (id === 0x0203 && d.length >= 14) poner(d.readUInt16LE(0), d.readUInt16LE(2), numero(d.readDoubleLE(6), d.readUInt16LE(4)));
      else if (id === 0x027e && d.length >= 10) poner(d.readUInt16LE(0), d.readUInt16LE(2), numero(rk(d.readInt32LE(6)), d.readUInt16LE(4)));
      else if (id === 0x00bd && d.length >= 6) { const f = d.readUInt16LE(0); let c = d.readUInt16LE(2); for (let o = 4; o + 6 <= d.length - 2; o += 6) poner(f, c++, numero(rk(d.readInt32LE(o + 2)), d.readUInt16LE(o))); }
      else if ((id === 0x0204 || id === 0x00d6) && d.length > 8) poner(d.readUInt16LE(0), d.readUInt16LE(2), cadena(d, 6, 2).texto);
      else if (id === 0x0205 && d.length >= 8) poner(d.readUInt16LE(0), d.readUInt16LE(2), d[7] ? "" : d[6] ? "VERDADERO" : "FALSO");
      else if (id === 0x0006 && d.length >= 14) {
        const f = d.readUInt16LE(0), c = d.readUInt16LE(2), xf = d.readUInt16LE(4);
        if (d.readUInt16LE(12) === 0xffff) { if (d[6] === 0) formulaTexto = { f, c }; else if (d[6] === 1) poner(f, c, d[8] ? "VERDADERO" : "FALSO"); else poner(f, c, ""); }
        else poner(f, c, numero(d.readDoubleLE(6), xf));
      }
      else if (id === 0x0207 && formulaTexto && d.length > 2) { poner(formulaTexto.f, formulaTexto.c, cadena(d, 0, 2).texto); formulaTexto = null; }
    }
    out.push({ nombre: h.nombre, filas: Array.from(filas, f => Array.from(f || [], x => x ?? "")) });
  }
  return out;
}
