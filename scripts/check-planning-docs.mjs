#!/usr/bin/env node
// Read-only validation for the optional, private sibling Obsidian vault.
// This is a local command; CI must not require or publish the private vault.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vault = path.resolve(process.argv[2] || path.join(root, '..', 'glsoop-docs'));
const types = new Set(['Overview', 'Architecture', 'API Spec', 'Runbook', 'Checklist', 'Work Note', 'Archive']);
const states = new Set(['Draft', 'Review', 'Approved', 'Deprecated', 'Archived']);
const errors = [];
async function filesUnder(dir) {
  const files = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory() && !entry.name.startsWith('.')) files.push(...await filesUnder(file));
    else if (entry.isFile()) files.push(file);
  }
  return files;
}
async function exists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}
if (!await exists(vault)) throw new Error('Local documentation vault not found; pass its path explicitly.');
const all = await filesUnder(vault);
const candidates = all.filter(file => file.endsWith('.md') && (
  path.relative(vault, file).startsWith(`02_Planning${path.sep}`) ||
  path.relative(vault, file) === '03_Design/glsoop/codebase-feature-status-and-legacy-ledger-v1.md'
));
let links = 0;
for (const file of candidates) {
  const relative = path.relative(vault, file);
  const source = await fs.readFile(file, 'utf8');
  const header = source.split('\n---\n')[0].split('\n## ')[0];
  const field = name => header.match(new RegExp(`^- ${name}:\\s*([^\\n]+)`, 'm'))?.[1].replaceAll('`', '').trim();
  for (const name of ['문서 타입', '적용 범위', '대상 독자', '상태', '최종 업데이트', 'Owner', 'Canonical Path']) {
    if (!field(name)) errors.push(`${relative}: missing metadata ${name}`);
  }
  if (!types.has(field('문서 타입'))) errors.push(`${relative}: invalid document type`);
  if (!states.has(field('상태'))) errors.push(`${relative}: invalid document state`);
  if (field('Canonical Path') && field('Canonical Path') !== relative) errors.push(`${relative}: canonical path mismatch`);
  const text = source.replace(/```[^\n]*\n[\s\S]*?```/g, '');
  for (const line of text.split('\n').filter(line => line.trim().startsWith('|'))) {
    for (const match of line.matchAll(/\[\[[^\]]+\]\]/g)) {
      if (/(?<!\\)\|/.test(match[0])) errors.push(`${relative}: escape wikilink aliases in table cells or use Markdown links`);
    }
  }
  for (const match of text.matchAll(/!?\[\[([^\]\n]+)\]\]/g)) {
    const target = match[1].split('|')[0].replace(/\\$/, '').split('#')[0].trim();
    if (!target) continue;
    links += 1;
    const normalized = target.replace(/\.md$/, '');
    const base = target.startsWith('.') ? path.resolve(path.dirname(file), normalized) : path.join(vault, normalized);
    const found = await exists(base) || await exists(`${base}.md`) || (
      !target.includes('/') && all.some(item => path.basename(item).replace(/\.md$/, '') === normalized)
    );
    if (!found) errors.push(`${relative}: broken wikilink ${target}`);
  }
  for (const match of text.matchAll(/\[[^\]\n]*\]\(([^\n)]+)\)/g)) {
    let target = match[1].replace(/^<|>$/g, '').split('#')[0].trim();
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue;
    links += 1;
    target = decodeURIComponent(target);
    if (!await exists(path.resolve(path.dirname(file), target))) errors.push(`${relative}: broken relative link ${target}`);
  }
}
if (errors.length) {
  errors.forEach(error => console.error(error));
  process.exitCode = 1;
} else {
  console.log(`Planning docs OK: ${candidates.length} notes, ${links} local links, canonical metadata valid.`);
}
