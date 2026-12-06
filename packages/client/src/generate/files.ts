import { emitClient, type GenerateClientOptions } from '../generate.js';
import { emitKeys } from './hooks/keys.js';
import { emitReactContext } from './hooks/react.js';
import { emitSocketHooks, emitSwrSocketHooks } from './hooks/socket.js';
import { emitSwr } from './hooks/swr.js';
import { emitQueries, emitReactQuery } from './hooks/react-query.js';
import { hookRoutes, type HookRoute } from './hooks/shared.js';
import { siblingPath, siblingSpecifier, type SiblingImports } from './companion.js';
import { buildClientModel, type ClientModel } from './model.js';
import type { GeneratorDiagnostic } from './zod/diagnostics.js';
import { emitMocks } from './mocks.js';
import { emitMsw } from './msw.js';
import { emitZod } from './zod/emit.js';
import { emitNext } from './next.js';
import { emitServer } from './server.js';

export interface GeneratedFile {
  /** Relative to the directory of the client file. */
  path: string;
  /** `client` files start with `'use client'`; `server-safe` files import neither React nor a `client` file. */
  environment: 'client' | 'server-safe';
  contents: string;
  /** What the emitter could not reproduce of the server's validation. */
  diagnostics?: GeneratorDiagnostic[];
}

export interface ZodOptions {
  mini?: boolean;
  /** Adds lenient reply schemas, `replySchemas` and `zodReplies`. */
  replies?: boolean;
  unsupported?: 'warn' | 'error';
}

export interface GenerateClientFilesOptions extends GenerateClientOptions, SiblingImports {
  hooks?: ('react-query' | 'swr')[];
  zod?: boolean | ZodOptions;
  models?: boolean;
  socketHooks?: boolean;
  /** First segment of every query key and cache tag, default `spinajs`. */
  keyPrefix?: string;
  /** Writes `client.server.ts`, with `createServerAppClient` for Server Components and loaders. */
  server?: boolean;
  /** Writes `client.next.ts`, with Next.js cache tags and revalidation helpers; implies `server` and writes `client.keys.ts`. */
  next?: boolean;
  /** Writes `<basename>.mocks.ts`: schema-driven mock data and a typed fake client, imported by no other generated file. */
  mocks?: boolean;
  /** Writes `<basename>.msw.ts`: one MSW handler per route, answering with the data of `<basename>.mocks.ts`; needs `mocks`. */
  msw?: boolean;
}

type HooksTarget = NonNullable<GenerateClientFilesOptions['hooks']>[number];

const HOOKS_TARGET_SET: Record<HooksTarget, true> = { 'react-query': true, swr: true };

const HOOKS_TARGETS = Object.keys(HOOKS_TARGET_SET) as HooksTarget[];

export type GeneratorTarget = HooksTarget | 'zod' | 'models' | 'socket-hooks' | 'server' | 'next' | 'mocks' | 'msw';

/** Whether each target's emitter has landed; the CLI refuses a requested target that is not available. */
export const GENERATOR_TARGETS: Readonly<Record<GeneratorTarget, { readonly available: boolean }>> = {
  'react-query': { available: true },
  swr: { available: true },
  zod: { available: true },
  models: { available: true },
  'socket-hooks': { available: true },
  server: { available: true },
  next: { available: true },
  mocks: { available: true },
  msw: { available: true },
};

// `hookRoutes` is built once, so every hooks file prints the same routes.
type EmitOptions = GenerateClientFilesOptions & { basename: string; hookRoutes: HookRoute[] };

type Emitter = (model: ClientModel, options: EmitOptions) => Promise<GeneratedFile[]>;

const zodFile: Emitter = (model, options) => {
  const { contents, diagnostics } = emitZod(model, typeof options.zod === 'object' ? options.zod : {}, siblingSpecifier(options));
  return Promise.resolve([{ path: siblingPath(options, '.zod'), environment: 'server-safe', contents, diagnostics }]);
};

const keysFile: Emitter = (model, options) => Promise.resolve([{ path: siblingPath(options, '.keys'), environment: 'server-safe', contents: emitKeys(model, options) }]);

// Both hook libraries read these two files, so they are written once whichever libraries are requested.
const hooksShared: Emitter = async (model, options) => [
  ...(await keysFile(model, options)),
  { path: siblingPath(options, '.react'), environment: 'client', contents: emitReactContext(model, options) },
];

const swrFile: Emitter = (model, options) => Promise.resolve([{ path: siblingPath(options, '.swr'), environment: 'client', contents: emitSwr(model, options.hookRoutes, options) }]);

const reactQuery: Emitter = (model, options) =>
  Promise.resolve([
    { path: siblingPath(options, '.queries'), environment: 'server-safe', contents: emitQueries(model, options.hookRoutes, options) },
    { path: siblingPath(options, '.react-query'), environment: 'client', contents: emitReactQuery(model, options.hookRoutes, options) },
  ]);

