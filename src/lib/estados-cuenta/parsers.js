// Parsers de estados de cuenta por banco. Vienen del «Convertidor Universal de Estados de Cuenta a Excel» que la
// firma usa en el navegador (12 bancos: BAC, Promerica, BNCR, Davivienda, Davibank, BCT, Lafise, Improsa, BCR,
// Banco Popular, Cathay y Scotiabank). El código de cada parser es el del convertidor, sin retocar su lógica, para que
// un estado que ya se convertía bien siga saliendo igual; lo que cambia está marcado:
//   · corre en el servidor: sin SheetJS ni DOMParser (las hojas llegan como filas, la tabla HTML se lee aparte);
//   · correcciones: Davibank con cualquier IBAN, Promerica sin botar movimientos, montos de Excel en texto, años
//     supuestos con aviso, Davivienda avisa si quita movimientos idénticos, fecha de serie de Excel sin correrse;
//   · cada fila trae además su «saldo» cuando el estado lo muestra, para revisar que el estado cuadra.
// Las páginas de un PDF son listas de items {str, transform:[a,b,c,d,x,y], width}, como los entrega pdf.js.
// Convención de salida (la del archivo que importa Odoo): debe = entra al banco, haber = sale del banco.
/* eslint-disable */

// Avisos de la conversión en curso (los parsers son síncronos: se vacía antes de cada uno).
let AVISOS = [], YA = new Set();
export function reiniciarAvisos() { AVISOS = []; YA = new Set(); }
export function avisos() { return AVISOS.slice(); }
function avisar(t) { AVISOS.push(t); }
function avisarUnaVez(k, t) { if (!YA.has(k)) { YA.add(k); AVISOS.push(t); } }

// Una hoja ya viene como filas (arreglo de arreglos); las celdas vacías, como ''.
function hojaAFilas(ws) { return (ws || []).map(f => Array.from(f || [], c => (c === null || c === undefined ? '' : c))); }

// Monto de una celda de Excel: número tal cual; texto en formato «1,234.56» o «1.234,56» (el original usaba
// parseFloat, que en «1,234.56» se queda con 1).
function numFlex(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? v : null;
  const t = String(v).replace(/[¢$\s]/g, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t) || /^-?\d+,\d{1,2}$/.test(t)) return numLatin(t);
  const n = numUS(t);
  return n;
}

// Tabla(s) de un HTML como filas de celdas (lo que antes hacía DOMParser). Los bancos que exportan «Excel» en HTML
// usan tablas simples: basta con tr / td / th, sin anidar.
const ENTIDAD = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ', Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ', uuml: 'ü', cent: '¢' };
export function tablaHtmlAFilas(html) {
  const limpio = c => c.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTIDAD[e] ?? m)))
    .replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  const filas = [];
  for (const tr of String(html || '').replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '').matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/table|$)/gi)) {
    const celdas = [...tr[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr|$)/gi)].map(c => limpio(c[1].replace(/<\/t[dh]>[\s\S]*$/i, '')));
    if (celdas.length) filas.push(celdas);
  }
  return filas;
}

// ==================== UTILIDADES NUMÉRICAS / FECHA ====================
function numUS(str) {
  if (str === undefined || str === null || str === '') return null;
  const clean = String(str).replace(/[¢$\s]/g, '').replace(/,/g, '');
  const v = parseFloat(clean);
  return isNaN(v) ? null : v;
}
function numLatin(str) {
  if (str === undefined || str === null || str === '') return null;
  const clean = String(str).replace(/[¢$\s]/g, '').replace(/\./g, '').replace(',', '.');
  const v = parseFloat(clean);
  return isNaN(v) ? null : v;
}
function ddmmyyyyToDate(str) {
  const p = String(str).split('/').map(Number);
  if (p.length !== 3) return null;
  return new Date(p[2], p[1] - 1, p[0]);
}
const MESES_ES = { ENE:1, FEB:2, MAR:3, ABR:4, MAY:5, JUN:6, JUL:7, AGO:8, SEP:9, SET:9, OCT:10, NOV:11, DIC:12 };
function mesddToDate(mesddStr, corteYear, corteMonth) {
  // "ABR/01" -> Date, infiriendo año a partir del mes de corte
  const m = String(mesddStr).match(/^([A-Za-zÑñ]{3})\/(\d{2})$/);
  if (!m) return null;
  const mes = MESES_ES[m[1].toUpperCase()];
  const dia = parseInt(m[2], 10);
  if (!mes) return null;
  let year = corteYear;
  if (corteMonth && mes > corteMonth) year = corteYear - 1;
  return new Date(year, mes - 1, dia);
}

// ==================== INFRAESTRUCTURA POSICIONAL COMÚN (PDF.js e items de OCR) ====================
// Todas las páginas se representan como listas de "items" {str, transform:[a,b,c,d,x,y], width}
// tanto si vienen de PDF.js (texto real) como de OCR (Tesseract) sobre una imagen renderizada.
// Esto permite reutilizar la misma lógica de agrupamiento por línea (groupByY) y de columnas (X)
// sin importar si el PDF tenía texto seleccionable o no.

function expandItems(rawItems) {
  const out = [];
  for (const item of rawItems) {
    const words = item.str.split(/\s+/).filter(w => w.length > 0);
    if (words.length <= 1) { out.push(item); continue; }
    const totalLen = (item.str || '').replace(/\s+$/, '').length;
    const totalW = item.width || 0;
    let curX = item.transform[4];
    for (const word of words) {
      const ww = totalLen > 0 ? (word.length / totalLen) * totalW : 0;
      out.push({ str: word, transform: [item.transform[0], item.transform[1], item.transform[2], item.transform[3], curX, item.transform[5]], width: ww });
      curX += ww + (totalW > 0 ? totalW / Math.max(totalLen, 1) : 6);
    }
  }
  return out;
}
function groupByY(items, tol) {
  tol = tol || 3;
  const groups = [];
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const y = item.transform[5];
    let found = groups.find(g => Math.abs(g.y - y) <= tol);
    if (found) found.items.push(item); else groups.push({ y, items: [item] });
  }
  for (const g of groups) g.items.sort((a, b) => a.transform[4] - b.transform[4]);
  groups.sort((a, b) => b.y - a.y);
  return groups;
}
function isNumberTok(t) {
  const c = t.replace(/,/g, '');
  return c.length > 0 && !isNaN(parseFloat(c)) && isFinite(Number(c));
}

// ==================== DETECCIÓN DE BANCO ====================
function detectBank(text, soloFuertes) {
  const t = (text || '').toUpperCase();
  if (t.includes('BANCO PROMERICA')) return 'promerica';
  if (t.includes('BANCO BAC') || t.includes('BAC SAN JOS') || t.includes('BACCREDOMATIC')) return 'bac';
  if (t.includes('BNCR.FI.CR') || t.includes('BNCRCRSJ')) return 'bncr';
  if (t.includes('BANCO BCT') || t.includes('GRUPO FINANCIERO BCT')) return 'bct';
  if (t.includes('BANCO DAVIVIENDA')) return 'davivienda';
  if (t.includes('DAVIBANK')) return 'davibank';
  if (t.includes('BANCO LAFISE') || t.includes('LAFISE COSTA RICA')) return 'lafise';
  if (t.includes('BANCO IMPROSA') || t.includes('GRUPO IMPROSA')) return 'improsa';
  if (t.includes('BANCO DE COSTA RICA') || t.includes('BCRESTADOSDECUENTA') || t.includes('BCR\\BCRCOMERCIAL') || t.includes('IMPRESO POR: BCR') || t.includes('MOVIMIENTOS POR RANGO DE FECHAS')) return 'bcr';
  if (t.includes('CUENTA CORRIENTE POPULAR') || t.includes('BANCO POPULAR')) return 'popular';
  // Sub-formato nuevo de Banco Popular ("Cuenta Corriente Empresarial"): el PDF NO contiene el texto "BANCO
  // POPULAR" ni "CUENTA CORRIENTE POPULAR" en ningún lado (el nombre del banco solo aparece como logo/imagen),
  // así que se detecta por la combinación específica de encabezados de columna de este reporte, que no coincide
  // con ningún otro banco soportado: "Fecha Transacción" + "Fecha Aplicación" + "Créditos/Débitos" (columna única).
  if ((t.includes('FECHA TRANSACCIÓN') || t.includes('FECHA TRANSACCION')) && (t.includes('FECHA APLICACIÓN') || t.includes('FECHA APLICACION')) && (t.includes('CRÉDITOS/DÉBITOS') || t.includes('CREDITOS/DEBITOS'))) return 'popular';
  if (t.includes('BANCO CATHAY DE COSTA RICA')) return 'cathay';
  // Ancla específica para Davibank en formato Excel ("ESTADO DE MOVIMIENTO" con bloque "DATOS GENERALES" /
  // "Nº DE CUENTA" / "TIPO DE CUENTA" / "MONEDA"): debe evaluarse ANTES que la genérica de Scotiabank de abajo,
  // porque este formato también contiene literalmente "DATOS GENERALES" y "MOVIMIENTOS".
  // NOTA: Scotiabank Costa Rica fue adquirido por Davibank; sus extractos en Excel usan esta misma plantilla (mismo
  // código de banco en el IBAN) y se procesan como Davibank. La rama 'scotiabank' de abajo queda de respaldo.
  if (t.includes('TIPO DE CUENTA') && t.includes('DATOS GENERALES')) return 'davibank';
  if (t.includes('DATOS GENERALES') && t.includes('MOVIMIENTOS')) return 'scotiabank';
  // Señales genéricas/ambiguas -> último recurso (pueden aparecer como substring dentro de otros datos, ej. una
  // referencia de transferencia a un IBAN de otro banco puede contener "CR54" sin que el PDF sea de Davibank,
  // o "SALDO DIARIO" puede coincidir con el mismo encabezado de columna que usa Banco Popular)
  if (soloFuertes) return null;   // lo que sigue puede salir de la descripción de un movimiento: no vale para el encabezado
  if (t.includes('SALDO CONTABLE') && t.includes('CREDITOS') && t.includes('DEBITOS')) return 'davivienda';
  if (/\bBCT\b/.test(t)) return 'bct';
  if (t.includes('CR54') || t.includes('CR86') || /CR\d{2}0123\d{14}/.test(t.replace(/[\s-]/g, ''))) return 'davibank';   // IBAN con el código de banco de Davibank
  if (t.includes('DAVIVIENDA')) return 'davivienda';
  if (t.includes('SALDO DIARIO')) return 'bncr';
  return null;
}
function detectBankFromRows(rows2d) {
  const t = rows2d.flat().filter(Boolean).join(' ').toUpperCase();
  return detectBank(t);
}

