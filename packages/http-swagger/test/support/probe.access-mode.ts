// Runs in a fresh node process (ts-node/esm): boots http-swagger with its package config and
// `http.swagger.access` chosen by argv, and prints what each caller gets from the docs paths.
import 'reflect-metadata';
import { resolve } from 'node:path';
import { DI, Injectable } from '@spinajs/di';
import { Forbidden } from '@spinajs/exceptions';
import { BasePolicy, ServerMiddleware } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { req } from '../common.js';
import { bootWithPackageConfig } from './package-config-boot.js';
import { SIGNED_IN } from './test-principal.js';
import '../../src/index.js';

/** Admits a request with `x-docs-key: k`, signed in or not. */
@Injectable(BasePolicy)
class DocsKeyPolicy extends BasePolicy {
  public isEnabled(): boolean {
    return true;
  }

  public async execute(request: Request): Promise<void> {
    if (request.headers['x-docs-key'] !== 'k') throw new Forbidden('the docs key is missing');
  }
}

/** Switched off, and refuses everyone. */
@Injectable(BasePolicy)
class DisabledDocsPolicy extends BasePolicy {
  public isEnabled(): boolean {
    return false;
  }

  public async execute(): Promise<void> {
    throw new Forbidden('the docs are closed');
  }
}

const ACCESS: Record<string, unknown> = {
  public: 'public',
  authenticated: 'authenticated',
  policy: { policy: DocsKeyPolicy.name },
  disabledPolicy: { policy: DisabledDocsPolicy.name },
  unknownPolicy: { policy: 'NoSuchDocsPolicy' },
};
const mode = process.argv[2];

// The package config resolves its folders under <root>/node_modules, as in an installed app.
process.env.WORKSPACE_ROOT_PATH = resolve(process.cwd(), '..', '..');

function print(out: unknown): never {
  process.stdout.write(`<<JSON\n${JSON.stringify(out)}\nJSON>>\n`);
  process.exit(0);
}

try {
  await bootWithPackageConfig((pkg, http) => ({ ...pkg, ...http, swagger: { ...pkg.swagger, ...http.swagger, access: ACCESS[mode] } }));
} catch (err) {
  print({ bootError: err instanceof Error ? err.message : String(err) });
}

async function status(path: string, accept: string, headers: Record<string, string>): Promise<number> {
  return (await req().get(path).set({ Accept: accept, ...headers }).send()).status;
}

const callers: Record<string, Record<string, string>> = { anonymous: {}, signedIn: { [SIGNED_IN]: 'u1' }, withKey: { 'x-docs-key': 'k' } };
const answers: Record<string, Record<string, number>> = {};
for (const [name, headers] of Object.entries(callers)) {
  answers[name] = {
    spec: await status('docs/swagger.json', 'application/json', headers),
    ui: await status('docs/', 'text/html', headers),
    // What a browser sends for a stylesheet and a script; a bare text/css would make a 404 answer a 406.
    uiAsset: await status('docs/ui/swagger-ui.css', 'text/css,*/*;q=0.1', headers),
    initScript: await status('docs/static/swagger-ui-init.js', '*/*', headers),
  };
}

print({ answers, principalMiddleware: (DI.getRegisteredTypes(ServerMiddleware) ?? []).some((t) => t.name === 'PrincipalMiddleware') });
