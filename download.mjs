#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CONFIG, resolveProject } from './config.mjs';
import { SafeFetcher } from './lib/http.mjs';
import { isAllowedDocUrl, localFilename } from './lib/urls.mjs';
import { appendCsv, writeJsonAtomic, LOG_COLUMNS } from './lib/report.mjs';
import { validateDocument } from './lib/validate.mjs';

function parseArgs(argv) {
  const args = {
    source: null,
    category: null,
    limit: Infinity,
    report: path.join(CONFIG.paths.reports, 'discovery_report.json'),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source') args.source = argv[++i];
    else if (arg === '--category') args.category = argv[++i];
    else if (arg === '--limit') args.limit = Number(argv[++i]);
    else if (arg === '--report') args.report = path.resolve(argv[++i]);
    else if (arg === '--help') {
      console.log('Usage: node download.mjs [--source cndp|dgi|ompic] [--category guides] [--limit N] [--report FILE]');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function loadJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const report = loadJson(args.report, null);
  if (!report || !Array.isArray(report.documents)) {
    throw new Error(`Discovery report not found: ${args.report}. Run "npm run discover" first.`);
  }

  const manifest = loadJson(CONFIG.paths.manifest, []);
  const knownUrls = new Set(manifest.filter((r) => r.status === 'ok').map((r) => r.normalized_url || r.url));
  const knownHashes = new Map(manifest.filter((r) => r.sha256).map((r) => [r.sha256, r]));

  const selected = report.documents.filter((doc) => {
    if (args.source && doc.source !== args.source) return false;
    if (args.category && doc.category !== args.category) return false;
    if (!isAllowedDocUrl(doc.url)) return false;
    if (knownUrls.has(doc.normalized_url || doc.url)) return false;
    return true;
  }).slice(0, Number.isFinite(args.limit) ? args.limit : undefined);

  console.log(`Selected ${selected.length} document(s) from ${report.documents.length} discovered.`);
  const fetcher = new SafeFetcher();
  const tally = {};

  for (const doc of selected) {
    const result = await fetcher.request(doc.url, {
      timeoutMs: CONFIG.limits.downloadTimeoutMs,
      maxBytes: CONFIG.limits.maxDocBytes,
      accept: '*/*',
    });
    let record = {
      source: doc.source,
      url: doc.url,
      normalized_url: doc.normalized_url,
      title: doc.title,
      category: doc.category,
      local_path: '',
      sha256: '',
      bytes: 0,
      content_type: (result.headers.get?.('content-type') || '').slice(0, 120),
      status: 'ok',
      date: new Date().toISOString(),
    };

    if (result.skipped === 'robots') {
      record.status = 'skipped_robots';
    } else if (!result.ok || !result.body) {
      record.status = `http_error_${result.status || 'network'}`;
      record.note = result.error || '';
    } else {
      const ext = doc.ext || isAllowedDocUrl(doc.url)?.ext;
      const check = validateDocument(result.body, record.content_type, ext);
      if (!check.ok) {
        record.status = check.status;
        console.log(`  REJECT ${check.status}: ${doc.url}`);
      } else {
        const hash = sha256(result.body);
        const duplicate = knownHashes.get(hash);
        if (duplicate) {
          record.status = 'duplicate_hash';
          record.sha256 = hash;
          record.local_path = duplicate.local_path;
          console.log(`  DUP hash: ${doc.url}`);
        } else {
          const filename = localFilename(doc.url, doc.title, doc.category, ext);
          const relative = path.join('legal_docs', doc.source, doc.category || 'divers', filename);
          const absolute = resolveProject(relative);
          fs.mkdirSync(path.dirname(absolute), { recursive: true });
          const tmp = `${absolute}.part`;
          fs.writeFileSync(tmp, result.body);
          fs.renameSync(tmp, absolute);
          record.sha256 = hash;
          record.bytes = result.body.length;
          record.local_path = relative.replace(/\\/g, '/');
          knownUrls.add(doc.normalized_url || doc.url);
          knownHashes.set(hash, record);
          console.log(`  OK ${record.local_path}`);
        }
      }
    }

    tally[record.status] = (tally[record.status] || 0) + 1;
    manifest.push(record);
    writeJsonAtomic(CONFIG.paths.manifest, manifest);
    appendCsv(CONFIG.paths.log, LOG_COLUMNS, [record]);
  }

  console.log('\n=== DOWNLOAD SUMMARY ===');
  for (const [status, count] of Object.entries(tally)) console.log(`${status}: ${count}`);
  console.log(`Manifest: ${CONFIG.paths.manifest}\nLog: ${CONFIG.paths.log}`);
}

main().catch((error) => {
  console.error(`[fatal] ${error.stack || error.message}`);
  process.exit(1);
});
