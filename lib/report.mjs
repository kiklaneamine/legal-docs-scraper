import fs from 'node:fs';
import path from 'node:path';

const csvCell = (value) => {
  const text = value == null ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function writeCsv(file, columns, rows) {
  const lines = [columns.join(','), ...rows.map((row) => columns.map((c) => csvCell(row[c])).join(','))];
  fs.writeFileSync(file, `${lines.join('\r\n')}\r\n`, 'utf8');
}

export function appendCsv(file, columns, rows) {
  const needsHeader = !fs.existsSync(file) || fs.statSync(file).size === 0;
  const lines = [
    ...(needsHeader ? [columns.join(',')] : []),
    ...rows.map((row) => columns.map((c) => csvCell(row[c])).join(',')),
  ];
  fs.appendFileSync(file, `${lines.join('\r\n')}\r\n`, 'utf8');
}

export function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export const DISCOVERY_COLUMNS = [
  'source', 'category', 'title', 'url', 'ext', 'found_on', 'status', 'date',
];
export const LOG_COLUMNS = [
  'source', 'url', 'title', 'local_path', 'sha256', 'status', 'date',
];

export function discoveryMarkdown(report, stats) {
  const lines = [
    '# Discovery report (dry-run)',
    '',
    `Generated: ${report.generated_at}`,
    `Documents found: **${report.documents.length}** (unique by normalized URL)`,
    '',
    '| Source | Pages fetched | Doc links | HTTP / other issues |',
    '|---|---:|---:|---|',
  ];
  for (const source of report.sources) {
    const s = stats[source] || {};
    const docs = report.documents.filter((d) => d.source === source).length;
    lines.push(`| ${source} | ${s.pagesOk ?? 0} | ${docs} | ${s.pagesFailed ?? 0} |`);
  }
  lines.push('', '> No document bodies were downloaded. Use `npm run download` after verification.', '');

  for (const source of report.sources) {
    lines.push(`## ${source.toUpperCase()}`, '');
    const docs = report.documents.filter((d) => d.source === source);
    if (!docs.length) {
      lines.push('_No document links found. Check seeds / use `--render` if content is JS-rendered._', '');
      continue;
    }
    lines.push('| Category | Title / anchor | Extension | URL |');
    lines.push('|---|---|---|---|');
    for (const d of docs) {
      const title = (d.title || '').replace(/\|/g, '\\|').slice(0, 90);
      lines.push(`| ${d.category} | ${title} | ${d.ext} | ${d.url} |`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}
