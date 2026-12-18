const STOPWORDS = new Set(`
  le la les de des du un une et ou est sont etait etaient ce cet cette ces se sa son ses son dans sur pour par avec
  que qui dont ou ou qu il elle ils elles nous vous je tu on ne pas plus moins au aux a l en y il ce que aussi bien
  il y a etre ete etant cette dernier premiere deuxieme article articles chapitre titre parties partie
  wa fi al a l f la li ma men 3la hada hadi hna fih fiha kayn kayna hiya howa lli 3la
`.trim().split(/\s+/));

export function tokenize(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length >= 2 && !STOPWORDS.has(token));
}

export function termFrequency(text) {
  const tf = {};
  for (const token of tokenize(text)) tf[token] = (tf[token] || 0) + 1;
  return tf;
}

/** In-memory BM25 over the chunks stored in legal_index.json. No external vector DB needed. */
export function createSearch(index) {
  const chunks = index.chunks || [];
  const N = chunks.length;
  const df = new Map();
  let totalLength = 0;

  for (const chunk of chunks) {
    totalLength += chunk.len || 0;
    for (const term of Object.keys(chunk.tf || {})) df.set(term, (df.get(term) || 0) + 1);
  }
  const avgLength = N ? totalLength / N : 1;
  const K1 = 1.5;
  const B = 0.75;

  function search(question, { topK = 6, source = null, category = null } = {}) {
    const terms = [...new Set(tokenize(question))];
    if (!terms.length) return [];
    const phrase = tokenize(question).join(' ');
    const scored = [];

    for (let i = 0; i < N; i += 1) {
      const chunk = chunks[i];
      if (source && chunk.source !== source) continue;
      if (category && chunk.category !== category) continue;
      let score = 0;
      for (const term of terms) {
        const tf = chunk.tf?.[term];
        if (!tf) continue;
        const seen = df.get(term) || 0;
        const idf = Math.log(1 + (N - seen + 0.5) / (seen + 0.5));
        const denominator = tf + K1 * (1 - B + B * ((chunk.len || 1) / avgLength));
        score += idf * (tf * (K1 + 1)) / denominator;
      }
      if (score <= 0) continue;
      if (phrase && tokenize(chunk.text).join(' ').includes(phrase)) score *= 1.35;
      scored.push({ ...chunk, score: Number(score.toFixed(3)), rank: scored.length + 1 });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).map((chunk, i) => ({ ...chunk, rank: i + 1 }));
  }

  return { search, size: N, terms: df.size };
}
