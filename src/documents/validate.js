'use strict';
const { inflateRawSync } = require('node:zlib');
const MB = 1024 * 1024;
function validateDocx(bytes) {
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (bytes.readUInt32LE(i) === 0x06054b50 && i + 22 + bytes.readUInt16LE(i + 20) === bytes.length) { end = i; break; }
  }
  if (end < 0) throw Error('Invalid DOCX archive.');
  const count = bytes.readUInt16LE(end + 10);
  let pos = bytes.readUInt32LE(end + 16), total = 0;
  const directoryStart = pos, names = new Set();
  if (count > 2000 || bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) ||
      bytes.readUInt16LE(end + 8) !== count || pos + bytes.readUInt32LE(end + 12) !== end) {
    throw Error('DOCX archive is too complex or has invalid directory bounds.');
  }
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || bytes.readUInt32LE(pos) !== 0x02014b50) throw Error('Invalid DOCX directory.');
    const size = bytes.readUInt32LE(pos + 24), compressed = bytes.readUInt32LE(pos + 20);
    const len = bytes.readUInt16LE(pos + 28), extra = bytes.readUInt16LE(pos + 30), comment = bytes.readUInt16LE(pos + 32);
    const flags = bytes.readUInt16LE(pos + 8), method = bytes.readUInt16LE(pos + 10), local = bytes.readUInt32LE(pos + 42);
    total += size;
    if (size > 10 * MB || total > 20 * MB || (flags & 1)) throw Error('Encrypted or oversized DOCX contents are unsupported.');
    if (pos + 46 + len + extra + comment > end || local + 30 > directoryStart || bytes.readUInt32LE(local) !== 0x04034b50) throw Error('Invalid DOCX entry bounds.');
    const name = bytes.subarray(pos + 46, pos + 46 + len).toString();
    if (names.has(name) || name.includes('..') || name.startsWith('/') || name.includes('\\')) throw Error('Invalid or duplicate DOCX entry name.');
    names.add(name);
    const dataStart = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (dataStart + compressed > directoryStart || ![0, 8].includes(method) || bytes.readUInt16LE(local + 8) !== method || (bytes.readUInt16LE(local + 6) & 1)) throw Error('Unsupported DOCX entry.');
    // Do not trust declared expanded sizes. A bounded inflate catches forged ZIP bombs
    // before the browser parser reads them; no archive entries are written to disk.
    const data = bytes.subarray(dataStart, dataStart + compressed);
    let expanded;
    try { expanded = method === 0 ? data : inflateRawSync(data, { maxOutputLength: Math.max(1, size) }); }
    catch { throw Error('Invalid or oversized DOCX compressed contents.'); }
    if (expanded.length !== size) throw Error('Invalid DOCX expanded size.');
    pos += 46 + len + extra + comment;
  }
  if (pos !== end) throw Error('Invalid DOCX directory bounds.');
  if (!names.has('word/document.xml')) throw Error('DOCX document content is missing.');
}
function validateDocument(name, input) {
  if (typeof name !== 'string' || name.length > 255) throw Error('Invalid filename.');
  const type = name.split('.').pop().toLowerCase();
  if (!['pdf', 'docx', 'txt', 'md'].includes(type)) throw Error('Choose PDF, DOCX, TXT or Markdown.');
  const bytes = Buffer.from(input instanceof ArrayBuffer ? new Uint8Array(input) : input || []);
  if (!bytes.length || bytes.length > 8 * MB) throw Error('Documents must be between 1 byte and 8 MB.');
  if (type === 'pdf' && bytes.subarray(0, 5).toString() !== '%PDF-') throw Error('Invalid PDF signature.');
  if (type === 'docx') validateDocx(bytes);
  return { type, bytes };
}
module.exports = { validateDocument };
