import { randomUUID } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import { BrowserWindow } from 'electron';
import { textDocument, type DocumentFormat, type TranscriptDocument } from '../../../src/realtime-subtitles/transcript';

const escape = (value: string) => value.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A small, fixed set of OOXML parts. As in scripts/translation-knowledge/skill-archive.mjs,
 * no path in the ZIP comes from the document or the filesystem. */
function pack(parts: Record<string, string>) {
  const files: Buffer[] = [], records: Buffer[] = [];
  let offset = 0;
  for (const [filename, content] of Object.entries(parts)) {
    const name = Buffer.from(filename), bytes = Buffer.from(content), data = deflateRawSync(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8); header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(bytes), 14); header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(name.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50); record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 30); record.writeUInt32LE(offset, 42);
    files.push(header, name, data); records.push(record, name);
    offset += header.length + name.length + data.length;
  }
  const directory = Buffer.concat(records), end = Buffer.alloc(22), count = Object.keys(parts).length;
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, directory, end]);
}

export function wordDocument({ title, rows }: TranscriptDocument) {
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const paragraph = (text: string, kind: 'title' | 'time' | 'text') => {
    const [size, tint, before, after] = kind === 'title' ? [34, '13222B', 0, 200] :
      kind === 'time' ? [19, '266966', 160, 50] : [22, '17212A', 0, 55];
    return `<w:p><w:pPr>${kind === 'text' ? '' : '<w:keepNext/>'}<w:spacing w:before="${before}" w:after="${after}"/></w:pPr>` +
      `<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Microsoft YaHei"/>${kind === 'text' ? '' : '<w:b/>'}<w:color w:val="${tint}"/><w:sz w:val="${size}"/></w:rPr>` +
      `<w:t xml:space="preserve">${escape(text)}</w:t></w:r></w:p>`;
  };
  const body = rows.map(row => paragraph(row.heading, 'time') + row.paragraphs.map(p => paragraph(p, 'text')).join('')).join('');
  return pack({
    '[Content_Types].xml': xml + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': xml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': xml + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      paragraph(title, 'title') + body + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1050" w:right="1134" w:bottom="1050" w:left="1134"/></w:sectPr></w:body></w:document>',
  });
}

export function printMarkup({ title, rows }: TranscriptDocument) {
  return `<!doctype html><html><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>${escape(title)}</title><style>
  @page{size:A4;margin:18mm 19mm}body{margin:0;color:#17212a;font:11pt/1.58 system-ui,sans-serif;overflow-wrap:anywhere}
  h1{font-size:18pt;margin:0 0 8mm}section{break-inside:avoid;margin:0 0 4mm}
  h2{font-size:9.5pt;color:#266966;break-after:avoid;margin:0 0 1mm}p{margin:0 0 1mm;white-space:pre-wrap}
  </style></head><body><h1>${escape(title)}</h1>` +
    rows.map(row => `<section><h2>${escape(row.heading)}</h2>${row.paragraphs.map(p => '<p>' + escape(p) + '</p>').join('')}</section>`).join('') +
    '</body></html>';
}

/** A one-off, in-memory, scriptless print surface. No transcript in URLs, temporary HTML or shared caches. */
async function pdfDocument(doc: TranscriptDocument) {
  const id = randomUUID();
  const win = new BrowserWindow({ show: false, skipTaskbar: true, focusable: false, webPreferences: {
    partition: 'transcript-print-' + id, nodeIntegration: false, contextIsolation: true, sandbox: true, javascript: false,
  } });
  const contents = win.webContents, { protocol } = contents.session;
  const url = 'https://print.invalid/' + id;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.session.setPermissionRequestHandler((_target, _permission, answer) => answer(false));
    protocol.handle('https', request => request.url === url
      ? new Response(printMarkup(doc), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } })
      : new Response('', { status: 403 }));
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Print timeout')), 60_000); });
    await Promise.race([win.loadURL(url), deadline]);
    return await Promise.race([contents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true }), deadline]);
  } finally {
    clearTimeout(timer);
    protocol.unhandle('https');
    if (!win.isDestroyed()) win.destroy();
  }
}

export async function renderDocument(doc: TranscriptDocument, format: DocumentFormat) {
  if (format === 'pdf') return pdfDocument(doc);
  if (format === 'docx') return wordDocument(doc);
  return textDocument(doc, format === 'md');
}
