import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Manifest } from '@spinajs/manifest';
import type { DoctorContext } from './rule.js';

/** `package.json#spinajs.doctor.ownPackages` of the app; entries that are not non-empty strings are dropped. */
export function readOwnPackages(appRoot: string): string[] {
  const file = join(appRoot, 'package.json');
  if (!existsSync(file)) return [];
  try {
    const pkg = JSON.parse(readFileSync(file, 'utf8')) as { spinajs?: { doctor?: { ownPackages?: unknown } } } | null;
    const list = pkg?.spinajs?.doctor?.ownPackages;
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string' && p !== '') : [];
  } catch {
    return [];
  }
}

const escaped = (text: string): string => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

// `*` is any run of characters but `/`: `@acme/*` is every package of the scope, never a deeper path.
const patternOf = (pattern: string): RegExp => new RegExp(`^${pattern.split('*').map(escaped).join('[^/]*')}$`);

/** Whether a package is the app's own: the app itself, or a package `ownPackages` names. */
export function ownPackage(manifest: Manifest, ctx: Pick<DoctorContext, 'ownPackages'>): (name: string | undefined) => boolean {
  const patterns = (ctx.ownPackages ?? []).map(patternOf);
  return (name) => name !== undefined && (name === manifest.app.name || patterns.some((p) => p.test(name)));
}
