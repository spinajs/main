import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { InvalidArgument } from '@spinajs/exceptions';

import type { EvidenceBundle, EvidenceSection } from './bundle.js';
import { controlsOf } from './controls.js';

const SECTION_ID = /^[a-z0-9][a-z0-9-]*$/;
const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

function readme(bundle: EvidenceBundle): string {
  const rows = bundle.sections.map((s: EvidenceSection) => `| [${cell(s.title)}](${s.id}.json) | ${s.sources.join(', ')} | ${controlsOf(s.id).map((c) => `${c.framework} ${c.id}`).join(', ') || '-'} |`);
  return [
    '# Compliance evidence',
    '',
    `Window: ${bundle.window.from.toISOString()} to ${bundle.window.to.toISOString()}. Generated ${bundle.generatedAt} from manifest ${bundle.manifestHash}${bundle.policyHash === undefined ? '' : ` and policy ${bundle.policyHash}`}.`,
    '',
    'This bundle is evidence for the controls listed below, collected from the application. It is not a certification and not an audit opinion.',
    '',
    '| Section | Sources | Controls |',
    '| --- | --- | --- |',
    ...rows,
    '',
    ...(bundle.notes.length === 0 ? [] : ['## Not collected', '', ...bundle.notes.map((n) => `- ${cell(n)}`), '']),
    '`index.json` holds the SHA-256 of every file.',
    '',
  ].join('\n');
}

/** Writes `<section>.json` per section, `README.md` (the controls table) and `index.json` (window, hashes, sha256 per file, notes) into `dir`. */
export async function writeEvidence(bundle: EvidenceBundle, dir: string): Promise<{ readonly files: readonly string[] }> {
  // A section id names a file: one from a custom source must not reach outside `dir`.
  const unsafe = bundle.sections.find((s) => !SECTION_ID.test(s.id));
  if (unsafe !== undefined) throw new InvalidArgument(`compliance: section id ${JSON.stringify(unsafe.id)} cannot name a file; use lower-case letters, digits and dashes`);
  await mkdir(dir, { recursive: true });
  const contents: Array<[string, string]> = [...bundle.sections.map((s): [string, string] => [`${s.id}.json`, json(s)]), ['README.md', readme(bundle)]];
  for (const [file, text] of contents) await writeFile(join(dir, file), text, 'utf8');
  const index = {
    window: { from: bundle.window.from.toISOString(), to: bundle.window.to.toISOString() },
    generatedAt: bundle.generatedAt,
    manifestHash: bundle.manifestHash,
    ...(bundle.policyHash === undefined ? {} : { policyHash: bundle.policyHash }),
    files: contents.map(([file, text]) => ({ file, sha256: sha256(text) })),
    notes: bundle.notes,
  };
  await writeFile(join(dir, 'index.json'), json(index), 'utf8');
  return { files: [...contents.map(([file]) => file), 'index.json'] };
}
