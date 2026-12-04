import { parseArgs } from 'node:util';
import { DATABASES, oneOf, PACKAGE_MANAGERS, TEMPLATES, UsageError } from './options.js';
import type { Database, PackageManager, TemplateName } from './options.js';

export interface ParsedArgs {
  directory?: string;
  template?: TemplateName;
  db?: Database;
  pm?: PackageManager;
  install?: boolean;
  git?: boolean;
  yes: boolean;
  help: boolean;
  version: boolean;
}

// parseArgs' allowNegative arrived in Node 22.4 and the floor is 22.0, so the --no- flags are declared one by one.
const OPTIONS = {
  template: { type: 'string', short: 't' },
  db: { type: 'string' },
  pm: { type: 'string' },
  install: { type: 'boolean' },
  'no-install': { type: 'boolean' },
  git: { type: 'boolean' },
  'no-git': { type: 'boolean' },
  yes: { type: 'boolean', short: 'y' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
} as const;

function toggle(on: boolean | undefined, off: boolean | undefined, flag: string): boolean | undefined {
  if (on && off) throw new UsageError(`Use either --${flag} or --no-${flag}, not both.`);
  if (on) return true;
  return off ? false : undefined;
}

function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    // node's message goes on with advice about '--' that does not apply here
    throw new UsageError(`${(err as Error).message.split('. ')[0].replace(/\.$/, '')}.`);
  }
}

export function parseCliArgs(argv: string[]): ParsedArgs {
  const { values, positionals } = parse(argv);
  if (positionals.length > 1) {
    throw new UsageError(`Give one project directory, not ${positionals.length}: ${positionals.join(' ')}.`);
  }
  return {
    directory: positionals[0],
    template: values.template === undefined ? undefined : oneOf('template', values.template, TEMPLATES),
    db: values.db === undefined ? undefined : oneOf('database', values.db, DATABASES),
    pm: values.pm === undefined ? undefined : oneOf('package manager', values.pm, PACKAGE_MANAGERS),
    install: toggle(values.install, values['no-install'], 'install'),
    git: toggle(values.git, values['no-git'], 'git'),
    yes: values.yes ?? false,
    help: values.help ?? false,
    version: values.version ?? false,
  };
}

export const HELP_TEXT = `Usage: npm create spinajs@latest [directory] -- [options]

Creates a SpinaJS application in [directory] (default: spinajs-app).

Options:
  -t, --template <name>   api | api-orm | full                (default: api)
      --db <name>         sqlite | postgres | mysql | none    (default: sqlite for api-orm and full, none for api)
      --pm <name>         npm | pnpm | yarn                   (default: the one running this command)
      --no-install        do not install dependencies
      --no-git            do not create a git repository
  -y, --yes               ask nothing: use the default for every value no flag gives
  -h, --help              print this help
  -v, --version           print the version

Without a terminal, or with CI set, it asks nothing, as with --yes.
`;
