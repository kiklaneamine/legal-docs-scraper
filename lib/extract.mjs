import fs from 'node:fs';
import path from 'node:path';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import mammoth from 'mammoth';
import WordExtractor from 'word-extractor';

const STANDARD_FONTS = new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url).href;

const tidy = (text) => String(text || '')
  .replace(/\u0000/g, '')
  .replace(/[ \t\u00a0]+/g, ' ')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

/** Returns { text, pages: [{ page, text }] } so citations can include a page number. */
export async function extractDocument(file) {
  const ext = path.extname(file).toLowerCase();

  if (ext === '.pdf') {
    const data = new Uint8Array(fs.readFileSync(file));
    // pdf.js emits harmless "TT: undefined function" font warnings; keep logs readable.
    const originals = { warn: console.warn, log: console.log, error: console.error };
    const noise = /Warning: TT:|Unknown command|Unable to load font data|getHexString/;
    const quiet = (...args) => { if (!noise.test(String(args[0]))) originals.warn(...args); };
    console.warn = quiet;
    console.log = (...args) => { if (!noise.test(String(args[0]))) originals.log(...args); };
    console.error = (...args) => { if (!noise.test(String(args[0]))) originals.error(...args); };
    try {
      const doc = await pdfjs.getDocument({ data, useSystemFonts: true, standardFontDataUrl: STANDARD_FONTS }).promise;
      const pages = [];
      try {
        for (let n = 1; n <= doc.numPages; n += 1) {
          const page = await doc.getPage(n);
          const content = await page.getTextContent();
          pages.push({ page: n, text: tidy(content.items.map((item) => item.str || '').join(' ')) });
        }
      } finally {
        if (typeof doc.cleanup === 'function') doc.cleanup();
        else if (typeof doc.destroy === 'function') await doc.destroy();
      }
      return { text: pages.map((p) => p.text).join('\n\n'), pages };
    } finally {
      console.warn = originals.warn;
      console.log = originals.log;
      console.error = originals.error;
    }
  }

  if (ext === '.docx') {
    const result = await mammoth.extractRawText({ path: file });
    const text = tidy(result.value);
    return { text, pages: [{ page: 1, text }] };
  }

  if (ext === '.doc') {
    const extracted = await new WordExtractor().extract(file);
    const text = tidy(extracted.getBody());
    return { text, pages: [{ page: 1, text }] };
  }

  throw new Error(`Unsupported extension: ${ext}`);
}

/** Chunk by page/paragraph, with a small overlap so answers are not cut mid-sentence. */
export function chunkText(pages, { maxChars = 1400, overlap = 160 } = {}) {
  const chunks = [];
  for (const { page, text } of pages) {
    if (!text || text.length < 40) continue;
    const paragraphs = text.split(/\n{2,}|\.(?=\s+[A-ZÀ-Ÿ])/).map((p) => p.trim()).filter(Boolean);
    let buffer = '';
    const flush = () => {
      const value = buffer.trim();
      if (value.length >= 60) chunks.push({ page, text: value });
      buffer = '';
    };
    for (const para of paragraphs) {
      if (buffer.length + para.length + 1 > maxChars && buffer.length >= 200) {
        const tail = buffer.slice(-overlap);
        flush();
        buffer = tail;
      }
      buffer += `${buffer ? ' ' : ''}${para}`;
    }
    flush();
  }
  return chunks;
}