const BANK_LABELS = { davivienda: 'Davivienda', bct: 'BCT', promerica: 'Promerica', bncr: 'BNCR', davibank: 'Davibank', bac: 'BAC', lafise: 'Lafise', improsa: 'Improsa', bcr: 'BCR', popular: 'Banco Popular', cathay: 'Cathay', scotiabank: 'Scotiabank' };

// ==================== PARSER: DAVIVIENDA (texto plano) ====================
function parseDavivienda(text) {
  let currentReference = '';
  const refMatch = text.match(/\b\d{8,9}\b/);
  if (refMatch) currentReference = refMatch[0];
  function extractNumberValue(amount) {
    if (!amount) return null;
    let clean = amount.replace(/¢/g, '').replace(/\s/g, '').trim().replace(/,/g, '');
    const v = parseFloat(clean);
    return isNaN(v) ? null : v;
  }
  let transactions = [];
  const lines = text.split('\n');
  let inTransactionSection = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.includes('SALDO CONTABLE') && line.includes('CREDITOS') && line.includes('DEBITOS')) { inTransactionSection = true; continue; }
    if (!inTransactionSection) continue;
    const fechaMatch = line.match(/^(\d{2}\/\d{2}\/\d{4})\s+(.+)$/);
    if (!fechaMatch) continue;
    const fecha = fechaMatch[1];
    let resto = fechaMatch[2];
    let montos = [];
    let m; const montoRegex = /¢\s*[\d,]+\.\d{2}/g;
    while ((m = montoRegex.exec(resto)) !== null) montos.push(m[0]);
    if (montos.length === 0) continue;
    const primerMontoIndex = resto.indexOf(montos[0]);
    let descripcion = resto.substring(0, primerMontoIndex).trim();
    if (descripcion.length < 10 && i + 1 < lines.length) {
      const nextLine = lines[i + 1].trim();
      if (!nextLine.match(/^\d{2}\/\d{2}\/\d{4}/)) { descripcion += ' ' + nextLine; i++; }
    }
    let debitos = '', creditos = '', saldo = '';
    if (montos.length >= 3) { debitos = montos[0]; creditos = montos[1]; saldo = montos[2]; }
    else if (montos.length === 2) {
      if (descripcion.includes('DE ') || descripcion.includes('DESINV') || descripcion.includes('DEBITO')) { debitos = montos[0]; saldo = montos[1]; }
      else if (descripcion.includes('A ') || descripcion.includes('INV') || descripcion.includes('PLANILLA') || descripcion.includes('CREDITO')) { creditos = montos[0]; saldo = montos[1]; }
      else { debitos = montos[0]; saldo = montos[1]; }
    } else { saldo = montos[0]; }
    descripcion = descripcion.replace(/¢\s*[\d,]+\.\d{2}/g, '').trim();
    if (descripcion && descripcion.length > 3) {
      transactions.push({ fecha, descripcion, referencia: currentReference, debitosNum: extractNumberValue(debitos), creditosNum: extractNumberValue(creditos) });
    }
  }
  if (transactions.length < 5) {
    transactions = [];
    const pattern = /(\d{2}\/\d{2}\/\d{4})\s+([^¢\n]+?)\s+(¢\s*[\d,]+\.\d{2})(?:\s+(¢\s*[\d,]+\.\d{2}))?(?:\s+(¢\s*[\d,]+\.\d{2}))?/g;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const fecha = match[1];
      let descripcion = match[2].trim().replace(/\s+/g, ' ');
      const montos = [match[3], match[4], match[5]].filter(Boolean);
      let debitos = '', creditos = '', saldo = '';
      if (montos.length >= 3) { debitos = montos[0]; creditos = montos[1]; saldo = montos[2]; }
      else if (montos.length === 2) {
        if (descripcion.includes('DE ') || descripcion.includes('DESINV')) { debitos = montos[0]; saldo = montos[1]; }
        else { creditos = montos[0]; saldo = montos[1]; }
      } else { saldo = montos[0]; }
      if (descripcion && descripcion.length > 3) {
        transactions.push({ fecha, descripcion, referencia: currentReference || 'N/A', debitosNum: extractNumberValue(debitos), creditosNum: extractNumberValue(creditos) });
      }
    }
  }
  const antesDeQuitar = transactions.length;
  transactions = transactions.filter((tr, idx, self) => self.findIndex(t2 => t2.fecha === tr.fecha && t2.descripcion === tr.descripcion && t2.debitosNum === tr.debitosNum && t2.creditosNum === tr.creditosNum) === idx);
  if (transactions.length < antesDeQuitar) avisar(`Se quitaron ${antesDeQuitar - transactions.length} movimientos idénticos a otro (misma fecha, descripción y monto). Si eran movimientos reales repetidos, agréguelos a mano.`);
  const rows = transactions.map(tr => ({ fecha: ddmmyyyyToDate(tr.fecha), documento: tr.referencia || '', debe: tr.creditosNum || '', haber: tr.debitosNum || '', detalle: tr.descripcion }));
  return { UNICA: rows };
}

// ==================== PARSER: PROMERICA (líneas de texto) ====================
function parsePromerica(pdfLines) {
  const movements = [];
  const datePattern = /^\d{2}\/\d{2}\/\d{4}$/;
  const simpleAmountPattern = /([\d,]+\.\d{2})\s*([\+\-])$/;
  const amountPattern = /([\d,]+\.\d{2})$/;
  const documentPattern = /^\d+$/;
  const skipPatterns = [
    /ESTADO DE CUENTA MENSUAL/, /Dirección del Cliente/, /Número de Cuenta/, /Cliente :/, /Producto :/,
    /Tarjeta de débito relacionada/, /Moneda :/, /COLONES COSTARRICENSES/, /DOLARES.*MONEDA :.*ESTADOUNIDENSES/,
    /BANCO PROMERICA/, /Cédula Jurídica/, /SOCIEDAD ANONIMA/, /Fec\.Movim\.\s*Docum\.\s*Concepto\s*Lugar\s*Descripción\s*Monto\s*Saldo/,
    /Saldos al Corte/, /Tasa de interés/, /Limite Inferior/, /Limite Superior/, /Tasa/, /Saldo Promedio/, /Disponible/,
    /Pag\.\s*\d+\s*de\s*\d+/, /Saldo Anterior/, /Total Créditos/, /Total Débitos y Cargos/, /Saldo Parcial Actual/,
    /Saldo en Flote/, /Saldo Consultado y Congelado/, /Fecha Documento/, /LE INFORMA QUE KPMG/,
    /AUDITORIA POR EL AÑO TERMINADO/, /FAVOR INDICAR EN UN PLAZO/, /Detalle de Promociones/, /Mensajes Importantes/
  ];
  let inTransactionTable = false, currentMovement = null, descriptionParts = [], skipNextLines = 0;
  function processMovementContent(content, isFirstLine) {
    const tokens = content.split(/\s+/);
    if (isFirstLine) {
      let tokenIndex = 0;
      while (tokenIndex < tokens.length && !currentMovement.documento) {
        if (documentPattern.test(tokens[tokenIndex])) { currentMovement.documento = tokens[tokenIndex]; tokenIndex++; break; }
        tokenIndex++;
      }
      let inDescription = false;
      while (tokenIndex < tokens.length) {
        const token = tokens[tokenIndex];
        const amountMatch = token.match(amountPattern);
        if (amountMatch && !inDescription) {
          if (tokenIndex + 1 < tokens.length && (tokens[tokenIndex + 1] === '+' || tokens[tokenIndex + 1] === '-')) {
            currentMovement.montoOriginal = amountMatch[1]; currentMovement.signo = tokens[tokenIndex + 1]; tokenIndex += 2; break;
          }
          currentMovement.montoOriginal = amountMatch[1]; currentMovement.signo = '+'; tokenIndex++; break;
        }
        const aws = token.match(simpleAmountPattern);
        if (aws) { currentMovement.montoOriginal = aws[1]; currentMovement.signo = aws[2]; tokenIndex++; break; }
        if (!currentMovement.concepto && token.length > 0) {
          if (!inDescription && token.length < 30 && !token.includes('.')) currentMovement.concepto = token;
          else { inDescription = true; descriptionParts.push(token); }
        } else descriptionParts.push(token);
        tokenIndex++;
      }
    } else {
      let foundAmount = false;
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        const am = token.match(simpleAmountPattern) || (i < tokens.length - 1 && (tokens[i + 1] === '+' || tokens[i + 1] === '-') ? { 1: token, 2: tokens[i + 1] } : null);
        if (am && !currentMovement.montoOriginal) {
          currentMovement.montoOriginal = am[1]; currentMovement.signo = am[2]; foundAmount = true;
          if (i > 0) { const dp = tokens.slice(0, i).join(' '); if (dp.trim()) descriptionParts.push(dp); }
          break;
        }
      }
      if (!foundAmount) descriptionParts.push(content);
    }
  }
  function finalizeCurrentMovement() {
    if (!currentMovement) return;
    if (descriptionParts.length > 0) currentMovement.descripcion = descriptionParts.join(' ');
    if (!currentMovement.montoOriginal && currentMovement.rawLines.length > 0) {
      const lastLine = currentMovement.rawLines[currentMovement.rawLines.length - 1];
      const am = lastLine.match(amountPattern);
      if (am) { currentMovement.montoOriginal = am[1]; if (!currentMovement.signo) currentMovement.signo = '+'; }
    }
    if (currentMovement.signo === '+') { currentMovement.debe = currentMovement.montoOriginal; currentMovement.haber = ''; }
    else if (currentMovement.signo === '-') { currentMovement.debe = ''; currentMovement.haber = currentMovement.montoOriginal; }
    if (currentMovement.fecha && currentMovement.montoOriginal) movements.push({ ...currentMovement });
    currentMovement = null; descriptionParts = [];
  }
  function processLine(line) {
    const possibleDate = line.substring(0, 10);
    if (datePattern.test(possibleDate)) {
      if (currentMovement) finalizeCurrentMovement();
      currentMovement = { fecha: possibleDate, documento: '', concepto: '', lugar: '', descripcion: '', montoOriginal: '', signo: '+', debe: '', haber: '', rawLines: [line] };
      processMovementContent(line.substring(10).trim(), true);
    } else if (currentMovement) {
      currentMovement.rawLines.push(line);
      processMovementContent(line, false);
    }
  }
  for (let i = 0; i < pdfLines.length; i++) {
    const line = pdfLines[i].trim();
    if (!line) continue;
    let shouldSkip = false;
    // Una línea que empieza con fecha es un movimiento: nunca se salta. El original la comparaba igual contra los
    // patrones de encabezado (/Tasa/, /Disponible/, /SOCIEDAD ANONIMA/…) y un pago a «… SOCIEDAD ANONIMA» se perdía.
    const esMovimiento = datePattern.test(line.substring(0, 10));
    if (!esMovimiento) for (const pattern of skipPatterns) { if (pattern.test(line)) { shouldSkip = true; break; } }
    if (shouldSkip || skipNextLines > 0) { if (skipNextLines > 0) skipNextLines--; continue; }
    if (!inTransactionTable && datePattern.test(line.substring(0, 10))) inTransactionTable = true;
    if (!inTransactionTable) continue;
    if (line.includes('Saldo Anterior') || line.includes('Total Créditos') || line.includes('Fecha Documento') || line.includes('BANCO PROMERICA DE COSTA RICA') || line.includes('KPMG') || line.includes('LE INFORMA')) {
      if (currentMovement) finalizeCurrentMovement();
      break;
    }
    processLine(line);
  }
  if (currentMovement) finalizeCurrentMovement();
  const rows = movements.map(mov => {
    const detalleParts = [];
    if (mov.concepto) detalleParts.push(mov.concepto);
    if (mov.lugar) detalleParts.push(`[${mov.lugar}]`);
    if (mov.descripcion) detalleParts.push(mov.descripcion);
    return { fecha: ddmmyyyyToDate(mov.fecha), documento: mov.documento, debe: mov.debe ? numUS(mov.debe) : '', haber: mov.haber ? numUS(mov.haber) : '', detalle: detalleParts.join(' - ') };
  });
  return { UNICA: rows };
}

