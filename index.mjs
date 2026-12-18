#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG, PROJECT_ROOT, resolveProject } from './config.mjs';
import { extractDocument, chunkText } from './lib/extract.mjs';
import { termFrequency } from './lib/search.mjs';
import { writeJsonAtomic } from './lib/report.mjs';

const INDEX_FILE = resolveProject('legal_index.json');
const DOC_EXT = new Set(['.pdf', '.doc', '.docx']);

function parseArgs(argv) {
  const args = { limit: Infinity, source: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--limit') args.limit = Number(argv[++i]);
    else if (argv[i] === '--source') args.source = argv[++i];
    else if (argv[i] === '--help') {
      console.log('Usage: node index.mjs [--source dgi] [--limit 10]');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return args;
}

function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (DOC_EXT.has(path.extname(entry.name).toLowerCase()) && !entry.name.endsWith('.part')) out.push(full);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifestPath = CONFIG.paths.manifest;
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : [];
  const metaByPath = new Map(
    manifest
      .filter((row) => row.local_path)
      .map((row) => [String(row.local_path).replace(/\\/g, '/'), row])
  );

  let files = walk(CONFIG.paths.legalDocs).sort();
  if (args.source) files = files.filter((f) => f.includes(`${path.sep}${args.source}${path.sep}`));
  if (Number.isFinite(args.limit)) files = files.slice(0, args.limit);

  console.log(`Indexage de ${files.length} fichier(s)...`);
  const documents = [];
  const chunks = [];
  const failures = [];
  let docId = 0;

  for (const file of files) {
    const rel = path.relative(PROJECT_ROOT, file).replace(/\\/g, '/');
    const parts = rel.split('/');
    const meta = metaByPath.get(rel) || {};
    const source = meta.source || parts[1] || 'inconnu';
    const category = meta.category || parts[2] || 'divers';
    const title = meta.title || path.basename(file);
    const doc = {
      id: `doc-${docId}`,
      source,
      category,
      title,
      url: meta.url || '',
      local_path: rel,
      sha256: meta.sha256 || '',
      bytes: fs.statSync(file).size,
      ext: path.extname(file).toLowerCase(),
    };

    try {
      const extracted = await extractDocument(file);
      const textChunks = chunkText(extracted.pages);
      if (!textChunks.length) {
        failures.push({ local_path: rel, reason: 'no_text' });
        continue;
      }
      for (let i = 0; i < textChunks.length; i += 1) {
        const part = textChunks[i];
        chunks.push({
          id: `${doc.id}-c${i}`,
          doc_id: doc.id,
          source,
          category,
          title,
          url: doc.url,
          local_path: rel,
          sha256: doc.sha256,
          page: part.page,
          text: part.text,
          len: part.text.length,
          tf: termFrequency(part.text),
        });
      }
      doc.chunks = textChunks.length;
      documents.push(doc);
      docId += 1;
      if (documents.length % 25 === 0) console.log(`  ${documents.length}/${files.length} fichiers indexés...`);
    } catch (error) {
      failures.push({ local_path: rel, reason: String(error.message || error) });
      console.log(`  SKIP ${rel}: ${error.message}`);
    }
  }

  const index = {
    generated_at: new Date().toISOString(),
    documents,
    chunks,
    stats: {
      documents: documents.length,
      chunks: chunks.length,
      failed: failures.length,
      by_source: Object.fromEntries(
        ['cndp', 'dgi', 'ompic'].map((s) => [s, documents.filter((d) => d.source === s).length])
      ),
    },
    failures,
  };
  writeJsonAtomic(INDEX_FILE, index);
  console.log('\n=== INDEX READY ===');
  console.log(`Documents: ${documents.length} | chunks: ${chunks.length} | échecs: ${failures.length}`);
  console.log(`Par source: ${JSON.stringify(index.stats.by_source)}`);
  console.log(`Fichier: ${INDEX_FILE}`);
}

main().catch((error) => {
  console.error(`[fatal] ${error.stack || error.message}`);
  process.exit(1);
});
