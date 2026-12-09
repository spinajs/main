import { fileURLToPath } from 'node:url';
import type { Database, TemplateName } from './options.js';

// src/ in the repo and lib/ in the package are both one level below the package root.
export const TEMPLATES_ROOT = fileURLToPath(new URL('../templates/', import.meta.url));

export function layersOf(template: TemplateName, db: Database): string[] {
  if (template === 'api') return ['base', 'api'];
  const orm = ['base', 'orm', `db-${db}`];
  return template === 'full' ? [...orm, 'full'] : orm;
}