// Their own files, not the hooks files: both libraries share the event and stream hooks, which an app using both would otherwise get twice.
const socketHooksFiles: Emitter = (model, options) =>
  Promise.resolve([
    { path: siblingPath(options, '.socket'), environment: 'client', contents: emitSocketHooks(model, options) },
    ...(options.hooks?.includes('swr') ? [{ path: siblingPath(options, '.socket-swr'), environment: 'client' as const, contents: emitSwrSocketHooks(model, options) }] : []),
  ]);

const serverFile: Emitter = (model, options) => Promise.resolve([{ path: siblingPath(options, '.server'), environment: 'server-safe', contents: emitServer(model, options) }]);

const nextFile: Emitter = (model, options) => Promise.resolve([{ path: siblingPath(options, '.next'), environment: 'server-safe', contents: emitNext(model, options) }]);

const mocksFile: Emitter = (model, options) => {
  const { contents, diagnostics } = emitMocks(model, siblingSpecifier(options));
  return Promise.resolve([{ path: siblingPath(options, '.mocks'), environment: 'server-safe', contents, diagnostics }]);
};

const mswFile: Emitter = (model, options) => {
  const { contents, diagnostics } = emitMsw(model, siblingSpecifier(options), siblingSpecifier(options, '.mocks'));
  return Promise.resolve([{ path: siblingPath(options, '.msw'), environment: 'server-safe', contents, diagnostics }]);
};

// The targets that write their own files; `models` adds to client.ts.
const COMPANIONS: Partial<Record<GeneratorTarget, Emitter>> = { 'react-query': reactQuery, swr: swrFile, zod: zodFile, 'socket-hooks': socketHooksFiles, server: serverFile, next: nextFile, mocks: mocksFile, msw: mswFile };

export function requestedTargets(options: GenerateClientFilesOptions): GeneratorTarget[] {
  const requested: Record<GeneratorTarget, boolean> = {
    'react-query': options.hooks?.includes('react-query') ?? false,
    swr: options.hooks?.includes('swr') ?? false,
    zod: !!options.zod,
    models: !!options.models,
    'socket-hooks': !!options.socketHooks,
    server: !!options.server || !!options.next,
    next: !!options.next,
    mocks: !!options.mocks,
    msw: !!options.msw,
  };
  return (Object.keys(GENERATOR_TARGETS) as GeneratorTarget[]).filter((t) => requested[t]);
}

function checkOptions(options: GenerateClientFilesOptions): void {
  const hooks: readonly string[] = options.hooks ?? [];
  const unknown = hooks.find((h) => !(HOOKS_TARGETS as readonly string[]).includes(h));
  if (unknown !== undefined) throw new Error(`generateClientFiles: unknown hooks target '${unknown}'; use ${HOOKS_TARGETS.join(' or ')}`);
  const twice = hooks.find((h, i) => hooks.indexOf(h) !== i);
  if (twice !== undefined) throw new Error(`generateClientFiles: hooks target '${twice}' is listed twice`);
  if (options.msw && !options.mocks) throw new Error('generateClientFiles: msw needs mocks, because the handlers are generated from the mocks');
  if (options.socketHooks && hooks.length === 0) throw new Error('generateClientFiles: socketHooks needs hooks, which pick the flavour of the socket hooks');
  if (options.socketHooks && options.includeSocket === false) throw new Error('generateClientFiles: socketHooks needs the socket contracts, which includeSocket: false leaves out of client.ts');
  if (options.keyPrefix === '') throw new Error('generateClientFiles: keyPrefix must not be empty');
  if (options.fileExtension === '.mts' && options.importExtension === 'none') {
    throw new Error("generateClientFiles: importExtension 'none' needs fileExtension '.ts'; TypeScript does not resolve an extensionless import to .mts");
  }
}

export function assertUniquePaths(files: GeneratedFile[]): void {
  const twice = files.find((f, i) => files.findIndex((g) => g.path === f.path) !== i);
  if (twice) throw new Error(`generateClientFiles: two emitters write ${twice.path}`);
}

/** Generates `client.ts` and every companion file the options request, all from one manifest read. */
export async function generateClientFiles(options: GenerateClientFilesOptions): Promise<GeneratedFile[]> {
  checkOptions(options);
  const basename = options.basename ?? 'client';
  const model = buildClientModel(options.manifest, { includeSocket: options.includeSocket });
  const targets = requestedTargets(options);
  const shared = options.hooks?.length ? [hooksShared] : options.next ? [keysFile] : [];
  const emitters = [...shared, ...targets.flatMap((t) => COMPANIONS[t] ?? [])];
  const client = await emitClient(model, { moduleName: options.moduleName, manifestHash: emitters.length > 0, models: options.models });
  const files: GeneratedFile[] = [{ path: siblingPath({ ...options, basename }), environment: 'server-safe', contents: client }];
  const routes = options.hooks?.length || options.next ? hookRoutes(model, options) : [];
  for (const emit of emitters) files.push(...(await emit(model, { ...options, basename, hookRoutes: routes })));
  assertUniquePaths(files);
  return files;
}
