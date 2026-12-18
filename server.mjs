#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAgent, answerQuestion, MODEL } from './lib/agent.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(ROOT, 'web');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, `http://${req.headers.host}`).pathname);
  const relative = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const file = path.resolve(WEB_DIR, relative);
  if (!file.startsWith(WEB_DIR + path.sep) && file !== path.join(WEB_DIR, 'index.html')) {
    sendJson(res, 403, { error: 'Accès refusé' });
    return;
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    sendJson(res, 404, { error: 'Fichier introuvable' });
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 64 * 1024) {
        reject(new Error('Requête trop volumineuse'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleAsk(req, res) {
  try {
    const body = JSON.parse(await readBody(req));
    const question = String(body.question || '').trim();
    if (!question) {
      sendJson(res, 400, { error: 'Question vide' });
      return;
    }
    const result = await answerQuestion(question, {
      topK: Math.min(Math.max(Number(body.topK) || 6, 1), 12),
      source: ['cndp', 'dgi', 'ompic'].includes(body.source) ? body.source : null,
      category: body.category ? String(body.category).slice(0, 80) : null,
    });
    sendJson(res, 200, {
      answer: result.answer,
      sources: result.sources,
      hits: result.hits.map((h) => ({ rank: h.rank, source: h.source, category: h.category, title: h.title, page: h.page, url: h.url, score: h.score })),
      disclaimer: result.disclaimer,
      model: result.model,
      stats: result.stats,
    });
  } catch (error) {
    sendJson(res, 500, { error: error.message || String(error) });
  }
}

async function main() {
  const { index, search } = loadAgent();
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
    if (req.method === 'GET' && pathname === '/api/status') {
      sendJson(res, 200, {
        ok: true,
        model: MODEL,
        documents: index.documents?.length || 0,
        chunks: search.size,
        terms: search.terms,
        sources: ['cndp', 'dgi', 'ompic'].map((s) => ({ source: s, documents: index.documents?.filter((d) => d.source === s).length || 0 })),
      });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/ask') {
      await handleAsk(req, res);
      return;
    }
    if (req.method === 'GET' && (pathname === '/' || pathname.startsWith('/index.html') || /\.(html|js|css|svg|ico)$/.test(pathname))) {
      serveStatic(req, res);
      return;
    }
    sendJson(res, 404, { error: 'Route introuvable' });
  });

  server.listen(PORT, HOST, () => {
    console.log(`\n  Assistant juridique pret : http://${HOST}:${PORT}\n  ${index.documents?.length || 0} documents / ${search.size} extraits / modele ${MODEL}\n`);
  });
}

main().catch((error) => {
  console.error(`[fatal] ${error.stack || error.message}`);
  process.exit(1);
});
