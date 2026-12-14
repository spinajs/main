import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { appName, UsageError } from './options.js';
import type { CreateOptions, PackageManager } from './options.js';
import { appPackageJson, ownVersion } from './package-json.js';
import { layersOf, TEMPLATES_ROOT } from './templates.js';

export interface PmCommands {
  install: string;
  run: string;
  exec: string;
}

export const PM_COMMANDS: Record<PackageManager, PmCommands> = {
  npm: { install: 'npm install', run: 'npm run', exec: 'npx' },
  pnpm: { install: 'pnpm install', run: 'pnpm', exec: 'pnpm exec' },
  yarn: { install: 'yarn', run: 'yarn', exec: 'yarn' },
};

const ENV_EXAMPLE = '_env.example';

// npm leaves .gitignore, .npmrc and other dot files out of a published tarball, so templates spell them with '_'.
export const targetPath = (file: string): string =>
  file
    .split('/')
    .map((part) => (part.startsWith('_') ? `.${part.slice(1)}` : part))
    .join('/');

export const fillTokens = (text: string, tokens: Record<string, string>): string => text.replace(/\{\{(\w+)\}\}/g, (match, key: string) => tokens[key] ?? match);

export function envFrom(example: string, secret: () => string = () => randomBytes(32).toString('base64url')): string {
  return example.replace(/^(\w+_SECRET)=$/gm, (_line, key: string) => `${key}=${secret()}`);
}

function* walk(dir: string, prefix = ''): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const relative = prefix ? `${prefix}/${entry}` : entry;
    if (statSync(join(dir, entry)).isDirectory()) yield* walk(join(dir, entry), relative);
    else yield relative;
  }
}

export const occupied = (directory: string): boolean => {
  const root = resolve(directory);
  return existsSync(root) && readdirSync(root).length > 0;
};

export interface ScaffoldResult {
  root: string;
  files: string[];
}

export function scaffold(options: CreateOptions, version = ownVersion()): ScaffoldResult {
  const root = resolve(options.directory);
  if (occupied(root)) {
    throw new UsageError(`${options.directory} exists and is not empty. Pick a new directory.`);
  }
  // The resolved path, not the argument: `npm create spinajs .` names the app after the current directory.
  const name = appName(root);
  const pm = PM_COMMANDS[options.pm];
  const dbStart = options.db === 'postgres' || options.db === 'mysql' ? 'docker compose up -d\n' : '';
  const tokens = { name, template: options.template, install: pm.install, run: pm.run, exec: pm.exec, dbStart };
  const files = new Map<string, string>();
  let envExample = '';
  for (const layer of layersOf(options.template, options.db)) {
    const dir = join(TEMPLATES_ROOT, layer);
    for (const file of walk(dir)) {
      // a Windows checkout made before .gitattributes pinned LF still holds CRLF template files
      const text = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n');
      if (file === ENV_EXAMPLE) envExample += text;
      else files.set(targetPath(file), file.endsWith('.md') ? fillTokens(text, tokens) : text);
    }
  }
  files.set('.env.example', envExample);
  files.set('.env', envFrom(envExample));
  files.set('package.json', `${JSON.stringify(appPackageJson(options, version, name), null, 2)}\n`);
  // The configuration reads node_modules/@spinajs/*: pnpm's isolated layout hides transitive packages, Yarn PnP has no node_modules.
  if (options.pm === 'pnpm') files.set('.npmrc', 'node-linker=hoisted\n');
  if (options.pm === 'yarn') files.set('.yarnrc.yml', 'nodeLinker: node-modules\n');
  for (const [file, text] of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return { root, files: [...files.keys()].sort() };
}