// ==================== PARSER: BNCR — PDF (texto plano) ====================
function parseBNCR_PDF(text) {
  const startMatch = text.match(/Fecha\s*último\s*estado[:\s]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i);
  const endMatch = text.match(/Fecha\s*(éste|de\s*este)\s*estado[:\s]*([0-9]{2}\/[0-9]{2}\/[0-9]{4})/i);
  let startDate = new Date(), endDate = new Date();
  const endDateStr = endMatch ? (endMatch[2] || endMatch[1]) : null;
  if (startMatch && endDateStr) { startDate = ddmmyyyyToDate(startMatch[1]) || new Date(); endDate = ddmmyyyyToDate(endDateStr) || new Date(); }
  else avisar(`No se encontraron las fechas del estado («Fecha último estado» y «Fecha de este estado»): se supuso el año ${new Date().getFullYear()}. Revise las fechas.`);
  const saldoDiarioIndex = text.indexOf('SALDO DIARIO');
  if (saldoDiarioIndex === -1) throw new Error('No se encontró el inicio de las transacciones (marcador "SALDO DIARIO").');
  const transactionText = text.substring(saldoDiarioIndex + 12);
  const parts = transactionText.split(/\s+/);
  function detectarFormato(parts) {
    let tieneGuion = false, tieneSignoFinal = false;
    for (let i = 0; i < Math.min(20, parts.length); i++) {
      const p = parts[i];
      if (/^\d{2}-\d{2}$/.test(p)) tieneGuion = true;
      if (/\d[+-]$/.test(p)) tieneSignoFinal = true;
    }
    if (tieneGuion || tieneSignoFinal) return { fechaPattern: /^(\d{2}-\d{2})$/, fechaReplace: '-', signoAlFinal: true, montoPattern: /\d{1,3}(?:,\d{3})*(?:\.\d{2})?[+-]?/ };
    return { fechaPattern: /^(\d{2}\/\d{2})$/, fechaReplace: '/', signoAlFinal: false, montoPattern: /^-?\d{1,3}(?:,\d{3})*(?:\.\d{2})?/ };
  }
  function assignYearToTransaction(fechaDDMM, start, end) {
    const [day, month] = fechaDDMM.split('/').map(Number);
    const startMonth = start.getMonth() + 1;
    let year = start.getFullYear();
    if (start.getFullYear() !== end.getFullYear()) year = (month >= startMonth) ? start.getFullYear() : end.getFullYear();
    return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`;
  }
  const formato = detectarFormato(parts);
  const transactions = [];
  let i = 0;
  while (i < parts.length) {
    if (formato.fechaPattern.test(parts[i])) {
      let fechaDDMM = parts[i]; if (formato.fechaReplace === '-') fechaDDMM = fechaDDMM.replace('-', '/');
      i++;
      if (i < parts.length && /^\d+$/.test(parts[i])) {
        const documento = parts[i]; i++;
        let descripcionParts = [], montoEncontrado = false, montoStr = '', saldo = '';
        while (i < parts.length && !montoEncontrado) {
          const cur = parts[i];
          if (formato.montoPattern.test(cur)) {
            montoStr = cur; i++;
            if (i < parts.length && /^\d{1,3}(?:,\d{3})*(?:\.\d{2})?$/.test(parts[i])) { saldo = parts[i]; i++; montoEncontrado = true; break; }
          } else { descripcionParts.push(cur); i++; }
        }
        if (montoEncontrado) {
          let signo = '', montoNumerico = 0;
          if (formato.signoAlFinal) {
            const sm = montoStr.match(/([+-])$/); signo = sm ? sm[1] : '';
            montoNumerico = parseFloat(montoStr.replace(/[+-]$/, '').replace(/,/g, ''));
          } else {
            if (montoStr.startsWith('-')) { signo = '-'; montoNumerico = parseFloat(montoStr.substring(1).replace(/,/g, '')); }
            else { signo = '+'; montoNumerico = parseFloat(montoStr.replace(/,/g, '')); }
          }
          let debe = '', haber = '';
          if (signo === '-') haber = montoNumerico; else debe = montoNumerico;
          transactions.push({ fechaDDMM, documento, descripcion: descripcionParts.join(' '), debe, haber, saldo: numUS(saldo) });
        }
      }
    } else i++;
  }
  const rows = transactions.map(tr => ({ fecha: ddmmyyyyToDate(assignYearToTransaction(tr.fechaDDMM, startDate, endDate)), documento: tr.documento, debe: tr.debe !== '' ? tr.debe : '', haber: tr.haber !== '' ? tr.haber : '', detalle: tr.descripcion || '', saldo: tr.saldo }));
  rows.sort((a, b) => a.fecha - b.fecha);
  return { UNICA: rows };
}

// ==================== PARSER: BNCR — CSV (";" delimitado) ====================
function parseBNCR_CSV(text) {
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length === 0) throw new Error('El CSV está vacío.');
  const header = lines[0].split(';').map(h => h.trim().toLowerCase());
  const idxFecha = header.findIndex(h => h.startsWith('fecha'));
  const idxNumero = header.findIndex(h => h.startsWith('numero') || h.startsWith('número'));
  const idxDebito = header.findIndex(h => h.startsWith('debito') || h.startsWith('débito'));
  const idxCredito = header.findIndex(h => h.startsWith('credito') || h.startsWith('crédito'));
  const idxDesc = header.findIndex(h => h.startsWith('descripcion') || h.startsWith('descripción'));
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(';').map(c => c.trim());
    const fechaStr = cols[idxFecha] || '';
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(fechaStr)) continue; // salta SALDO INICIAL y filas sin fecha
    const debitoVal = numUS(cols[idxDebito]);
    const creditoVal = numUS(cols[idxCredito]);
    rows.push({
      fecha: ddmmyyyyToDate(fechaStr),
      documento: cols[idxNumero] || '',
      debe: creditoVal !== null ? creditoVal : '',
      haber: debitoVal !== null ? debitoVal : '',
      detalle: cols[idxDesc] || ''
    });
  }
  return { UNICA: rows };
}

// ==================== PARSER: DAVIBANK (posicional PDF.js/OCR) ====================
async function parseDavibank(pageItemsList) {
  const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;
  const DATE_START = /^\d{2}\/\d{2}\/\d{4}/;
  const AMOUNT_X = 330;
  function parseLine(lineItems, colCredito, colSaldo) {
    let fecha = '', docRefParts = [], conceptoParts = [], debe = null, haber = null, saldo = null, state = 'SEEK_DATE';
    for (const item of lineItems) {
      const x = item.transform[4], t = item.str.trim();
      if (!t) continue;
      if (x >= AMOUNT_X && isNumberTok(t)) {
        if (x < colCredito) haber = t; else if (x < colSaldo) debe = t; else saldo = t;   // el saldo: solo para el cuadre
        continue;
      }
      const isPureDigits = /^\d+$/.test(t);
      if (state === 'SEEK_DATE') {
        if (DATE_RE.test(t)) { fecha = t; state = 'SEEK_AGMOV'; }
        else if (t.length > 10 && DATE_START.test(t)) {
          fecha = t.slice(0, 10); const rest = t.slice(10);
          if (/^\d+$/.test(rest) && rest.length > 3) { docRefParts.push(rest.slice(3)); state = 'COLLECT_DOCREF'; }
          else state = 'SEEK_AGMOV';
        }
      } else if (state === 'SEEK_AGMOV') {
        if (isPureDigits && t.length <= 3) state = 'COLLECT_DOCREF';
        else if (isPureDigits && t.length > 3) { docRefParts.push(t.slice(3)); state = 'COLLECT_DOCREF'; }
        else { conceptoParts.push(t); state = 'CONCEPTO'; }
      } else if (state === 'COLLECT_DOCREF') {
        if (isPureDigits) docRefParts.push(t); else { conceptoParts.push(t); state = 'CONCEPTO'; }
      } else conceptoParts.push(t);
    }
    const docRef = docRefParts.join(''), detalle = conceptoParts.join(' ').trim();
    if (!fecha || !detalle) return null;
    return { fecha, doc: docRef, detalle, debe, haber, saldo };
  }
  const result = { CRC: [], USD: [] };
  let currentAccount = null, colCredito = null, colSaldo = null;
  for (const items of pageItemsList) {
    const lines = groupByY(items, 3);
    for (const line of lines) {
      const texts = line.items.map(i => i.str.trim()).filter(Boolean);
      const fullTxt = texts.join(' ');
      // Cambio de cuenta: cualquier IBAN de Costa Rica en la línea. El original solo reconocía «CR54» (colones) y
      // «CR86» (dólares), que son los dígitos de control de las cuentas de un cliente: con otro cliente no leía nada.
      const iban = (fullTxt.replace(/[\s-]/g, '').match(/CR\d{20}/) || [])[0];
      if (iban) {
        const mon = /D[OÓ]LAR|USD|US\$/i.test(fullTxt) ? 'USD' : /COL[OÓ]N|CRC|¢/i.test(fullTxt) ? 'CRC' : iban.startsWith('CR54') ? 'CRC' : iban.startsWith('CR86') ? 'USD' : null;
        currentAccount = mon || ('CTA' + iban.slice(-6));
        if (!result[currentAccount]) result[currentAccount] = [];
        continue;
      }
      if ((texts.includes('Debitos') || texts.includes('Débitos')) && (texts.includes('Creditos') || texts.includes('Créditos'))) {
        for (const it of line.items) {
          const ct = it.str.trim();
          if (ct === 'Créditos' || ct === 'Creditos') colCredito = it.transform[4];
          if (ct === 'Saldo') colSaldo = it.transform[4];
        }
        continue;
      }
      if (!colCredito || !currentAccount) continue;
      const firstText = texts[0] || '';
      if (!DATE_RE.test(firstText) && !DATE_START.test(firstText)) continue;
      const tx = parseLine(line.items, colCredito, colSaldo);
      if (tx) result[currentAccount].push(tx);
    }
  }
  const out = {};
  for (const cur of Object.keys(result)) {
    if (result[cur].length === 0) continue;
    out[cur] = result[cur].map(tx => ({ fecha: ddmmyyyyToDate(tx.fecha), documento: tx.doc || '', debe: tx.debe ? numUS(tx.debe) : '', haber: tx.haber ? numUS(tx.haber) : '', detalle: tx.detalle, saldo: tx.saldo ? numUS(tx.saldo) : null }));
  }
  return out;
}

// ==================== PARSER: "Corte de Cuenta Corriente" (BCT y Davivienda comparten este layout) ====================
// Columnas por posición X: FECHA REF. DESCRIPCION DEBITOS CREDITOS SALDO CONTABLE
// BCT usa formato numérico latino sin símbolo (1.234,56); Davivienda usa formato internacional con símbolo pegado (¢1,234.56)
function isLatinNumberTok(t) {
  const bare = t.replace(/[¢$]/g, '');
  return /^\d{1,3}(\.\d{3})*,\d{2}$/.test(bare) || /^\d+,\d{2}$/.test(bare);
}
function isUSNumberTok(t) {
  const bare = t.replace(/[¢$]/g, '');
  return /^\d{1,3}(,\d{3})*\.\d{2}$/.test(bare) || /^\d+\.\d{2}$/.test(bare);
}
function parseCorteDeCuentaCorriente(pageItemsList, numberStyle) {
  numberStyle = numberStyle || 'latin';
  const isAmountTok = numberStyle === 'us' ? isUSNumberTok : isLatinNumberTok;
  const toNum = numberStyle === 'us' ? numUS : numLatin;
  const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;
  const rows = [];
  // IMPORTANTE: colDebitos/colCreditos/colSaldo/inTable persisten entre páginas (no se reinician por página):
  // si el encabezado de columnas solo aparece en la primera página (normal en reportes largos), reiniciarlos
  // por página haría que todas las transacciones de la página 2 en adelante se descartaran silenciosamente.
  let colDebitos = null, colCreditos = null, colSaldo = null, inTable = false;
  let currentRow = null;
  function finalizeCurrent() {
    if (currentRow) {
      const debeVal = currentRow.debe !== null ? toNum(currentRow.debe) : null;
      const haberVal = currentRow.haber !== null ? toNum(currentRow.haber) : null;
      rows.push({
        fecha: ddmmyyyyToDate(currentRow.fecha),
        documento: currentRow.referencia,
        debe: (debeVal !== null && debeVal !== 0) ? debeVal : '',
        haber: (haberVal !== null && haberVal !== 0) ? haberVal : '',
        detalle: currentRow.conceptoParts.join(' ').trim(), saldo: currentRow.saldo
      });
    }
    currentRow = null;
  }
  for (const items of pageItemsList) {
    const lines = groupByY(items, 3);
    for (const line of lines) {
      const texts = line.items.map(i => i.str.trim()).filter(Boolean);
      const joined = texts.join(' ');
      if ((texts.includes('FECHA') || /^FECHA$/i.test(texts[0] || '')) && joined.match(/DESCRIPCION|DESCRIPCIÓN/i) && joined.match(/DEBITOS|DÉBITOS/i) && joined.match(/CREDITOS|CRÉDITOS/i)) {
        for (const it of line.items) {
          const wt = it.str.trim();
          if (/^DEBITOS|DÉBITOS$/i.test(wt)) colDebitos = it.transform[4];
          if (/^CREDITOS|CRÉDITOS$/i.test(wt)) colCreditos = it.transform[4];
          if (/SALDO/i.test(wt)) colSaldo = colSaldo === null ? it.transform[4] : colSaldo;
        }
        inTable = true; continue;
      }
      if (/Resultados del Per[ií]odo|C[ÁA]LCULO DE INTERESES|Por favor coteje|Grupo Financiero BCT|PAGINA No\./i.test(joined)) { finalizeCurrent(); inTable = false; continue; }
      if (!inTable) continue;
      if (colDebitos === null || colCreditos === null) continue;
      if (texts.length >= 2 && /^SALDO$/i.test(texts[0])) { finalizeCurrent(); continue; } // "SALDO INICIAL" u otras líneas de resumen
      if (!DATE_RE.test(texts[0] || '')) {
        // Línea de continuación: NO tiene fecha propia, es la descripción envuelta de la transacción anterior.
        // Antes de este fix, estas líneas se descartaban silenciosamente y el detalle quedaba cortado (bug real
        // reportado: "BCT corta el detalle de las transacciones").
        if (currentRow && joined) currentRow.conceptoParts.push(joined);
        continue;
      }
      finalizeCurrent();
      const fecha = texts[0];
      let referencia = '';
      const conceptoParts = [];
      let debe = null, haber = null, saldoTok = null;
      const midpoint = (colDebitos + colCreditos) / 2;
      const saldoThreshold = colSaldo !== null ? (colCreditos + colSaldo) / 2 : Infinity;
      for (let k = 1; k < line.items.length; k++) {
        const it = line.items[k];
        const t = it.str.trim();
        if (!t) continue;
        const x = it.transform[4];
        if (isAmountTok(t)) {
          if (x >= saldoThreshold) { saldoTok = t; continue; } // columna Saldo Contable: solo para el cuadre
          if (x < midpoint) haber = t; else debe = t;
          continue;
        }
        if (/^\d{4,}$/.test(t.replace(/,$/, '')) && !referencia) { referencia = t.replace(/,$/, ''); continue; }
        conceptoParts.push(t);
      }
      currentRow = { fecha, referencia, debe, haber, conceptoParts, saldo: saldoTok !== null ? toNum(saldoTok) : null };
    }
  }
  finalizeCurrent();
  return { UNICA: rows };
}
function parseBCT(pageItemsList) { return parseCorteDeCuentaCorriente(pageItemsList, 'latin'); }
function parseDaviviendaColumnar(pageItemsList) { return parseCorteDeCuentaCorriente(pageItemsList, 'us'); }

// ==================== PARSER: BAC — PDF (posicional, multi-cuenta) ====================
function bacMonthNum(mesAbbr) { return MESES_ES[mesAbbr.toUpperCase().replace('SEP','SEP')] || null; }
function parseBAC_PDF(pageItemsList) {
  const groups = {}; // key: IBAN -> { moneda, rows: [] }
  let currentKey = null, currentMoneda = '';
  let colRef = null, colFecha = null, colDebitos = null, colCreditos = null;
  let corteYear = null, corteMonth = null;
  let inTable = false;

  for (const items of pageItemsList) {
    const lines = groupByY(items, 3);
    for (const line of lines) {
      const texts = line.items.map(i => i.str.trim()).filter(Boolean);
      const joined = texts.join(' ');

      // Fecha de Corte (aparece por cada cuenta, junto al nombre del titular)
      const corteMatch = joined.match(/(\d{2})\/([A-Z]{3})\/(\d{2})\s*$/i);
      if (/Fecha de [Cc]orte/i.test(joined) || (corteMatch && joined.includes('BAC'))) {
        if (corteMatch) {
          corteMonth = MESES_ES[corteMatch[2].toUpperCase()];
          corteYear = 2000 + parseInt(corteMatch[3], 10);
        }
      }

      // Cuenta IBAN: nueva cuenta -> nueva clave de agrupación
      const ibanMatch = joined.match(/Cuenta IBAN:\s*([A-Z0-9 ]{15,})/i) || joined.match(/^(CR\d{2}(?:\s?\d{4}){4,5})$/);
      if (ibanMatch) {
        currentKey = ibanMatch[1].replace(/\s+/g, '');
        if (!groups[currentKey]) groups[currentKey] = { moneda: '', rows: [] };
        continue;
      }
      const monedaMatch = joined.match(/Moneda:\s*(COLONES|U\.?S\.?\s*DOLLAR|D[OÓ]LARES)/i);
      if (monedaMatch && currentKey) {
        groups[currentKey].moneda = /COLONES/i.test(monedaMatch[1]) ? 'CRC' : 'USD';
        continue;
      }

      // Encabezado de la tabla de movimientos de esta cuenta
      if (texts.includes('REFERENCIA') || (texts.includes('FECHA') && joined.match(/CONCEPTO/i) && joined.match(/D[ÉE]BITOS/i))) {
        for (const it of line.items) {
          const wt = it.str.trim();
          if (/^REFERENCIA$/i.test(wt)) colRef = it.transform[4];
          if (/^FECHA$/i.test(wt)) colFecha = it.transform[4];
          if (/^D[ÉE]BITOS$/i.test(wt)) colDebitos = it.transform[4];
          if (/^CR[ÉE]DITOS$/i.test(wt)) colCreditos = it.transform[4];
        }
        inTable = true;
        continue;
      }
      if (/ÚLTIMA L[ÍI]NEA|SALDO AL CORTE/i.test(joined)) { inTable = false; colDebitos = null; colCreditos = null; continue; }
      if (!inTable || !currentKey || colDebitos === null || colCreditos === null) continue;

      // Fila de transacción: primer token de 6-9 dígitos, segundo token MES/DD
      if (!/^\d{6,9}$/.test(texts[0] || '')) continue;
      const fechaTok = texts[1] || '';
      if (!/^[A-ZÑ]{3}\/\d{2}$/i.test(fechaTok)) continue;
      const referencia = texts[0];
      if (!corteYear) avisarUnaVez('anio-bac', `No se encontró la fecha de corte del estado: se supuso el año ${new Date().getFullYear()}. Revise las fechas.`);
      const fecha = mesddToDate(fechaTok, corteYear || new Date().getFullYear(), corteMonth);
      const midpoint = (colDebitos + colCreditos) / 2;
      const conceptoParts = [];
      let debe = null, haber = null;
      for (const it of line.items) {
        const t = it.str.trim();
        if (!t || t === referencia || t === fechaTok) continue;
        const x = it.transform[4];
        if (/^[\d,]+\.\d{2}$/.test(t)) {
          if (x < midpoint) haber = t; else debe = t;
          continue;
        }
        conceptoParts.push(t);
      }
      const debeValBac = debe !== null ? numUS(debe) : null;
      const haberValBac = haber !== null ? numUS(haber) : null;
      groups[currentKey].rows.push({ fecha, documento: referencia, debe: (debeValBac !== null && debeValBac !== 0) ? debeValBac : '', haber: (haberValBac !== null && haberValBac !== 0) ? haberValBac : '', detalle: conceptoParts.join(' ').trim() });
    }
  }
  const out = {};
  for (const key in groups) {
    if (groups[key].rows.length === 0) continue;
    const label = key.slice(-6) + (groups[key].moneda ? '_' + groups[key].moneda : '');
    out[label] = groups[key].rows;
  }
  return out;
}

// ==================== PARSER: BAC — XLSX ====================
// Soporta 2 sub-formatos observados en ejemplos reales:
//  1) Multi-hoja por mes, sin fila de encabezado de columnas (columnas fijas 0..4: fecha/doc/detalle/débito/crédito)
//  2) Hoja única con fila de encabezado real "Fecha Referencia Código Descripción Débitos Créditos Balance"
function parseFechaFlexible(raw) {
  if (raw instanceof Date) return raw;
  if (typeof raw === 'string') {
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return new Date(raw.slice(0, 10) + 'T00:00:00');
    const m = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (m) return new Date(parseInt(m[3]), parseInt(m[2]) - 1, parseInt(m[1]));
  }
  if (typeof raw === 'number' && raw > 20000 && raw < 60000) {
    // Número de serie de Excel. Se arma con los componentes locales, igual que el resto de las fechas: el original
    // usaba Date.UTC y en Costa Rica (UTC−6) la fecha quedaba un día antes al leerla con la hora local.
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(raw) * 86400000);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  }
  return null;
}
function parseBAC_XLSX(workbook) {
  const rows = [];
  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    const data = hojaAFilas(ws);

    let headerIdx = -1, colFecha = 0, colRef = 1, colDesc = 2, colDeb = 3, colCred = 4, colSaldoX = -1;
    for (let i = 0; i < data.length; i++) {
      const row = data[i].map(c => String(c).trim().toUpperCase());
      if (row.includes('FECHA') && row.some(c => c.startsWith('D') && c.includes('BITO')) && row.some(c => c.startsWith('CR') && c.includes('DITO'))) {
        headerIdx = i;
        colFecha = row.indexOf('FECHA');
        const refIdx = row.findIndex(c => c.startsWith('REFERENCIA'));
        colRef = refIdx !== -1 ? refIdx : 1;
        const descIdx = row.findIndex(c => c.startsWith('DESCRIPCION') || c.startsWith('DESCRIPCIÓN'));
        colDesc = descIdx !== -1 ? descIdx : 2;
        colDeb = row.findIndex(c => c.startsWith('D') && c.includes('BITO'));
        colCred = row.findIndex(c => c.startsWith('CR') && c.includes('DITO'));
        colSaldoX = row.findIndex(c => c.startsWith('SALDO') || c.startsWith('BALANCE'));
        break;
      }
    }

    const startRow = headerIdx !== -1 ? headerIdx + 1 : 0;
    for (let i = startRow; i < data.length; i++) {
      const r = data[i];
      const fecha = parseFechaFlexible(r[colFecha]);
      if (!fecha || isNaN(fecha)) continue; // filtra encabezados, "Saldo anterior/Inicial", resúmenes, etc.
      const documento = r[colRef] !== undefined ? String(r[colRef]) : '';
      const detalle = r[colDesc] !== undefined ? String(r[colDesc]) : '';
      const debitoVal = numFlex(r[colDeb]);
      const creditoVal = numFlex(r[colCred]);
      rows.push({
        fecha,
        documento,
        debe: creditoVal !== null && creditoVal !== 0 ? creditoVal : '',
        haber: debitoVal !== null && debitoVal !== 0 ? debitoVal : '',
        detalle, saldo: colSaldoX >= 0 ? numFlex(r[colSaldoX]) : null
      });
    }
  }
  rows.sort((a, b) => a.fecha - b.fecha);
  return { UNICA: rows };
}

// ==================== PARSER: LAFISE (XLSX/XLS) ====================
function parseFechaDDMESYYYY(str) {
  const m = String(str).trim().match(/^(\d{2})\/([A-Za-zÑñ]{3})\/(\d{4})$/);
  if (!m) return null;
  const mes = MESES_ES[m[2].toUpperCase()];
  if (!mes) return null;
  return new Date(parseInt(m[3], 10), mes - 1, parseInt(m[1], 10));
}
function parseLafise(workbook) {
  const out = {};
  const relevantSheets = [];
  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    const data = hojaAFilas(ws);
    let headerIdx = -1, colFecha = -1, colConf = -1, colDesc = -1, colDeb = -1, colCred = -1, colSaldoX = -1;
    for (let i = 0; i < data.length; i++) {
      const row = data[i].map(c => String(c).replace(/ /g, ' ').trim().toUpperCase());
      if (row[0] === 'FECHA' && row.some(c => c.includes('CONFIRMACI')) && row.some(c => c.startsWith('DESCRIPCI')) && row.some(c => c.startsWith('D') && c.includes('BITO')) && row.some(c => c.startsWith('CR') && c.includes('DITO'))) {
        headerIdx = i;
        colFecha = 0;
        colConf = row.findIndex(c => c.includes('CONFIRMACI'));
        colDesc = row.findIndex(c => c.startsWith('DESCRIPCI'));
        colDeb = row.findIndex(c => c.startsWith('D') && c.includes('BITO'));
        colCred = row.findIndex(c => c.startsWith('CR') && c.includes('DITO'));
        colSaldoX = row.findIndex(c => c.startsWith('SALDO') || c.startsWith('BALANCE'));
        break;
      }
    }
    if (headerIdx === -1) continue;
    const rows = [];
    for (let i = headerIdx + 1; i < data.length; i++) {
      const r = data[i];
      const fecha = parseFechaDDMESYYYY(r[colFecha]);
      if (!fecha) continue;
      const documento = r[colConf] !== undefined ? String(r[colConf]).trim() : '';
      const detalle = r[colDesc] !== undefined ? String(r[colDesc]).trim() : '';
      const debitoVal = numFlex(r[colDeb]);
      const creditoVal = numFlex(r[colCred]);
      rows.push({
        fecha, documento,
        debe: creditoVal !== null && creditoVal !== 0 ? creditoVal : '',
        haber: debitoVal !== null && debitoVal !== 0 ? debitoVal : '',
        detalle, saldo: colSaldoX >= 0 ? numFlex(r[colSaldoX]) : null
      });
    }
    if (rows.length > 0) relevantSheets.push({ sheetName, rows });
  }
  if (relevantSheets.length === 0) return {};
  if (relevantSheets.length === 1) { out.UNICA = relevantSheets[0].rows; return out; }
  for (const s of relevantSheets) out[s.sheetName.replace(/[<>:"/\\|?*]/g, '_')] = s.rows;
  return out;
}

// ==================== PARSER: DAVIBANK — Excel "ESTADO DE MOVIMIENTO" (multi-cuenta, una hoja por cuenta) ====================
// Estructura real observada (ago-2026): cada hoja trae un bloque de encabezado libre ("ESTADO / DE / MOVIMIENTO",
// "DATOS GENERALES", "Nº DE CUENTA :", "TIPO DE CUENTA :", "MONEDA :") seguido de la tabla real con encabezado
// "FECHA | REFERENCIA | DESCRIPCION | DEBITOS | CREDITOS | SALDO". Los montos de CREDITOS a veces vienen sin
// separador de miles ni dos decimales explícitos (ej. "11070560" = 11.070.560,00) mientras que DEBITOS siempre
// viene como texto "1,234.56" — numUS() (quita comas y separa por punto) resuelve ambos casos correctamente.
function parseDavibank_XLSX(workbook) {
  const out = {};
  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    const data = hojaAFilas(ws);
    let cuenta = '', moneda = '';
    for (const row of data) {
      const c0 = String(row[0] === null || row[0] === undefined ? '' : row[0]).toUpperCase();
      if (c0.includes('CUENTA') && c0.includes(':') && !c0.includes('TIPO')) cuenta = String(row[2] || '').trim();
      if (c0.startsWith('MONEDA')) moneda = String(row[2] || '').trim();
    }
    let headerIdx = -1, colFecha = -1, colRef = -1, colDesc = -1, colDeb = -1, colCred = -1, colSaldoX = -1;
    for (let i = 0; i < data.length; i++) {
      const row = data[i].map(c => String(c === null || c === undefined ? '' : c).trim().toUpperCase());
      if (row[0] === 'FECHA' && row.some(c => c.startsWith('REFERENCIA')) && row.some(c => c.startsWith('DESCRIPCI')) && row.some(c => c.startsWith('DEBITO')) && row.some(c => c.startsWith('CREDITO'))) {
        headerIdx = i;
        colFecha = 0;
        colRef = row.findIndex(c => c.startsWith('REFERENCIA'));
        colDesc = row.findIndex(c => c.startsWith('DESCRIPCI'));
        colDeb = row.findIndex(c => c.startsWith('DEBITO'));
        colCred = row.findIndex(c => c.startsWith('CREDITO'));
        colSaldoX = row.findIndex(c => c.startsWith('SALDO') || c.startsWith('BALANCE'));
        break;
      }
    }
    if (headerIdx === -1) continue;
    const rows = [];
    for (let i = headerIdx + 1; i < data.length; i++) {
      const r = data[i];
      const rawFecha = String(r[colFecha] === undefined || r[colFecha] === null ? '' : r[colFecha]).trim();
      if (!/^\d{2}\/\d{2}\/\d{4}$/.test(rawFecha)) continue;
      const fecha = ddmmyyyyToDate(rawFecha);
      const documento = r[colRef] !== undefined && r[colRef] !== null ? String(r[colRef]).trim() : '';
      const detalle = r[colDesc] !== undefined && r[colDesc] !== null ? String(r[colDesc]).trim() : '';
      const debitoVal = numUS(r[colDeb]);
      const creditoVal = numUS(r[colCred]);
      rows.push({
        fecha, documento,
        debe: (creditoVal !== null && creditoVal !== 0) ? creditoVal : '',
        haber: (debitoVal !== null && debitoVal !== 0) ? debitoVal : '',
        detalle, saldo: colSaldoX >= 0 ? numFlex(r[colSaldoX]) : null
      });
    }
    if (rows.length === 0) continue;
    const monedaCode = /DOLAR/i.test(moneda) ? 'USD' : (/COLON/i.test(moneda) ? 'CRC' : moneda.replace(/[^A-Za-z0-9]/g, ''));
    let key = (cuenta || sheetName).replace(/[<>:"/\\|?*]/g, '_').trim();
    if (monedaCode) key += '_' + monedaCode;
    out[key] = rows;
  }
  return out;
}

// ==================== PARSER: IMPROSA (PDF posicional, con descripciones multi-línea) ====================
function parseImprosa(pageItemsList) {
  const DATE_RE = /^\d{2}\/\d{2}\/\d{4}$/;
  const rows = [];
  for (const items of pageItemsList) {
    const lines = groupByY(items, 3);
    let cols = null;
    let inTable = false;
    for (const line of lines) {
      const texts = line.items.map(i => i.str.trim()).filter(Boolean);
      const joined = texts.join(' ');
      if (texts.includes('Fecha') && /Descripci[oó]n/i.test(joined) && /Documento/i.test(joined) && /D[eé]bito/i.test(joined) && /Cr[eé]dito/i.test(joined) && /Saldo/i.test(joined)) {
        cols = {};
        for (const it of line.items) {
          const wt = it.str.trim();
          if (/^Descripci[oó]n$/i.test(wt)) cols.desc = it.transform[4];
          if (/Documento$/i.test(wt)) cols.doc = it.transform[4];
          if (/^D[eé]bito$/i.test(wt)) cols.debito = it.transform[4];
          if (/^Cr[eé]dito$/i.test(wt)) cols.credito = it.transform[4];
          if (/^Saldo$/i.test(wt)) cols.saldo = it.transform[4];
        }
        inTable = true; continue;
      }
      if (/NO EXISTEN M[ÁA]S MOVIMIENTOS|CARGOS POR SERVICIOS|ESTIMADO CLIENTE/i.test(joined)) { inTable = false; continue; }
      if (!inTable || !cols) continue;
      if (DATE_RE.test(texts[0] || '')) {
        const fecha = ddmmyyyyToDate(texts[0]);
        let documento = '', debitoTok = null, creditoTok = null, saldoTok = null;
        const descParts = [];
        const midDebCred = (cols.debito + cols.credito) / 2;
        const saldoThreshold = cols.saldo !== undefined ? (cols.credito + cols.saldo) / 2 : Infinity;
        const DOC_CODE_RE = /^(?=[0-9A-Z]{6,}$)(?=.*[0-9])(?=.*[A-Z]).+$/;
        for (let k = 1; k < line.items.length; k++) {
          const it = line.items[k];
          const t = it.str.trim();
          if (!t) continue;
          const x = it.transform[4];
          if (/^[\d,]+\.\d{2}$/.test(t)) {
            if (x >= saldoThreshold) { saldoTok = t; continue; } // columna Saldo: solo para el cuadre
            if (x < midDebCred) debitoTok = t; else creditoTok = t;
            continue;
          }
          if (!documento && DOC_CODE_RE.test(t)) { documento = t; continue; }
          descParts.push(t);
        }
        const debitoVal = debitoTok !== null ? numUS(debitoTok) : null;
        const creditoVal = creditoTok !== null ? numUS(creditoTok) : null;
        rows.push({
          fecha, documento,
          debe: (creditoVal !== null && creditoVal !== 0) ? creditoVal : '',
          haber: (debitoVal !== null && debitoVal !== 0) ? debitoVal : '',
          detalle: descParts.join(' ').trim(), saldo: saldoTok !== null ? numUS(saldoTok) : null
        });
      } else {
        // línea de continuación de descripción -> se agrega a la última fila
        if (rows.length > 0 && joined) {
          rows[rows.length - 1].detalle = (rows[rows.length - 1].detalle + ' ' + joined).trim();
        }
      }
    }
  }
  return { UNICA: rows };
}

// ==================== PARSER: BCR — Movimientos (XLSX/XLSB/HTML, tabla común) ====================
function parseBCRRows(data2d) {
  let headerIdx = -1, colFecha = -1, colDoc = -1, colDesc = -1, colDeb = -1, colCred = -1, colSaldoX = -1;
  for (let i = 0; i < data2d.length; i++) {
    const row = data2d[i].map(c => String(c === null || c === undefined ? '' : c).replace(/ /g, ' ').trim().toUpperCase());
    const fechaIdx = row.findIndex(c => c.startsWith('FECHA'));
    const docIdx = row.findIndex(c => c.startsWith('DOCUMENTO'));
    const descIdx = row.findIndex(c => c.startsWith('DESCRIPCI'));
    const debIdx = row.findIndex(c => c.startsWith('D') && c.includes('BITO'));
    const credIdx = row.findIndex(c => c.startsWith('CR') && c.includes('DITO'));
    if (fechaIdx !== -1 && docIdx !== -1 && descIdx !== -1 && debIdx !== -1 && credIdx !== -1) {
      headerIdx = i; colFecha = fechaIdx; colDoc = docIdx; colDesc = descIdx; colDeb = debIdx; colCred = credIdx;
      colSaldoX = row.findIndex(c => c.startsWith('SALDO') || c.startsWith('BALANCE'));
      break;
    }
  }
  if (headerIdx === -1) return [];
  const rows = [];
  for (let i = headerIdx + 1; i < data2d.length; i++) {
    const r = data2d[i];
    const rawFecha = String(r[colFecha] === undefined || r[colFecha] === null ? '' : r[colFecha]).replace(/ /g, ' ').trim();
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(rawFecha)) continue;
    const fecha = ddmmyyyyToDate(rawFecha);
    const documento = r[colDoc] !== undefined && r[colDoc] !== null ? String(r[colDoc]).trim() : '';
    const detalle = r[colDesc] !== undefined && r[colDesc] !== null ? String(r[colDesc]).trim() : '';
    const debitoVal = numUS(r[colDeb]);
    const creditoVal = numUS(r[colCred]);
    rows.push({
      fecha, documento,
      debe: (creditoVal !== null && creditoVal !== 0) ? Math.abs(creditoVal) : '',
      haber: (debitoVal !== null && debitoVal !== 0) ? Math.abs(debitoVal) : '',
      detalle, saldo: colSaldoX >= 0 ? numFlex(r[colSaldoX]) : null
    });
  }
  return rows;
}
function parseBCR_XLSX(workbook) {
  const out = {};
  const relevantSheets = [];
  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    const data = hojaAFilas(ws);
    const rows = parseBCRRows(data);
    if (rows.length > 0) relevantSheets.push({ sheetName, rows });
  }
  if (relevantSheets.length === 0) return {};
  if (relevantSheets.length === 1) { out.UNICA = relevantSheets[0].rows; return out; }
  for (const s of relevantSheets) out[s.sheetName.replace(/[<>:"/\\|?*]/g, '_')] = s.rows;
  return out;
}
function htmlTableTo2DArray(htmlText) { return tablaHtmlAFilas(htmlText); }
function parseBCR_HTML(htmlText) {
  const rows2d = htmlTableTo2DArray(htmlText);
  const rows = parseBCRRows(rows2d);
  return { UNICA: rows };
}

// ==================== PARSER: BCR — Tarjeta de Crédito (PDF posicional) ====================
function parseBCR_TarjetaCredito(pageItemsList) {
  const DATE_RE2 = /^\d{2}\/\d{2}\/\d{2}$/;
  const rows = [];
  for (const items of pageItemsList) {
    const lines = groupByY(items, 3);
    let cols = null;
    let inTable = false;
    for (const line of lines) {
      const texts = line.items.map(i => i.str.trim()).filter(Boolean);
      const joined = texts.join(' ');
      if (/Documento/i.test(joined) && /Concepto/i.test(joined) && /Monto\s*D[eé]bito/i.test(joined) && /Monto\s*Cr[eé]dito/i.test(joined)) {
        cols = {};
        for (let k = 0; k < line.items.length; k++) {
          const wt = line.items[k].str.trim();
          if (/^D[eé]bito$/i.test(wt) && k > 0 && /^Monto$/i.test(line.items[k - 1].str.trim())) cols.debito = line.items[k].transform[4];
          if (/^Cr[eé]dito$/i.test(wt) && k > 0 && /^Monto$/i.test(line.items[k - 1].str.trim())) cols.credito = line.items[k].transform[4];
        }
        inTable = true; continue;
      }
      if (/Última l[ií]nea|Débitos\s*\/\s*Créditos|Saldo Final/i.test(joined)) { inTable = false; continue; }
      if (!inTable || !cols) continue;
      if (DATE_RE2.test(texts[0] || '')) {
        const fechaMovStr = texts[0];
        const fecha = (() => {
          const p = fechaMovStr.split('/').map(Number);
          if (p.length !== 3) return null;
          const yy = p[2] < 100 ? 2000 + p[2] : p[2];
          return new Date(yy, p[1] - 1, p[0]);
        })();
        let documento = '';
        const conceptoParts = [];
        let debitoTok = null, creditoTok = null;
        const midDebCred2 = (cols.debito + cols.credito) / 2;
        for (let k = 1; k < line.items.length; k++) {
          const it = line.items[k];
          const t = it.str.trim();
          if (!t) continue;
          const x = it.transform[4];
          if (DATE_RE2.test(t)) continue; // "Fecha Contable", segunda columna de fecha, se ignora
          if (/^[\d,]+\.\d{2}$/.test(t)) {
            if (x < midDebCred2) debitoTok = t; else creditoTok = t;
            continue;
          }
          if (!documento && /^\d{4,}$/.test(t)) { documento = t; continue; }
          conceptoParts.push(t);
        }
        const debitoVal = debitoTok !== null ? numUS(debitoTok) : null;
        const creditoVal = creditoTok !== null ? numUS(creditoTok) : null;
        rows.push({
          fecha, documento,
          debe: (creditoVal !== null && creditoVal !== 0) ? creditoVal : '',
          haber: (debitoVal !== null && debitoVal !== 0) ? debitoVal : '',
          detalle: conceptoParts.join(' ').trim()
        });
      }
    }
  }
  return { UNICA: rows };
}

// ==================== PARSER: BANCO POPULAR — Cuenta Corriente (PDF posicional) ====================
function mergeSpacedNumbers(items) {
  // Reune fragmentos de un mismo número que expandItems() separó por el espacio usado como
  // separador de miles (ej. "¢716" + "173,59" -> "¢716173,59"), comparando la posición X.
  const out = [];
  let i = 0;
  while (i < items.length) {
    const cur = items[i];
    const t = (cur.str || '').trim();
    if (t && /^¢?\d{1,3}$/.test(t)) {
      let mergedStr = t;
      let lastItem = cur;
      let j = i + 1;
      while (j < items.length) {
        const nt = (items[j].str || '').trim();
        if (!nt) { j++; continue; }
        const gap = items[j].transform[4] - (lastItem.transform[4] + (lastItem.width || 0));
        if (/^\d{1,3}$/.test(nt) && gap < 15) { mergedStr += nt; lastItem = items[j]; j++; continue; }
        if (/^\d{1,3},\d{2}$/.test(nt) && gap < 15) { mergedStr += nt; lastItem = items[j]; j++; break; }
        break;
      }
      out.push({ str: mergedStr, transform: cur.transform, width: (lastItem.transform[4] + (lastItem.width || 0)) - cur.transform[4] });
      i = j;
      continue;
    }
    out.push(cur);
    i++;
  }
  return out;
}
function parsePopularCorriente(pageItemsList) {
  const rows = [];
  const DATE_RE4 = /^\d{2}-\d{2}-\d{4}$/;
  let pendingQueue = [];
  let currentRow = null;
  function finalizeCurrent() {
    if (currentRow) {
      rows.push({
        fecha: currentRow.fecha, documento: currentRow.documento,
        debe: (currentRow.creditoVal !== null && currentRow.creditoVal !== 0) ? currentRow.creditoVal : '',
        haber: (currentRow.debitoVal !== null && currentRow.debitoVal !== 0) ? currentRow.debitoVal : '',
        detalle: currentRow.descParts.join(' ').trim(), saldo: currentRow.saldo
      });
    }
    currentRow = null;
  }
  for (const items of pageItemsList) {
    // Tolerancia chica: en este banco, la descripción envuelta de una transacción puede quedar a solo
    // ~2.5pt de la fila de datos (fecha/monto), más cerca que la tolerancia default de groupByY (3) -
    // con tol=3 se mezclarían en una sola línea y se corrompería el parseo de montos.
    const lines = groupByY(items, 1.5);
    let colDebito = null, colCredito = null, colSaldo = null, inTable = false;
    // pendingQueue y currentRow persisten entre páginas: una transacción puede tener sus líneas
    // de referencia/continuación cortadas justo al pasar a la página siguiente.
    for (const rawLine of lines) {
      const line = { y: rawLine.y, items: mergeSpacedNumbers(rawLine.items) };
      const texts = line.items.map(i => i.str.trim()).filter(Boolean);
      const joined = texts.join(' ');
      if (texts.includes('FECHA') && /TRANSACCI[OÓ]N/i.test(joined) && /D[ÉE]BITO/i.test(joined) && /CR[ÉE]DITO/i.test(joined) && /DESCRIPCI[OÓ]N/i.test(joined)) {
        for (const it of line.items) {
          const wt = it.str.trim();
          if (/^D[ÉE]BITO$/i.test(wt)) colDebito = it.transform[4];
          if (/^CR[ÉE]DITO$/i.test(wt)) colCredito = it.transform[4];
          if (/SALDO/i.test(wt)) colSaldo = colSaldo === null ? it.transform[4] : colSaldo;
        }
        inTable = true; pendingQueue = []; continue;
      }
      if (/^www\.|^Tel[ée]fono:|^P[áa]gina \d+ de \d+/i.test(joined)) { if (currentRow && pendingQueue.length) { currentRow.descParts.push(...pendingQueue); pendingQueue = []; } finalizeCurrent(); inTable = false; continue; }
      if (!inTable || colDebito === null || colCredito === null) continue;

      if (DATE_RE4.test(texts[0] || '')) {
        // este bloque de líneas "pendientes" (si hay más de 1): la última es la descripción de ESTA fila,
        // las anteriores son continuación de la fila ANTERIOR
        let descPrefixForThisRow = '';
        if (pendingQueue.length > 0) {
          descPrefixForThisRow = pendingQueue.pop();
          if (currentRow) currentRow.descParts.push(...pendingQueue);
        }
        finalizeCurrent();
        const mid = (colDebito + colCredito) / 2;
        const saldoThreshold = colSaldo !== null ? (colCredito + colSaldo) / 2 : Infinity;
        let debitoTok = null, creditoTok = null, saldoTok = null, documento = texts[1] || '';
        for (const it of line.items) {
          const t = it.str.trim();
          if (!t || t === texts[0] || t === documento) continue;
          if (/^[\d\s.,]*\d,\d{2}$/.test(t.replace(/^¢/, ''))) {
            const x = it.transform[4];
            if (x >= saldoThreshold) { saldoTok = t; continue; } // columna Saldo Diario: solo para el cuadre
            if (x < mid) debitoTok = t; else creditoTok = t;
          }
        }
        currentRow = {
          fecha: ddmmyyyyToDate(texts[0].replace(/-/g, '/')), documento,
          debitoVal: debitoTok !== null ? numLatin(debitoTok) : null,
          creditoVal: creditoTok !== null ? numLatin(creditoTok) : null,
          saldo: saldoTok !== null ? numLatin(saldoTok) : null,
          descParts: descPrefixForThisRow ? [descPrefixForThisRow] : []
        };
        pendingQueue = [];
        continue;
      }
      pendingQueue.push(joined);
    }
    if (currentRow && pendingQueue.length) currentRow.descParts.push(...pendingQueue);
    finalizeCurrent();
  }
  return { UNICA: rows };
}

// ==================== PARSER: BANCO POPULAR — "Cuenta Corriente Empresarial" (columna única Créditos/Débitos) ====================
// Formato distinto a parsePopularCorriente: una sola columna "Créditos/Débitos" con el monto precedido de "CRC"/"$"
// y signo "-" para débitos (en vez de 2 columnas separadas). Cada transacción ocupa varias líneas: la primera
// trae fecha+documento+inicio de descripción+monto+saldo en la misma línea; las siguientes son continuación de
// la descripción y/o del número de documento (sin fecha ni monto). Termina en "Resumen Consolidado".
function parsePopularEmpresarial(pageItemsList) {
  const DATE3_RE = /^\d{1,2}$/;
  const rows = [];
  let colMonto = null, colSaldo = null, colDoc = null, colDesc = null, inTable = false;
  let currentRow = null;
  function finalizeCurrent() {
    if (currentRow) {
      rows.push({
        fecha: currentRow.fecha, documento: currentRow.documento,
        debe: (currentRow.montoVal !== null && currentRow.montoVal > 0) ? currentRow.montoVal : '',
        haber: (currentRow.montoVal !== null && currentRow.montoVal < 0) ? Math.abs(currentRow.montoVal) : '',
        detalle: currentRow.descParts.join(' ').trim(), saldo: currentRow.saldo
      });
    }
    currentRow = null;
  }
  for (const items of pageItemsList) {
    const lines = groupByY(items, 3);
    for (const line of lines) {
      const texts = line.items.map(i => i.str.trim()).filter(Boolean);
      const joined = texts.join(' ');
      if (/^FECHA$/i.test(texts[0] || '') && /TRANSACCI[OÓ]N/i.test(joined) && /APLICACI[OÓ]N/i.test(joined) && /CR[ÉE]DITOS\/D[ÉE]BITOS/i.test(joined)) {
        for (const it of line.items) {
          const wt = it.str.trim();
          if (/^N[uú]mero$/i.test(wt)) colDoc = it.transform[4];
          if (/^Descripci[oó]n$/i.test(wt)) colDesc = it.transform[4];
          if (/^Cr[ée]ditos\/D[ée]bitos$/i.test(wt)) colMonto = it.transform[4];
          if (/^Saldo$/i.test(wt)) colSaldo = it.transform[4];
        }
        inTable = true; continue;
      }
      if (/^Resumen Consolidado$/i.test(joined)) { finalizeCurrent(); inTable = false; continue; }
      if (!inTable || colMonto === null) continue;
      // Línea de fecha: dos días de mes iguales (Fecha Transacción / Fecha Aplicación) seguidos de mes y año
      if (DATE3_RE.test(texts[0] || '') && /^[A-ZÑ]{3}$/i.test(texts[1] || '') && /^\d{4}$/.test(texts[2] || '')) {
        finalizeCurrent();
        const dia = parseInt(texts[0], 10);
        const mes = MESES_ES[texts[1].toUpperCase()];
        const anio = parseInt(texts[2], 10);
        const fecha = mes ? new Date(anio, mes - 1, dia) : null;
        let documento = '', descParts = [], montoTok = null, saldoTok = null;
        for (const it of line.items) {
          const t = it.str.trim();
          if (!t) continue;
          const x = it.transform[4];
          if (/^(CRC|\$|USD)$/i.test(t)) continue; // prefijo de moneda, el monto viene en el siguiente token
          if (x < colDesc - 20 && x >= (colDoc !== null ? colDoc - 5 : -Infinity)) { documento = documento ? documento + t : t; continue; }
          if (colMonto !== null && Math.abs(x - colMonto) < 40 && /^-?[\d,]+\.\d{2}$/.test(t)) { montoTok = t; continue; }
          if (colSaldo !== null && Math.abs(x - colSaldo) < 40 && /^-?[\d,]+\.\d{2}$/.test(t)) { saldoTok = t; continue; } // saldo: solo para el cuadre
          if (x >= colDesc - 5 && (colMonto === null || x < colMonto - 5)) descParts.push(t);
        }
        currentRow = { fecha, documento, montoVal: montoTok !== null ? numUS(montoTok) : null, descParts, saldo: saldoTok !== null ? numUS(saldoTok) : null };
        continue;
      }
      // Línea de continuación: solo texto en la zona de documento/descripción (sin fecha ni monto nuevo)
      if (currentRow) {
        for (const it of line.items) {
          const t = it.str.trim();
          if (!t) continue;
          const x = it.transform[4];
          if (colDesc !== null && x < colDesc - 20 && (colDoc === null || x >= colDoc - 5)) { currentRow.documento += t; continue; }
          if (colDesc !== null && x >= colDesc - 5) currentRow.descParts.push(t);
        }
      }
    }
  }
  finalizeCurrent();
  return { UNICA: rows };
}

// ==================== PARSER: CATHAY (PDF posicional, una línea por transacción) ====================
function parseCathay(pageItemsList, fullText) {
  const rows = [];
  const DATE_RE5 = /^\d{1,2}\/\d{1,2}$/;
  let corteYear = null, corteMonth = null;
  const perMatch = (fullText || '').match(/Del\s+\d{1,2}\/\d{1,2}\/(\d{4})/i);
  if (perMatch) corteYear = parseInt(perMatch[1], 10);
  const perMatch2 = (fullText || '').match(/Del\s+\d{1,2}\/(\d{1,2})\/\d{4}/i);
  if (perMatch2) corteMonth = parseInt(perMatch2[1], 10);

  // IMPORTANTE: 'cols' se detecta UNA SOLA VEZ para todo el documento (persiste entre páginas). El encabezado de
  // columnas solo aparece en la primera página de reportes largos; si 'cols' se reiniciara en cada página (como
  // pasaba antes de este fix), todas las transacciones de la página 2 en adelante se perdían silenciosamente
  // porque no había encabezado que las habilitara (bug real reportado: "Cathay no lee la totalidad del reporte").
  let cols = null;
  for (const items of pageItemsList) {
    const lines = groupByY(items, 3);
    for (const line of lines) {
      const texts = line.items.map(i => i.str.trim()).filter(Boolean);
      const joined = texts.join(' ');
      if (texts.includes('Fecha') && /Concepto/i.test(joined) && /Documento/i.test(joined) && /Referencia/i.test(joined) && /D[ée]bitos/i.test(joined) && /Cr[ée]ditos/i.test(joined)) {
        cols = {};
        for (const it of line.items) {
          const wt = it.str.trim();
          if (/^Fecha$/i.test(wt)) cols.fecha = it.transform[4];
          if (/^Concepto$/i.test(wt)) cols.concepto = it.transform[4];
          if (/^Documento$/i.test(wt)) cols.documento = it.transform[4];
          if (/^Referencia$/i.test(wt)) cols.referencia = it.transform[4];
          if (/^D[ée]bitos$/i.test(wt)) cols.debitos = it.transform[4];
          if (/^Cr[ée]ditos$/i.test(wt)) cols.creditos = it.transform[4];
          if (/^Saldo$/i.test(wt)) cols.saldo = it.transform[4];
        }
        continue;
      }
      if (!cols) continue;
      if (!DATE_RE5.test(texts[0] || '')) continue;
      const [dd, mm] = texts[0].split('/').map(Number);
      if (!corteYear) avisarUnaVez('anio-cathay', `No se encontró el periodo del estado («Del dd/mm/aaaa»): se supuso el año ${new Date().getFullYear()}. Revise las fechas.`);
      let year = corteYear || new Date().getFullYear();
      if (corteMonth && mm < corteMonth) year = year + 1; // por si el rango de fechas cruza fin de año
      const fecha = new Date(year, mm - 1, dd);
      const colEntries = Object.entries(cols).filter(([k]) => k !== 'fecha');
      let conceptoParts = [], documento = '', referencia = '', debitoTok = null, creditoTok = null, saldoTok = null;
      for (let k = 1; k < line.items.length; k++) {
        const it = line.items[k];
        const t = it.str.trim();
        if (!t) continue;
        const x = it.transform[4];
        if (/^[\d,]+\.\d{2}$/.test(t)) {
          let best = null, bestDist = Infinity;
          for (const [name, cx] of colEntries) { if (cx === undefined) continue; const d = Math.abs(x - cx); if (d < bestDist) { bestDist = d; best = name; } }
          if (best === 'debitos') debitoTok = t;
          else if (best === 'creditos') creditoTok = t;
          else if (best === 'saldo') saldoTok = t;   // solo para el cuadre
          continue;
        }
        let best = null, bestDist = Infinity;
        for (const [name, cx] of colEntries) { if (cx === undefined || name === 'debitos' || name === 'creditos' || name === 'saldo') continue; const d = Math.abs(x - cx); if (d < bestDist) { bestDist = d; best = name; } }
        if (best === 'documento') documento = t;
        else if (best === 'referencia') referencia = t;
        else conceptoParts.push(t);
      }
      const debitoVal = debitoTok !== null ? numUS(debitoTok) : null;
      const creditoVal = creditoTok !== null ? numUS(creditoTok) : null;
      rows.push({
        fecha, documento: documento || referencia,
        debe: (creditoVal !== null && creditoVal !== 0) ? creditoVal : '',
        haber: (debitoVal !== null && debitoVal !== 0) ? debitoVal : '',
        detalle: conceptoParts.join(' ').trim(), saldo: saldoTok !== null ? numUS(saldoTok) : null
      });
    }
  }
  return { UNICA: rows };
}

// ==================== PARSER: SCOTIABANK (Excel) ====================
function parseScotiabankRows(data2d) {
  let headerIdx = -1, colFecha = -1, colRef = -1, colDesc = -1, colDeb = -1, colCred = -1, colSaldoX = -1;
  for (let i = 0; i < data2d.length; i++) {
    const row = data2d[i].map(c => String(c === null || c === undefined ? '' : c).trim().toUpperCase());
    if (row[0] === 'FECHA' && row.some(c => c.startsWith('REFERENCIA')) && row.some(c => c.startsWith('DESCRIPCI')) && row.some(c => c.startsWith('DEBITO')) && row.some(c => c.startsWith('CREDITO'))) {
      headerIdx = i;
      colFecha = 0;
      colRef = row.findIndex(c => c.startsWith('REFERENCIA'));
      colDesc = row.findIndex(c => c.startsWith('DESCRIPCI'));
      colDeb = row.findIndex(c => c.startsWith('DEBITO'));
      colCred = row.findIndex(c => c.startsWith('CREDITO'));
      colSaldoX = row.findIndex(c => c.startsWith('SALDO') || c.startsWith('BALANCE'));
      break;
    }
  }
  if (headerIdx === -1) return [];
  const rows = [];
  for (let i = headerIdx + 1; i < data2d.length; i++) {
    const r = data2d[i];
    const rawFecha = String(r[colFecha] === undefined || r[colFecha] === null ? '' : r[colFecha]).trim();
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(rawFecha)) continue;
    const fecha = ddmmyyyyToDate(rawFecha);
    const documento = r[colRef] !== undefined && r[colRef] !== null ? String(r[colRef]).trim() : '';
    const detalle = r[colDesc] !== undefined && r[colDesc] !== null ? String(r[colDesc]).trim() : '';
    const debitoVal = numUS(r[colDeb]);
    const creditoVal = numUS(r[colCred]);
    rows.push({
      fecha, documento,
      debe: (creditoVal !== null && creditoVal !== 0) ? creditoVal : '',
      haber: (debitoVal !== null && debitoVal !== 0) ? debitoVal : '',
      detalle, saldo: colSaldoX >= 0 ? numFlex(r[colSaldoX]) : null
    });
  }
  return rows;
}
function parseScotiabank(workbook) {
  const out = { UNICA: [] };
  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    const data = hojaAFilas(ws);
    const rows = parseScotiabankRows(data);
    if (rows.length > 0) out.UNICA = out.UNICA.concat(rows);
  }
  if (out.UNICA.length === 0) return {};
  return out;
}

export { numUS, numLatin, numFlex, ddmmyyyyToDate, mesddToDate, expandItems, groupByY, detectBank, detectBankFromRows, BANK_LABELS,
  parseDavivienda, parsePromerica, parseBNCR_PDF, parseBNCR_CSV, parseDavibank, parseBCT, parseDaviviendaColumnar, parseBAC_PDF, parseBAC_XLSX,
  parseLafise, parseDavibank_XLSX, parseImprosa, parseBCR_XLSX, parseBCR_HTML, parseBCR_TarjetaCredito, parsePopularCorriente,
  parsePopularEmpresarial, parseCathay, parseScotiabank };
