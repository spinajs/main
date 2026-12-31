import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { InvalidArgument } from '@spinajs/exceptions';
import { isPlainObject } from '@spinajs/util';
import { sha256 } from '@spinajs/util/crypto';

import type { EvidenceBundle, EvidenceSection } from './bundle.js';
import { controlsOf } from './controls.js';

const SECTION_ID = /^[a-z0-9][a-z0-9-]*$/;
// `index` is the listing's own name; the others are Windows device names, which no file can take.
const RESERVED = /^(index|con|prn|aux|nul|com[0-9]|lpt[0-9])$/;
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const cell = (text: string): string => text.replace(/[|[\]]/g, (c) => `\\${c}`).replace(/\r?\n/g, ' ');

function integrityGap(r: Record<string, unknown>): string | undefined {
  if (r.sealed === false) return 'not sealed';
  if (r.verified === false) return 'not verified';
  if (r.tampered === true) return 'tampered';
  if (r.complete === false) return 'incomplete';
  return undefined;
}

/** Trails a section could not read (`unreadable`), or, for `integrity`, not sealed, not verified, tampered or not verified to the end. */
function gapsOf(section: EvidenceSection): string[] {
  const data: unknown = section.data;
  if (isPlainObject(data) && Array.isArray(data.unreadable)) return data.unreadable.flatMap((u: unknown) => (isPlainObject(u) && typeof u.trail === 'string' ? [`${u.trail} unreadable`] : []));
  if (Array.isArray(data)) {
    return data.flatMap((r: unknown) => {
      const gap = isPlainObject(r) && typeof r.trail === 'string' ? integrityGap(r) : undefined;
      const where = isPlainObject(r) && typeof r.connection === 'string' ? ` on ${r.connection}` : '';
      return isPlainObject(r) && gap !== undefined ? [`${String(r.trail)}${where} ${gap}`] : [];
    });
  }
  return [];
}

/**
 * Whether a section with gaps still carries something: an event counted or listed, or a verified trail. A section whose
 * readable trails held no event is counted as read nothing, which says less than it may, never more.
 */
function carries(section: EvidenceSection): boolean {
  const data: unknown = section.data;
  if (Array.isArray(data)) return data.some((r: unknown) => isPlainObject(r) && r.verified === true);
  if (!isPlainObject(data)) return true;
  return Object.entries(data).some(([key, v]) => key !== 'unreadable' && ((typeof v === 'number' && v > 0) || (Array.isArray(v) && v.length > 0)));
}

function row(s: EvidenceSection): string {
  const gaps = gapsOf(s);
  const controls = gaps.length > 0 && !carries(s) ? 'no evidence' : controlsOf(s.id).map((c) => `${c.framework} ${c.id}`).join(', ') || '-';
  return `| [${cell(s.title)}](${s.id}.json) | ${s.sources.join(', ')} | ${controls} | ${cell(gaps.join(', ')) || '-'} |`;
}

function readme(bundle: EvidenceBundle): string {
  return [
    '# Compliance evidence',
    '',
    `Window: ${bundle.window.from.toISOString()} to ${bundle.window.to.toISOString()}. Generated ${bundle.generatedAt} from manifest ${bundle.manifestHash}${bundle.policyHash === undefined ? '' : ` and policy ${bundle.policyHash}`}.`,
    '',
    'This bundle is evidence for the controls listed below, collected from the application. It is not a certification and not an audit opinion.',
    '',
    'A section with gaps is evidence for its controls only for the trails it could read. A section that read nothing is marked no evidence and claims no control.',
    '',
    '| Section | Sources | Controls | Gaps |',
    '| --- | --- | --- | --- |',
    ...bundle.sections.map(row),
    '',
    ...(bundle.notes.length === 0 ? [] : ['## Not collected', '', ...bundle.notes.map((n) => `- ${cell(n)}`), '']),
    '`index.json` holds the SHA-256 of every file.',
    '',
  ].join('\n');
}

function checkIds(bundle: EvidenceBundle): void {
  const seen = new Set<string>();
  for (const { id } of bundle.sections) {
    // A section id names a file: one from a custom source must not reach outside `dir` or take another file's name.
    if (!SECTION_ID.test(id) || RESERVED.test(id)) throw new InvalidArgument(`compliance: section id ${JSON.stringify(id)} cannot name a file; use lower-case letters, digits and dashes, and not index or a device name`);
    if (seen.has(id)) throw new InvalidArgument(`compliance: two sections have the id ${JSON.stringify(id)}`);
    seen.add(id);
  }
}

/**
 * Writes `<section>.json` per section, `README.md` (the controls table) and `index.json` (window, hashes, sha256 per file,
 * notes) into `dir`, which must be missing or empty: a file left from an earlier bundle would read as part of this one.
 * `gaps` has one line per section with gaps, as the README lists them.
 */
export async function writeEvidence(bundle: EvidenceBundle, dir: string): Promise<{ readonly files: readonly string[]; readonly gaps: readonly string[] }> {
  checkIds(bundle);
  await mkdir(dir, { recursive: true });
  if ((await readdir(dir)).length > 0) throw new InvalidArgument(`compliance: ${dir} is not empty; write each bundle into a new directory`);
  const contents: Array<[string, string]> = [...bundle.sections.map((s): [string, string] => [`${s.id}.json`, json(s)]), ['README.md', readme(bundle)]];
  // `wx` refuses a file, or a link, that appeared after the check.
  for (const [file, text] of contents) await writeFile(join(dir, file), text, { encoding: 'utf8', flag: 'wx' });
  const index = {
    window: { from: bundle.window.from.toISOString(), to: bundle.window.to.toISOString() },
    generatedAt: bundle.generatedAt,
    manifestHash: bundle.manifestHash,
    ...(bundle.policyHash === undefined ? {} : { policyHash: bundle.policyHash }),
    files: contents.map(([file, text]) => ({ file, sha256: sha256(text) })),
    notes: bundle.notes,
  };
  await writeFile(join(dir, 'index.json'), json(index), { encoding: 'utf8', flag: 'wx' });
  const gaps = bundle.sections.map((s) => ({ id: s.id, found: gapsOf(s) })).filter((s) => s.found.length > 0);
  return { files: [...contents.map(([file]) => file), 'index.json'], gaps: gaps.map((s) => `${s.id}: ${s.found.join(', ')}`) };
}
