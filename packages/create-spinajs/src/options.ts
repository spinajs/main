export const TEMPLATES = ['api', 'api-orm', 'full'] as const;
export const DATABASES = ['sqlite', 'postgres', 'mysql', 'none'] as const;
export const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn'] as const;

export type TemplateName = (typeof TEMPLATES)[number];
export type Database = (typeof DATABASES)[number];
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

export interface CreateOptions {
  /** The directory to create, as given; its last segment names the package. */
  directory: string;
  template: TemplateName;
  db: Database;
  pm: PackageManager;
  install: boolean;
  git: boolean;
}

export const DEFAULT_DIRECTORY = 'spinajs-app';
export const DEFAULT_TEMPLATE: TemplateName = 'api';

/** A mistake in the command line: printed with the help text, exit code 2. */
export class UsageError extends Error {
  public name = 'UsageError';
}

export function oneOf<T extends string>(label: string, value: string, allowed: readonly T[]): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new UsageError(`Unknown ${label} "${value}". Use one of: ${allowed.join(', ')}.`);
  }
  return value as T;
}

export const usesDatabase = (template: TemplateName): boolean => template !== 'api';

export const defaultDatabase = (template: TemplateName): Database => (usesDatabase(template) ? 'sqlite' : 'none');

export function checkCombination(template: TemplateName, db: Database): void {
  if (!usesDatabase(template) && db !== 'none') {
    throw new UsageError(`--db ${db} needs a template with a database: use --template api-orm or --template full.`);
  }
  if (usesDatabase(template) && db === 'none') {
    throw new UsageError(`--template ${template} needs a database: use --db sqlite, postgres or mysql.`);
  }
}

export function detectPackageManager(userAgent: string | undefined): PackageManager {
  const name = userAgent?.split('/')[0];
  return name === 'pnpm' || name === 'yarn' ? name : 'npm';
}

export function appName(directory: string): string {
  const base = directory.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  const name = base
    .toLowerCase()
    .replace(/[^a-z0-9._~-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '');
  return name.slice(0, 214) || DEFAULT_DIRECTORY;
}
