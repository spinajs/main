import { createInterface } from 'node:readline/promises';
import { checkCombination, DATABASES, DEFAULT_DIRECTORY, DEFAULT_TEMPLATE, defaultDatabase, detectPackageManager, PACKAGE_MANAGERS, TEMPLATES, usesDatabase } from './options.js';
import type { CreateOptions, TemplateName } from './options.js';
import type { ParsedArgs } from './args.js';

export interface Asker {
  ask(question: string): Promise<string>;
  close(): void;
}

export function readlineAsker(input: NodeJS.ReadableStream = process.stdin, output: NodeJS.WritableStream = process.stdout): Asker {
  const rl = createInterface({ input, output });
  return { ask: (question) => rl.question(question), close: () => rl.close() };
}

async function choose<T extends string>(asker: Asker, label: string, choices: readonly T[], fallback: T): Promise<T> {
  for (;;) {
    const answer = (await asker.ask(`${label} (${choices.join(', ')}) [${fallback}]: `)).trim();
    if (answer === '') return fallback;
    const chosen = choices.find((choice) => choice === answer);
    if (chosen !== undefined) return chosen;
  }
}

async function confirm(asker: Asker, label: string): Promise<boolean> {
  for (;;) {
    const answer = (await asker.ask(`${label} (y/n) [y]: `)).trim().toLowerCase();
    if (answer === '' || answer === 'y' || answer === 'yes') return true;
    if (answer === 'n' || answer === 'no') return false;
  }
}

async function directoryAnswer(asker: Asker): Promise<string> {
  return (await asker.ask(`Project directory [${DEFAULT_DIRECTORY}]: `)).trim() || DEFAULT_DIRECTORY;
}

const answer = <T>(asker: Asker | undefined, question: (asker: Asker) => Promise<T>, fallback: T): Promise<T> => (asker ? question(asker) : Promise.resolve(fallback));

export async function resolveOptions(args: ParsedArgs, asker: Asker | undefined, env: NodeJS.ProcessEnv): Promise<CreateOptions> {
  if (args.template && args.db) checkCombination(args.template, args.db);
  const templateFallback: TemplateName = args.db && args.db !== 'none' ? 'api-orm' : DEFAULT_TEMPLATE;
  const detected = detectPackageManager(env.npm_config_user_agent);

  const directory = args.directory ?? (await answer(asker, directoryAnswer, DEFAULT_DIRECTORY));
  const template = args.template ?? (await answer(asker, (a) => choose(a, 'Template', TEMPLATES, templateFallback), templateFallback));
  const dbFallback = defaultDatabase(template);
  const db = args.db ?? (usesDatabase(template) ? await answer(asker, (a) => choose(a, 'Database', DATABASES.filter((d) => d !== 'none'), dbFallback), dbFallback) : dbFallback);
  checkCombination(template, db);
  const pm = args.pm ?? (await answer(asker, (a) => choose(a, 'Package manager', PACKAGE_MANAGERS, detected), detected));
  const install = args.install ?? (await answer(asker, (a) => confirm(a, 'Install dependencies now?'), true));
  const git = args.git ?? (await answer(asker, (a) => confirm(a, 'Create a git repository?'), true));
  return { directory, template, db, pm, install, git };
}
