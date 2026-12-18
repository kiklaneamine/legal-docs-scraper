#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'node-html-parser';
import { CONFIG, SOURCES, resolveProject } from './config.mjs';
import { SafeFetcher } from './lib/http.mjs';
import { hostAllowed, isAllowedDocUrl, docExtension, normalizeUrl, titleFromUrl } from './lib/urls.mjs';
import { writeCsv, writeJsonAtomic, discoveryMarkdown, DISCOVERY_COLUMNS } from './lib/report.mjs';

function parseArgs(argv) {
  const args = { probe: false, render: false, sources: [...SOURCES], out: CONFIG.paths.reports, maxPages: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--probe') args.probe = true;
    else if (arg === '--render') args.render = true;
    else if (arg === '--source') args.sources = [argv[++i]];
    else if (arg === '--out') args.out = path.resolve(argv[++i]);
    else if (arg === '--max-pages') args.maxPages = Number(argv[++i]);
    else if (arg === '--help') {
      console.log('Usage: node discover.mjs [--probe] [--render] [--source cndp|dgi|ompic] [--max-pages N] [--out DIR]');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  for (const source of args.sources) {
    if (!SOURCES.includes(source)) throw new Error(`Unknown source: ${source}`);
  }
  return args;
}

const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
const GENERIC_ANCHOR_RE = /^(télécharger|telecharger|download|pdf|lire|voir|en savoir plus|lien|document|cliquer ici)$/i;

async function renderWithPlaywright(url) {
  try {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ userAgent: CONFIG.userAgent });
      await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
      return await page.content();
    } finally {
      await browser.close();
    }
  } catch (error) {
    throw new Error(`Playwright fallback unavailable (install it with: npm i -D playwright && npx playwright install chromium): ${error.message}`);
  }
}

