import { parseArgs } from 'node:util';

export const DEFAULT_HTTP_PORT = 8790;

export interface CliOptions {
  repo: string | undefined;
  http: boolean;
  port: number;
  index: string | undefined;
  cacheDir: string | undefined;
  siteOrigin: string | undefined;
  repoUrl: string | undefined;
  watch: boolean;
  /** undefined: neither flag given, the environment decides. */
  execute: boolean | undefined;
  printConfig: boolean;
  help: boolean;
}

export class CliUsageError extends Error {
  override name = 'CliUsageError';
}

export const USAGE = [
  'usage: spinajs-docs-mcp [options]',
  '  --repo <dir>          repository to index (default: the checkout this server lives in)',
  '  --http                serve Streamable HTTP on 127.0.0.1 instead of stdio',
  `  --port <n>            HTTP port (default ${String(DEFAULT_HTTP_PORT)}; 0 picks a free port)`,
  '  --index <file>        serve a prebuilt docs-index.json instead of the working tree (no watching)',
  '  --cache-dir <dir>     index cache folder (default docs-platform/local/.cache/index)',
  '  --site-origin <url>   docs site origin for "Source:" links (default: env DOCS_SITE_ORIGIN, else none)',
  '  --repo-url <url>      web URL for "GitHub:" links (default: the origin remote)',
  '  --no-watch            do not rebuild the index when docs/ changes',
  '  --no-execute          do not offer the execute (Code Mode) tool; or DOCS_MCP_EXECUTE=off',
  '  --print-config        print client configuration snippets and exit',
  '  --help                print this text',
].join('\n');

const OPTIONS = {
  repo: { type: 'string' },
  http: { type: 'boolean' },
  port: { type: 'string' },
  index: { type: 'string' },
  'cache-dir': { type: 'string' },
  'site-origin': { type: 'string' },
  'repo-url': { type: 'string' },
  'no-watch': { type: 'boolean' },
  execute: { type: 'boolean' },
  'no-execute': { type: 'boolean' },
  'print-config': { type: 'boolean' },
  help: { type: 'boolean' },
} as const;

export function parseCliArgs(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): CliOptions {
  const values = parseValues(argv);
  const siteOrigin = nonEmpty(values['site-origin']) ?? nonEmpty(env['DOCS_SITE_ORIGIN']);
  return {
    repo: values.repo,
    http: values.http ?? false,
    port: parsePort(values.port),
    index: values.index,
    cacheDir: values['cache-dir'],
    siteOrigin: siteOrigin?.replace(/\/+$/, ''),
    repoUrl: values['repo-url'],
    watch: values['no-watch'] !== true && values.index === undefined,
    execute: values['no-execute'] === true ? false : values.execute,
    printConfig: values['print-config'] ?? false,
    help: values.help ?? false,
  };
}

// Return type inferred from parseArgs, so each flag keeps its string/boolean type.
function parseValues(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], options: OPTIONS, strict: true }).values;
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
}

export function parsePort(text: string | undefined): number {
  if (text === undefined) return DEFAULT_HTTP_PORT;
  const port = Number(text);
  if (text.trim() === '' || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new CliUsageError(`--port must be an integer from 0 to 65535, got "${text}"`);
  }
  return port;
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === '' ? undefined : value.trim();
}
