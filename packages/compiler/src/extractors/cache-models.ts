import { ts } from '@spinajs/compiler-api';
import type { CacheModelEntry, ModelEntry } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { literalValue } from '../decorators.js';
import { fragmentOf } from '../dependency-bases.js';
import { owningPackage } from '../schema/framework-members.js';
import { baseChain } from '../symbols.js';
import { classSymbolOf, modelIdOf, otherPackageOf } from './access-resources.js';
import { declaredDecorator, isFunctionOf, programDeclares } from './decorator-origin.js';
import { modelDeclarationOf } from './models.js';

export const CACHE_ORM = '@spinajs/cache-orm';

type CacheOptions = Omit<CacheModelEntry, 'model' | 'source'>;

interface Registration {
  options: CacheOptions;
  node: ts.Node;
}

interface Found {
  options: CacheOptions;
  registration?: Registration;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Only what the options state as literals. */
function optionsOf(options: ts.Expression | undefined, ctx: ExtractorContext): CacheOptions {
  const raw = literalValue(options, ctx);
  const stated: Record<string, unknown> = isRecord(raw) ? raw : {};
  const { ttl, partitionBy, cache } = stated;
  return {
    ...(typeof ttl === 'number' || typeof ttl === 'string' ? { ttl } : {}),
    ...(Array.isArray(partitionBy) && partitionBy.every((c): c is string => typeof c === 'string') ? { partitionBy } : {}),
    ...(typeof cache === 'string' ? { cache } : {}),
  };
}

function decorated(node: ts.Node, ctx: ExtractorContext): [ts.Symbol, Registration] | undefined {
  if (!ts.isClassDeclaration(node) || !node.name) return undefined;
  const found = declaredDecorator(node, CACHE_ORM, ['Cacheable'], ctx);
  const symbol = found && ctx.checker.getSymbolAtLocation(node.name);
  return found && symbol ? [symbol, { options: optionsOf(found.decorator.args[0], ctx), node }] : undefined;
}

function registered(node: ts.Node, ctx: ExtractorContext): [ts.Symbol, Registration] | undefined {
  if (!ts.isCallExpression(node) || node.arguments.length === 0 || !isFunctionOf(node.expression, 'registerCacheable', CACHE_ORM, ctx.checker)) return undefined;
  const symbol = classSymbolOf(node.arguments[0], ctx.checker);
  return symbol ? [symbol, { options: optionsOf(node.arguments[1], ctx), node }] : undefined;
}

/** `@Cacheable` classes and literal `registerCacheable(Model, options?)` calls; the first one of a class wins. */
function registrationsIn(files: readonly ts.SourceFile[], ctx: ExtractorContext): Map<ts.Symbol, Registration> {
  const out = new Map<ts.Symbol, Registration>();
  const visit = (node: ts.Node): void => {
    const found = decorated(node, ctx) ?? registered(node, ctx);
    if (found && !out.has(found[0])) out.set(...found);
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return out;
}

const withoutPlace = ({ ttl, partitionBy, cache }: CacheModelEntry): CacheOptions => ({ ...(ttl === undefined ? {} : { ttl }), ...(partitionBy ? { partitionBy } : {}), ...(cache === undefined ? {} : { cache }) });

/** What a dependency's fragment says of its models: a class from a dependency is only a `.d.ts` here, without decorators. */
export interface FragmentFacts {
  readonly models: readonly ModelEntry[];
  readonly cacheModels: readonly CacheModelEntry[];
}

/** The fragment facts of the dependency that declares a symbol; undefined for this package's symbols and for a package without a fragment. */
export function dependencyFacts(): (symbol: ts.Symbol) => FragmentFacts | undefined {
  const byRoot = new Map<string, FragmentFacts>();
  return (symbol) => {
    const file = symbol.declarations?.[0]?.getSourceFile();
    const owner = file?.isDeclarationFile ? owningPackage(file.fileName) : undefined;
    if (!owner?.fragment) return undefined;
    let facts = byRoot.get(owner.root);
    if (!facts) {
      const fragment = fragmentOf(owner).fragment;
      facts = { models: fragment?.models ?? [], cacheModels: fragment?.cacheModels ?? [] };
      byRoot.set(owner.root, facts);
    }
    return facts;
  };
}

const dependencyRow = (symbol: ts.Symbol, dependency: (symbol: ts.Symbol) => FragmentFacts | undefined, ctx: ExtractorContext): CacheModelEntry | undefined => {
  const id = modelIdOf(symbol, ctx);
  return dependency(symbol)?.cacheModels.find((r) => r.model === id);
};

function nearest(symbol: ts.Symbol, registrations: Map<ts.Symbol, Registration>, dependency: (symbol: ts.Symbol) => FragmentFacts | undefined, ctx: ExtractorContext): Found | undefined {
  const declared = ctx.checker.getDeclaredTypeOfSymbol(symbol);
  for (const current of [declared, ...baseChain(ctx.checker, declared)]) {
    const owner = current.getSymbol();
    if (!owner) return undefined;
    const registration = registrations.get(owner);
    if (registration) return { options: registration.options, registration };
    const inherited = dependencyRow(owner, dependency, ctx);
    if (inherited) return { options: withoutPlace(inherited) };
  }
  return undefined;
}

/**
 * One row per own model that is cacheable, then one per model of another package this package registers. `models` must be
 * the entries `extractModels` returned: a copy has lost its class declaration.
 */
export function cacheModelsOf(ctx: ExtractorContext, files: readonly ts.SourceFile[], models: ModelEntry[]): CacheModelEntry[] {
  const registrations = programDeclares(ctx.program, CACHE_ORM) ? registrationsIn(files, ctx) : new Map<ts.Symbol, Registration>();
  const dependency = dependencyFacts();
  const covered = new Set<ts.Symbol>();
  const rows: CacheModelEntry[] = [];

  for (const model of models) {
    const declaration = modelDeclarationOf(model);
    const symbol = declaration?.name && ctx.checker.getSymbolAtLocation(declaration.name);
    const found = symbol && nearest(symbol, registrations, dependency, ctx);
    if (!symbol || !found) continue;
    covered.add(symbol);
    rows.push({ model: model.id, ...found.options, source: found.registration ? ctx.sourceRef(found.registration.node) : model.source });
  }

  for (const [symbol, registration] of registrations) {
    if (covered.has(symbol) || otherPackageOf(symbol, ctx) === undefined) continue;
    rows.push({ model: modelIdOf(symbol, ctx), ...registration.options, source: ctx.sourceRef(registration.node) });
  }
  return rows;
}

/** `symbol` or a base class of it is cacheable: by a row of this package, or of the fragment of the package that declares it. */
export function isCacheable(symbol: ts.Symbol, rows: readonly CacheModelEntry[], dependency: (symbol: ts.Symbol) => FragmentFacts | undefined, ctx: ExtractorContext): boolean {
  const own = new Set(rows.map((r) => r.model));
  const declared = ctx.checker.getDeclaredTypeOfSymbol(symbol);
  return [declared, ...baseChain(ctx.checker, declared)].some((current) => {
    const owner = current.getSymbol();
    return owner !== undefined && (own.has(modelIdOf(owner, ctx)) || dependencyRow(owner, dependency, ctx) !== undefined);
  });
}