/** Collect document links from one HTML page, plus internal listing links to follow. */
function extract(html, baseUrl) {
  const root = parse(html, { comment: false });
  const pageTitle = clean(root.querySelector('title')?.text || '');
  const docs = [];
  const internal = [];

  const visit = (href, rawText, where, titleAttribute) => {
    if (!href) return;
    let absolute;
    try {
      absolute = new URL(String(href).trim(), baseUrl).toString();
    } catch {
      return;
    }
    const doc = isAllowedDocUrl(absolute, baseUrl);
    if (doc) {
      const text = clean(rawText);
      const title = (text && !GENERIC_ANCHOR_RE.test(text) && text)
        || clean(titleAttribute)
        || titleFromUrl(absolute)
        || pageTitle
        || path.basename(absolute);
      docs.push({ ...doc, title, found_on: baseUrl, link_type: where });
      return;
    }
    try {
      const u = new URL(absolute);
      if (!hostAllowed(u)) return;
      if (docExtension(u.toString())) return; // external/odd doc-like URL, skip
      if (/^\/(ar|en|es|zgh)(\/|$)/.test(u.pathname)) return; // language variants
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      internal.push({ url: absolute, title: clean(rawText) || pageTitle });
    } catch {
      /* ignore malformed links */
    }
  };

  for (const el of root.querySelectorAll('a[href], area[href]')) {
    visit(el.getAttribute('href'), el.getAttribute('title') || el.text, 'a');
  }
  for (const el of root.querySelectorAll('iframe[src], embed[src]')) {
    visit(el.getAttribute('src'), el.getAttribute('title') || el.getAttribute('name'), 'embed');
  }

  return { docs, internal, pageTitle };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const seeds = JSON.parse(fs.readFileSync(CONFIG.paths.seeds, 'utf8'));
  const fetcher = new SafeFetcher();
  const documents = new Map();
  const pageStats = {};
  const visited = new Set();

  for (const source of args.sources) {
    const seedList = seeds[source] || [];
    const seedHosts = new Set(seedList.map((seed) => new URL(seed.url).hostname.toLowerCase()));
    const queue = seedList.map((seed) => ({ ...seed, depth: 0, via: 'seed' }));
    const limit = args.maxPages ?? CONFIG.follow.maxPagesPerSource;
    const stats = { pagesOk: 0, pagesFailed: 0, skippedRobots: 0, docsFound: 0 };
    pageStats[source] = stats;
    let fetched = 0;

    while (queue.length && fetched < limit) {
      const item = queue.shift();
      let normalizedSeed;
      try {
        normalizedSeed = normalizeUrl(item.url);
      } catch {
        stats.pagesFailed += 1;
        continue;
      }
      if (visited.has(normalizedSeed)) continue;
      visited.add(normalizedSeed);
      fetched += 1;

      const response = await fetcher.request(item.url, { timeoutMs: CONFIG.limits.listingTimeoutMs });
      if (response.skipped === 'robots') {
        stats.skippedRobots += 1;
        console.log(`[${source}] robots disallowed: ${item.url}`);
        continue;
      }
      if (!response.ok) {
        stats.pagesFailed += 1;
        console.log(`[${source}] page ${response.status || 'ERR'} ${response.error || ''}: ${item.url}`);
        continue;
      }
      stats.pagesOk += 1;
      console.log(`[${source}] page OK (${response.status}) ${item.url}`);

      let html = response.text();
      if (args.render && (!/<a\b/i.test(html) || html.length < 800)) {
        try {
          html = await renderWithPlaywright(response.url);
          console.log(`[${source}] rendered with Playwright: ${response.url}`);
        } catch (error) {
          console.log(`[${source}] render failed: ${error.message}`);
        }
      }

      const { docs, internal, pageTitle } = extract(html, response.url);
      for (const doc of docs) {
        const key = doc.normalized;
        if (!documents.has(key)) {
          documents.set(key, {
            source,
            category: item.category || 'divers',
            seed_label: item.label || pageTitle,
            title: doc.title,
            url: doc.url,
            normalized_url: doc.normalized,
            ext: doc.ext,
            found_on: doc.found_on,
            link_type: doc.link_type,
            status: 'discovered',
            local_path: '',
            sha256: '',
            date: new Date().toISOString(),
          });
        } else {
          const existing = documents.get(key);
          if (existing.title.length < doc.title.length && doc.title.length < 160) existing.title = doc.title;
        }
      }
      stats.docsFound = documents.size;

      if (CONFIG.follow.enabled && item.depth < CONFIG.follow.maxDepth) {
        const candidates = internal
          .filter((link) => {
            const u = new URL(link.url);
            const haystack = `${link.title} ${u.pathname}`;
            if (!CONFIG.follow.keywordRe.test(haystack)) return false;
            if (!seedHosts.has(u.hostname.toLowerCase())) return false;
            if (link.title.length < 4) return false;
            if (u.pathname === '/' || /\/wps\/contenthandler\//i.test(u.pathname)) return false;
            if (/\/wps\/portal\/DGI-(Amz|Ar|Ang|Esp)(\/|$)/i.test(u.pathname)) return false;
            if (/\/wps\/portal\/DGI\/Accueil(\/|$)/i.test(u.pathname)) return false;
            if (/1dmy=|urile=|nm:oid:/i.test(u.search)) return false; // portal state URLs duplicate clean paths
            return true;
          })
          .sort((a, b) => a.url.localeCompare(b.url))
          .slice(0, 12);
        for (const link of candidates) {
          queue.push({ url: link.url, category: item.category, label: link.title, depth: item.depth + 1, via: 'follow' });
        }
      }
    }
  }

  const list = [...documents.values()].sort((a, b) =>
    a.source.localeCompare(b.source) || a.category.localeCompare(b.category) || a.title.localeCompare(b.title)
  );

  if (args.probe) {
    for (const doc of list) {
      const res = await fetcher.request(doc.url, {
        method: 'HEAD',
        timeoutMs: 15000,
        maxBytes: 1024,
        accept: '*/*',
      });
      const ct = res.headers.get('content-type');
      const len = res.headers.get('content-length');
      doc.probe = {
        status: res.status || null,
        content_type: ct || '',
        content_length: len ? Number(len) : null,
        note: res.error || res.skipped || '',
      };
    }
  }

  fs.mkdirSync(args.out, { recursive: true });
  const report = {
    generated_at: new Date().toISOString(),
    mode: 'dry-run',
    probe_enabled: args.probe,
    render_enabled: args.render,
    sources: args.sources,
    config_used: {
      rate_ms: [CONFIG.rate.minMs, CONFIG.rate.maxMs],
      respect_robots: CONFIG.respectRobots,
      follow_max_depth: CONFIG.follow.maxDepth,
      follow_max_pages_per_source: args.maxPages ?? CONFIG.follow.maxPagesPerSource,
      allowed_extensions: CONFIG.allowedExtensions,
    },
    documents: list,
    page_stats: pageStats,
    notes: fetcher.notes,
  };

  const jsonPath = path.join(args.out, 'discovery_report.json');
  const csvPath = path.join(args.out, 'discovery_report.csv');
  const mdPath = path.join(args.out, 'discovery_report.md');
  writeJsonAtomic(jsonPath, report);
  writeCsv(csvPath, DISCOVERY_COLUMNS, list);
  fs.writeFileSync(mdPath, discoveryMarkdown(report, pageStats), 'utf8');

  console.log('\n=== DRY-RUN SUMMARY ===');
  for (const source of args.sources) {
    const s = pageStats[source];
    const count = list.filter((d) => d.source === source).length;
    console.log(`${source.padEnd(6)} pages OK/Failed/Skipped: ${s.pagesOk}/${s.pagesFailed}/${s.skippedRobots}  | docs: ${count}`);
  }
  console.log(`TOTAL unique documents: ${list.length}`);
  console.log(`Reports: ${jsonPath}\n         ${csvPath}\n         ${mdPath}`);
  console.log('No document bodies were downloaded. Verify, then run: npm run download');
}

main().catch((error) => {
  console.error(`[fatal] ${error.stack || error.message}`);
  process.exit(1);
});
