import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { PROJECT_ROOT, resolveProject } from '../config.mjs';
import { createSearch } from './search.mjs';

const INDEX_FILE = resolveProject('legal_index.json');
export const MODEL = process.env.LEGAL_MODEL || 'opencode/big-pickle';
export const DISCLAIMER = '⚠️ Aide documentaire, pas un avis juridique. Vérifie le texte officiel et consulte un avocat.';

let cached = null;

export function loadAgent() {
  if (cached) return cached;
  if (!fs.existsSync(INDEX_FILE)) {
    throw new Error(`Index introuvable: ${INDEX_FILE}. Lance d'abord "npm run index".`);
  }
  const index = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
  cached = { index, search: createSearch(index) };
  return cached;
}

export function buildPrompt(question, hits) {
  const excerpts = hits.map((hit, i) => {
    const text = hit.text.length > 1100 ? `${hit.text.slice(0, 1100)} […]` : hit.text;
    return [
      `[${i + 1}] Source: ${hit.source.toUpperCase()} | Catégorie: ${hit.category} | Titre: ${hit.title}`,
      `Page: ${hit.page || '—'} | URL: ${hit.url || '—'}`,
      text,
    ].join('\n');
  }).join('\n\n---\n\n');

  return `Tu es un assistant de documentation juridique marocain. Réponds à la question en te basant UNIQUEMENT sur les extraits officiels ci-dessous.

RÈGLES STRICTES :
1. Cite chaque affirmation avec [n] (n = numéro de l'extrait).
2. Si la réponse n'est pas dans les extraits, dis exactement : "Je ne trouve pas cette information dans les documents indexés."
3. Ne spécule pas, n'invente aucun article de loi, aucun chiffre ni aucune date.
4. Termine toujours par cette phrase exacte : "${DISCLAIMER}"
5. Réponds en français (ou dans la langue de la question). Sois concis et précis.

EXTRAITS OFFICIELS :
${excerpts}

QUESTION : ${question}
`;
}

function callModel(prompt) {
  const command = `opencode run -m ${MODEL} --archived --format json`;
  const child = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/s', '/c', command], { cwd: PROJECT_ROOT, stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn('sh', ['-c', command], { cwd: PROJECT_ROOT, stdio: ['pipe', 'pipe', 'pipe'] });

  return new Promise((resolve, reject) => {
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { out += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { err += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(err.trim() || `opencode exit ${code}`));
      else resolve(out);
    });
    child.stdin.setEncoding('utf8');
    child.stdin.write(prompt);
    child.stdin.end();
  });
}

function parseModelOutput(output) {
  const texts = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === 'text' && event.part?.text) texts.push(event.part.text);
    } catch {
      /* ignore non-JSON lines */
    }
  }
  return texts.join('\n').trim();
}

/** Retrieval + LLM. Returns structured data usable by both CLI and web UI. */
export async function answerQuestion(question, options = {}) {
  const { search, index } = loadAgent();
  const hits = search.search(question, {
    topK: options.topK || 6,
    source: options.source || null,
    category: options.category || null,
  });
  if (!hits.length) {
    return { hits: [], answer: "Je ne trouve pas cette information dans les documents indexés.", sources: [], disclaimer: DISCLAIMER };
  }
  const prompt = buildPrompt(question, hits);
  let answer;
  try {
    answer = parseModelOutput(await callModel(prompt)) || '(réponse vide)';
  } catch (error) {
    answer = `(Erreur du modèle : ${error.message})`;
  }
  if (!answer.includes(DISCLAIMER)) answer += `\n\n${DISCLAIMER}`;

  const cited = new Set([...answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])));
  const sources = (cited.size ? hits.filter((h) => cited.has(h.rank)) : hits).map((h) => ({
    rank: h.rank,
    source: h.source,
    category: h.category,
    title: h.title,
    page: h.page,
    url: h.url,
    local_path: h.local_path,
    score: h.score,
  }));

  return {
    question,
    hits,
    answer,
    sources,
    disclaimer: DISCLAIMER,
    model: MODEL,
    stats: { documents: index.documents?.length || 0, chunks: search.size },
  };
}
