import crypto from 'node:crypto';
import { CONFIG } from '../config.mjs';

const VOLATILE_PARAMS = /^(cacheid|id|_.*|utm_.*|fbclid|gclid|cb|t|st)$/i;

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseUrl(raw, base) {
  return new URL(String(raw).trim(), base || undefined);
}

/** Stable URL used for deduplication: no fragment, sorted query, no volatile tracking/cache params. */
export function normalizeUrl(raw, base) {
  const u = parseUrl(raw, base);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error(`Unsupported protocol: ${u.protocol}`);
  }
  u.hash = '';
  u.hostname = u.hostname.toLowerCase();
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) {
    u.port = '';
  }
  u.pathname = u.pathname.replace(/\/{2,}/g, '/');

  const pairs = [...u.searchParams.entries()]
    .filter(([key]) => !VOLATILE_PARAMS.test(key))
    .sort(([a], [b]) => a.localeCompare(b));
  u.search = '';
  for (const [key, value] of pairs) u.searchParams.append(key, value);
  return u.toString();
}

export function hostAllowed(u) {
  const host = u.hostname.toLowerCase();
  return CONFIG.allowedHostSuffixes.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  );
}

export function isAllowedDocUrl(raw, base) {
  let u;
  try {
    u = parseUrl(raw, base);
  } catch {
    return null;
  }
  if (!hostAllowed(u)) return null;
  const ext = docExtension(u.toString());
  if (!ext || !CONFIG.allowedExtensions.includes(ext)) return null;
  return { url: u.toString(), normalized: normalizeUrl(u.toString()), ext };
}

/** Extension is read from the decoded path, so `.PDF` and `%20` names work and `.pdf.crdownload` is rejected. */
export function docExtension(rawUrl) {
  let pathname;
  try {
    pathname = parseUrl(rawUrl).pathname;
  } catch {
    return null;
  }
  const decoded = safeDecode(pathname);
  const match = decoded.match(/\.(pdf|docx?)$/i);
  return match ? `.${match[1].toLowerCase()}` : null;
}

export function urlHash(normalizedUrl) {
  return crypto.createHash('sha256').update(normalizedUrl).digest('hex');
}

/** Human-readable fallback when the anchor text is just "Télécharger" / "Download". */
export function titleFromUrl(url) {
  const ext = docExtension(url);
  const base = safeDecode(parseUrl(url).pathname.split('/').pop() || '');
  const suffix = ext ? new RegExp(ext.replace('.', '\\.') + '$', 'i') : /\.(pdf|docx?)$/i;
  return base
    .replace(suffix, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/** Windows-safe filename with a short URL hash suffix to prevent collisions. */
export function localFilename(url, title, category, ext) {
  let name = '';
  try {
    name = safeDecode(parseUrl(url).pathname.split('/').pop() || '');
  } catch {
    name = '';
  }
  name = name.replace(/\+/g, ' ').replace(new RegExp(`${ext}$`, 'i'), '');
  if (!name || name.length < 3 || /^[.]+$/.test(name)) {
    name = (title || 'document').replace(/\s+/g, '-');
  }
  name = name
    .normalize('NFKD')
    .replace(/[<>:"\\|?*\u0000-\u001f]/g, '')
    .replace(/[’']/g, '')
    .replace(/[^A-Za-z0-9._\-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 110)
    .replace(/[._]+$/g, '');
  if (!name) name = 'document';
  return `${name}-${urlHash(url).slice(0, 8)}${ext}`;
}
