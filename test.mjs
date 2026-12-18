#!/usr/bin/env node
/** Full offline + online verification suite. Run: npm test */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PROJECT_ROOT, CONFIG } from './config.mjs';
import { isAllowedDocUrl, normalizeUrl, hostAllowed, docExtension, localFilename, titleFromUrl, urlHash } from './lib/urls.mjs';
import { validateDocument } from './lib/validate.mjs';
import { tokenize, createSearch, termFrequency } from './lib/search.mjs';
import { chunkText, extractDocument } from './lib/extract.mjs';
import { writeCsv, appendCsv, writeJsonAtomic, DISCOVERY_COLUMNS, LOG_COLUMNS } from './lib/report.mjs';
import { answerQuestion, DISCLAIMER } from './lib/agent.mjs';

const at = (...p) => path.join(PROJECT_ROOT, ...p);
let passed = 0;
let failed = 0;
let skipped = 0;

async function check(name, fn) {
  try {
    await fn();
    console.log(`✅ PASS  ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`❌ FAIL  ${name} :: ${error.message || error}`);
    failed += 1;
  }
}
function skip(name, reason) {
  console.log(`⏭️  SKIP  ${name} :: ${reason}`);
  skipped += 1;
}

function walk(dir, predicate) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, predicate));
    else if (predicate(entry.name)) out.push(full);
  }
  return out;
}

console.log('\n=== 1/7 Syntaxe et structure ===');

await check('tous les fichiers .mjs passent node --check', () => {
  const files = walk(PROJECT_ROOT, (n) => n.endsWith('.mjs'));
  assert.ok(files.length >= 8, `${files.length} fichiers .mjs trouvés`);
  for (const file of files) execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
});

await check('fichiers du projet présents', () => {
  for (const f of ['package.json', 'package-lock.json', 'README.md', 'LICENSE', 'seeds.json', 'config.mjs',
    'discover.mjs', 'download.mjs', 'index.mjs', 'ask.mjs', 'server.mjs', 'web/index.html',
    '.opencode/agents/avocat.md']) {
    assert.ok(fs.existsSync(at(f)), `${f} manquant`);
  }
});

await check('skill OpenCode légal-consult présent dans le dépôt', () => {
  const skill = at('.opencode/skills/legal-consult/SKILL.md');
  assert.ok(fs.existsSync(skill), 'SKILL.md introuvable');
  const text = fs.readFileSync(skill, 'utf8');
  assert.match(text, /^---[\s\S]*?description:/, 'description frontmatter manquante');
  assert.match(text, /subagent/, 'méthode de délégation absente');
  assert.match(text, /ask\.mjs/, 'commande de consultation absente');
  assert.equal(text.includes('C:\\Users\\hl'), false, 'chemin absolu non portable dans le skill');
});

await check('package.json contient les scripts npm attendus', () => {
  const pkg = JSON.parse(fs.readFileSync(at('package.json'), 'utf8'));
  for (const s of ['discover', 'download', 'index', 'ask', 'chat:web', 'test']) assert.ok(pkg.scripts[s], `script ${s} manquant`);
});

console.log('\n=== 2/7 URLs et sécurité ===');

await check('extension .pdf / .PDF / .docx acceptée, .pdf.crdownload rejeté', () => {
  assert.equal(docExtension('https://www.cndp.ma/a.pdf'), '.pdf');
  assert.equal(docExtension('https://www.cndp.ma/a.PDF?x=1'), '.pdf');
  assert.equal(docExtension('https://www.cndp.ma/a.docx'), '.docx');
  assert.equal(docExtension('https://www.cndp.ma/a.pdf.crdownload'), null);
});

await check('allowlist : 3 domaines autorisés, externes rejetés', () => {
  assert.equal(hostAllowed(new URL('https://www.cndp.ma/x')), true);
  assert.equal(hostAllowed(new URL('https://www.tax.gov.ma/x')), true);
  assert.equal(hostAllowed(new URL('https://www.ompic.ma/x')), true);
  assert.equal(hostAllowed(new URL('https://evil.example/x.pdf')), false);
  assert.equal(isAllowedDocUrl('https://evil.example/x.pdf'), null);
  assert.equal(isAllowedDocUrl('https://www.cndp.ma/x.html'), null);
});

await check('normalizeUrl retire fragment, trie query, supprime CACHEID', () => {
  const a = normalizeUrl('https://www.tax.gov.ma/f.pdf?CACHEID=AAA&MOD=AJPERES#p2');
  const b = normalizeUrl('https://www.tax.gov.ma/f.pdf?MOD=AJPERES');
  assert.equal(a, b);
  assert.ok(!a.includes('CACHEID'));
  assert.ok(!a.includes('#'));
  assert.match(urlHash(a), /^[0-9a-f]{64}$/);
});

await check('noms de fichiers Windows-safe et titre de repli', () => {
  const name = localFilename('https://www.cndp.ma/a/Délibération%20n°236.pdf', 'Télécharger', 'deliberations', '.pdf');
  assert.ok(!/[<>:"\\|?*]/.test(name));
  assert.match(name, /\.pdf$/);
  assert.ok(titleFromUrl('https://www.cndp.ma/x/CNDP-Deliberation-D-02-2023.pdf').length > 5);
});

console.log('\n=== 3/7 Validation binaire ===');

await check('PDF réel accepté', () => {
  const body = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 65)]);
  assert.equal(validateDocument(body, 'application/pdf', '.pdf').status, 'ok');
});

await check('HTML déguisé en .pdf rejeté', () => {
  const body = Buffer.from(`<!doctype html><html><body>${'x'.repeat(200)}</body></html>`);
  assert.equal(validateDocument(body, 'text/html', '.pdf').status, 'html_disguised_as_pdf');
});

await check('magic bytes invalides et content-type incohérent rejetés', () => {
  assert.equal(validateDocument(Buffer.alloc(200, 65), 'text/plain', '.pdf').status, 'bad_pdf_magic');
  const body = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 65)]);
  assert.equal(validateDocument(body, 'text/html', '.pdf').status, 'content_type_mismatch');
});

await check('DOCX (PK\\x03\\x04) et DOC (OLE) acceptés', () => {
  const docx = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(200, 65)]);
  assert.equal(validateDocument(docx, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx').status, 'ok');
  const doc = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(200, 65)]);
  assert.equal(validateDocument(doc, 'application/msword', '.doc').status, 'ok');
});

console.log('\n=== 4/7 Recherche BM25 et extraction ===');

await check('tokenisation : accents normalisés, stopwords retirés', () => {
  const t = tokenize('La fiscalité et la TVA au Maroc');
  assert.ok(t.includes('fiscalite'));
  assert.ok(t.includes('tva'));
  assert.ok(!t.includes('la'));
  assert.ok(!t.includes('et'));
});

await check('BM25 classe le bon extrait en premier et respecte le filtre source', () => {
  const mk = (id, source, text) => ({ id, source, category: 'x', title: id, url: '', local_path: '', page: 1, text, len: text.length, tf: termFrequency(text) });
  const index = { chunks: [
    mk('a', 'cndp', 'transfert de donnees a l etranger cndp autorisation'),
    mk('b', 'dgi', 'remboursement tva fiscalite impot'),
    mk('c', 'ompic', 'marque brevet proprietaire industrielle'),
  ] };
  const s = createSearch(index);
  assert.equal(s.search('remboursement TVA')[0].id, 'b');
  assert.equal(s.search('marque brevet', { source: 'ompic' })[0].id, 'c');
  assert.equal(s.search('marque brevet', { source: 'dgi' }).length, 0);
});

await check('découpage en chunks garde le numéro de page', () => {
  const chunks = chunkText([{ page: 3, text: ('Article Fiscalité TVA. ').repeat(20) }], { maxChars: 300, overlap: 40 });
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.page === 3 && c.text.length >= 60));
});

await check('extraction réelle : 1 PDF + 1 DOCX + 1 DOC du corpus', async () => {
  const files = walk(at('legal_docs'), (n) => /\.(pdf|docx|doc)$/i.test(n));
  for (const ext of ['.pdf', '.docx', '.doc']) {
    const file = files.find((f) => f.toLowerCase().endsWith(ext));
    assert.ok(file, `aucun fichier ${ext} dans legal_docs`);
    const out = await extractDocument(file);
    assert.ok(out.text.length > 100, `${ext}: texte trop court (${out.text.length})`);
    assert.ok(out.pages.length >= 1, `${ext}: aucune page`);
  }
});

console.log('\n=== 5/7 Rapports, manifeste, discovery et index ===');

await check('CSV/JSON atomic helpers écrivent des données valides', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legal-test-'));
  const csv = path.join(dir, 'x.csv');
  writeCsv(csv, ['a', 'b'], [{ a: 'x,y', b: 'z' }]);
  appendCsv(csv, ['a', 'b'], [{ a: 'q', b: 'r' }]);
  const lines = fs.readFileSync(csv, 'utf8').trim().split(/\r?\n/);
  assert.equal(lines.length, 3);
  assert.ok(lines[1].includes('"x,y"'));
  const json = path.join(dir, 'x.json');
  writeJsonAtomic(json, { ok: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(json, 'utf8')), { ok: true });
});

await check('discovery_report.json : 367 docs, domaines autorisés, URL uniques', () => {
  const r = JSON.parse(fs.readFileSync(at('reports/discovery_report.json'), 'utf8'));
  assert.equal(r.mode, 'dry-run');
  assert.equal(r.documents.length, 367);
  assert.equal(new Set(r.documents.map((d) => d.normalized_url)).size, 367);
  for (const d of r.documents) {
    assert.ok(hostAllowed(new URL(d.url)), `hors allowlist: ${d.url}`);
    assert.ok(CONFIG.allowedExtensions.includes(d.ext), `extension refusée: ${d.ext}`);
    assert.ok(!d.url.includes('&amp;'), `entity non décodée: ${d.url}`);
  }
  const csv = fs.readFileSync(at('reports/discovery_report.csv'), 'utf8').trim().split(/\r?\n/);
  assert.equal(csv.length, 368);
  assert.equal(csv[0], DISCOVERY_COLUMNS.join(','));
});

await check('manifest.json / download_log.csv cohérents avec les fichiers', () => {
  const m = JSON.parse(fs.readFileSync(at('manifest.json'), 'utf8'));
  assert.equal(m.length, 367);
  const ok = m.filter((r) => r.status === 'ok');
  assert.equal(ok.length, 353);
  for (const row of ok) {
    assert.match(row.sha256, /^[0-9a-f]{64}$/);
    assert.ok(fs.existsSync(at(row.local_path)), `fichier manquant: ${row.local_path}`);
  }
  const lines = fs.readFileSync(at('download_log.csv'), 'utf8').trim().split(/\r?\n/);
  assert.equal(lines.length, 368);
  assert.equal(lines[0], LOG_COLUMNS.join(','));
});

await check('legal_index.json : 262 documents / 45 152 chunks / tf valides', () => {
  const idx = JSON.parse(fs.readFileSync(at('legal_index.json'), 'utf8'));
  assert.equal(idx.documents.length, 262);
  assert.equal(idx.chunks.length, 45152);
  const ids = new Set(idx.documents.map((d) => d.id));
  for (const c of idx.chunks.slice(0, 500)) {
    assert.ok(ids.has(c.doc_id), `doc_id orphelin: ${c.doc_id}`);
    assert.ok(Object.keys(c.tf).length > 0, `tf vide: ${c.id}`);
  }
  assert.deepEqual(idx.stats.by_source, { cndp: 18, dgi: 184, ompic: 60 });
});

console.log('\n=== 6/7 Agent RAG et interface web ===');

await check('réponse RAG : citation [n], source officielle, disclaimer', async () => {
  const result = await answerQuestion('Quel formulaire pour déposer une marque au Maroc ?', { source: 'ompic', topK: 3 });
  assert.ok(result.answer.includes('M1'), 'formulaire M1 absent de la réponse');
  assert.ok(result.sources.length > 0, 'aucune source retournée');
  assert.ok(result.sources[0].url.startsWith('https://www.ompic.ma/'), 'URL officielle absente');
  assert.ok(result.answer.includes(DISCLAIMER), 'disclaimer absent');
});

await check('interface web : /api/status répond', async () => {
  let res;
  try { res = await fetch('http://127.0.0.1:3000/api/status'); } catch { return skip('/api/status', 'serveur non démarré (npm run chat:web)'); }
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.ok(data.documents >= 262);
});

await check('interface web : GET / sert le HTML du chat', async () => {
  let res;
  try { res = await fetch('http://127.0.0.1:3000/'); } catch { return skip('GET /', 'serveur non démarré'); }
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /\/api\/ask/);
  assert.match(html, /Aide documentaire/);
  assert.match(html, /<option value="dgi">/);
});

await check('interface web : POST /api/ask renvoie réponse + sources', async () => {
  let res;
  try {
    res = await fetch('http://127.0.0.1:3000/api/ask', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'Quel formulaire pour déposer une marque ?', source: 'ompic', topK: 3 }),
    });
  } catch { return skip('POST /api/ask', 'serveur non démarré'); }
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.answer.includes('M1'));
  assert.ok(data.sources.length > 0);
  assert.ok(data.answer.includes(DISCLAIMER));
});

console.log('\n=== 7/7 Hygiène open-source ===');

await check('npm audit --omit=dev : 0 vulnérabilité', () => {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const out = execFileSync(npmCmd, ['audit', '--omit=dev', '--json'], { encoding: 'utf8', cwd: PROJECT_ROOT, stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  const audit = JSON.parse(out);
  assert.equal(audit.metadata.vulnerabilities.total, 0);
});

await check('.gitignore exclut node_modules, PDFs, index, ZIP, secrets', () => {
  const text = fs.readFileSync(at('.gitignore'), 'utf8');
  for (const pattern of ['node_modules/', 'legal_docs/', 'legal_index.json', '*.zip', '.env']) {
    assert.ok(text.includes(pattern), `${pattern} absent de .gitignore`);
  }
});

await check('aucune clé API ou secret dans le code source', () => {
  const files = walk(PROJECT_ROOT, (n) => /\.(mjs|json|md|html|ps1|bat)$/i.test(n));
  for (const file of files) {
    if (file.includes('node_modules') || file.includes('package-lock')) continue;
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!/sk-[A-Za-z0-9]{20,}/.test(text), `clé OpenAI dans ${file}`);
    assert.ok(!/ANTHROPIC_API_KEY\s*=\s*["'][^"']+/.test(text), `clé Anthropic dans ${file}`);
  }
});

console.log('\n========================================');
console.log(`RESULTAT : ${passed} PASS | ${failed} FAIL | ${skipped} SKIP`);
console.log('========================================\n');
process.exit(failed ? 1 : 0);
