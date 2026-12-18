import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));

export const resolveProject = (...parts) => path.resolve(PROJECT_ROOT, ...parts);

// A browser-shaped UA is unfortunately required by DGI's F5 security layer:
// any UA containing "bot" gets HTTP 405. Other sources use the honest bot UA.
const DGI_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export const CONFIG = {
  userAgent: 'LegalDocsBot/1.0 (+https://example.org/legal-docs-bot; contact: legal-docs@example.org)',
  userAgentByHostSuffix: [
    { suffix: 'tax.gov.ma', value: DGI_BROWSER_UA, reason: "DGI/F5 returns 405 for bot UAs" },
  ],
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  acceptLanguage: 'fr-FR,fr;q=0.9,en;q=0.8',

  rate: {
    minMs: 1500,
    maxMs: 3000,
  },

  limits: {
    listingTimeoutMs: 20000,
    downloadTimeoutMs: 60000,
    retries: 3,
    backoffBaseMs: 1000,
    backoffMaxMs: 8000,
    maxHtmlBytes: 8 * 1024 * 1024,
    maxDocBytes: 80 * 1024 * 1024,
  },

  respectRobots: true,
  allowedHostSuffixes: ['cndp.ma', 'tax.gov.ma', 'ompic.ma'],
  allowedExtensions: ['.pdf', '.doc', '.docx'],

  follow: {
    enabled: true,
    maxPagesPerSource: 40,
    maxDepth: 1,
    // Only follow internal links that look like document listings / pagination.
    keywordRe: /loi|d.cret|d.lib|arr.t|circulaire|note|formulaire|imprim|guide|documentation|textes?|r.glement|proc.dure|prestation|tarif|page=|pagination|suite|suivant|next|archives?/i,
  },

  paths: {
    seeds: resolveProject('seeds.json'),
    legalDocs: resolveProject('legal_docs'),
    reports: resolveProject('reports'),
    manifest: resolveProject('manifest.json'),
    log: resolveProject('download_log.csv'),
  },
};

export const SOURCES = ['cndp', 'dgi', 'ompic'];
