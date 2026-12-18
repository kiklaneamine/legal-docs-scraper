/** Reject HTML pages disguised as .pdf, wrong content types and truncated files. */
export function validateDocument(body, contentType, ext) {
  const ct = String(contentType || '').toLowerCase();
  const start = body.subarray(0, 1024);
  const latin = start.toString('latin1');
  const textStart = body.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart().toLowerCase();
  const looksHtml =
    textStart.startsWith('<!doctype html') ||
    textStart.startsWith('<html') ||
    textStart.includes('<html>') ||
    textStart.startsWith('<?xml');

  if (body.length < 100) return { ok: false, status: 'too_small' };

  if (ext === '.pdf') {
    if (!start.includes(Buffer.from('%PDF-'))) {
      return { ok: false, status: looksHtml ? 'html_disguised_as_pdf' : 'bad_pdf_magic' };
    }
    if (ct && !/pdf|octet-stream|binary|force-download/.test(ct)) {
      return { ok: false, status: 'content_type_mismatch' };
    }
    return { ok: true, status: 'ok' };
  }

  if (ext === '.docx') {
    const isZip = latin.startsWith('PK\u0003\u0004');
    if (!isZip) return { ok: false, status: looksHtml ? 'html_disguised_as_doc' : 'bad_docx_magic' };
    if (ct && !/wordprocessing|zip|octet-stream|force-download/.test(ct)) {
      return { ok: false, status: 'content_type_mismatch' };
    }
    return { ok: true, status: 'ok' };
  }

  if (ext === '.doc') {
    const isOle = start.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
    const isDocx = latin.startsWith('PK\u0003\u0004');
    if (!isOle && !isDocx) return { ok: false, status: looksHtml ? 'html_disguised_as_doc' : 'bad_doc_magic' };
    if (ct && !/msword|wordprocessing|octet-stream|zip|force-download/.test(ct)) {
      return { ok: false, status: 'content_type_mismatch' };
    }
    return { ok: true, status: 'ok' };
  }

  return { ok: false, status: 'unsupported_extension' };
}
