/**
 * Gerador de PDF 100% Offline (Zero Dependências) com todas as Cartas Brancas (Respostas)
 */
const fs = require('fs');
const path = require('path');

require('./public/js/cards-data.js');
const { CARD_PACKS, WHITE_CARDS } = globalThis.FDP_CARDS;

const packNames = Object.fromEntries(CARD_PACKS.map((p) => [p.id, p.name]));

// Converte string UTF-8 para bytes WinAnsi (ISO-8859-1) escapados para PDF
function pdfEscape(str) {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code > 255) code = 63; // '?'
    const ch = String.fromCharCode(code);
    if (ch === '\\' || ch === '(' || ch === ')') out += '\\' + ch;
    else if (code >= 32 && code <= 126) out += ch;
    else out += '\\' + code.toString(8).padStart(3, '0');
  }
  return out;
}

function wrapText(text, maxChars) {
  const words = text.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= maxChars) cur += ' ' + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// Monta linhas organizadas por pacote
const rows = [];
rows.push({ type: 'title', text: `F.D.P. (+18) - Lista Completa de Cartas de Resposta (${WHITE_CARDS.length} cartas)` });
rows.push({ type: 'spacer' });

let cardNum = 1;
for (const pack of CARD_PACKS) {
  const cards = WHITE_CARDS.filter((c) => c.pack === pack.id);
  if (cards.length === 0) continue;
  rows.push({ type: 'header', text: `${pack.name} (${cards.length} cartas)` });
  for (const c of cards) {
    const wrapped = wrapText(`${cardNum}. ${c.text}`, 82);
    wrapped.forEach((line, idx) => {
      rows.push({ type: 'card', text: idx === 0 ? line : '    ' + line });
    });
    cardNum++;
  }
  rows.push({ type: 'spacer' });
}

// Paginação A4 (595 x 842 pt)
const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN_X = 45;
const START_Y = 795;
const MIN_Y = 50;

const pages = [];
let currentStream = [];
let y = START_Y;

function newPage() {
  if (currentStream.length > 0) pages.push(currentStream.join('\n'));
  currentStream = [];
  y = START_Y;
}

for (const row of rows) {
  const step = row.type === 'title' ? 22 : row.type === 'header' ? 18 : row.type === 'spacer' ? 10 : 14;
  if (y - step < MIN_Y) newPage();

  if (row.type === 'spacer') {
    y -= step;
    continue;
  }

  const font = row.type === 'title' || row.type === 'header' ? '/F2' : '/F1';
  const size = row.type === 'title' ? 13 : row.type === 'header' ? 11 : 9.5;
  currentStream.push(`BT ${font} ${size} Tf ${MARGIN_X} ${y} Td (${pdfEscape(row.text)}) Tj ET`);
  y -= step;
}
if (currentStream.length > 0) pages.push(currentStream.join('\n'));

// Constrói estrutura PDF 1.4
const objects = [];
const addObj = (body) => {
  objects.push(body);
  return objects.length;
};

const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
const pagesPlaceholderId = addObj(''); // preenchido depois
const pageIds = [];

for (const streamStr of pages) {
  const contentId = addObj(`<< /Length ${Buffer.byteLength(streamStr, 'latin1')} >>\nstream\n${streamStr}\nendstream`);
  const pageId = addObj(
    `<< /Type /Page /Parent ${pagesPlaceholderId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
  );
  pageIds.push(pageId);
}

objects[pagesPlaceholderId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
const catalogId = addObj(`<< /Type /Catalog /Pages ${pagesPlaceholderId} 0 R >>`);

let pdf = '%PDF-1.4\n';
const offsets = [0];
for (let i = 0; i < objects.length; i++) {
  offsets.push(Buffer.byteLength(pdf, 'latin1'));
  pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
}

const xrefPos = Buffer.byteLength(pdf, 'latin1');
pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
for (let i = 1; i <= objects.length; i++) {
  pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
}
pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

const outPath = path.join(__dirname, 'Cartas_de_Resposta_FDP_18.pdf');
fs.writeFileSync(outPath, pdf, 'latin1');
console.log('PDF gerado:', outPath, 'Paginas:', pageIds.length, 'Cartas:', WHITE_CARDS.length);
