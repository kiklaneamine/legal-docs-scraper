#!/usr/bin/env node
import readline from 'node:readline/promises';
import { loadAgent, answerQuestion, MODEL, DISCLAIMER } from './lib/agent.mjs';

function parseArgs(argv) {
  const args = { topK: 6, source: null, category: null, raw: false, interactive: false, question: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--top-k') args.topK = Number(argv[++i]);
    else if (arg === '--source') args.source = argv[++i];
    else if (arg === '--category') args.category = argv[++i];
    else if (arg === '--raw') args.raw = true;
    else if (arg === '--interactive' || arg === '-i') args.interactive = true;
    else if (arg === '--help') {
      console.log('Usage: node ask.mjs ["question"] [--top-k 6] [--source dgi] [--category guides] [--raw] [-i]');
      process.exit(0);
    } else args.question += `${args.question ? ' ' : ''}${arg}`;
  }
  return args;
}

function printSources(sources) {
  if (!sources.length) return;
  console.log('\n--- Sources ---');
  for (const hit of sources) {
    console.log(`[${hit.rank}] ${hit.source.toUpperCase()} / ${hit.category} — ${hit.title}${hit.page ? ` (p. ${hit.page})` : ''}`);
    if (hit.url) console.log(`    ${hit.url}`);
    console.log(`    ${hit.local_path}`);
  }
}

async function runQuestion(search, args, question) {
  if (args.raw) {
    const hits = search.search(question, { topK: args.topK, source: args.source, category: args.category });
    if (!hits.length) console.log("Aucun extrait pertinent trouvé dans l'index.");
    for (const hit of hits) {
      console.log(`\n[${hit.rank}] ${hit.source.toUpperCase()} / ${hit.category} — ${hit.title} (score ${hit.score}, page ${hit.page || '—'})`);
      console.log(hit.url);
      console.log(hit.text);
    }
    return;
  }
  const result = await answerQuestion(question, args);
  console.log(`\nQuestion: ${question}\n`);
  console.log(result.answer);
  if (!result.answer.includes(DISCLAIMER)) console.log(`\n${DISCLAIMER}`);
  printSources(result.sources);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { search, index } = loadAgent();
  console.log(`Index: ${index.documents?.length || 0} documents / ${search.size} extraits / ${search.terms} termes (modèle: ${MODEL})`);

  if (args.interactive || !args.question) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log('Mode interactif. Tape "quit" pour sortir.\n');
    while (true) {
      const question = (await rl.question('Toi > ')).trim();
      if (!question || ['quit', 'exit', 'q'].includes(question.toLowerCase())) break;
      await runQuestion(search, args, question);
      console.log('');
    }
    rl.close();
    return;
  }

  await runQuestion(search, args, args.question);
}

main().catch((error) => {
  console.error(`[fatal] ${error.stack || error.message}`);
  process.exit(1);
});
