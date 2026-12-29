import { ts } from '@spinajs/compiler-api';
import type { CacheModelEntry, ModelEntry } from '@spinajs/manifest';
import { walk, type ExtractorContext } from '../context.js';
import { literalValue } from '../decorators.js';
import { declaringFragment } from '../dependency-bases.js';
import { baseChain, nearestInChain } from '../symbols.js';
import { classSymbolOf, modelIdOf, otherPackageOf } from './access-resources.js';
import { declaredDecorator, isFunctionOf, programDeclares } from './decorator-origin.js';
import { modelDeclarationOf } from './models.js';
import { isPlainObject } from '@spinajs/util';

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

/** Only what the options state as literals. */
function optionsOf(options: ts.Expression | undefined, ctx: ExtractorContext): CacheOptions {
  const raw = literalValue(options, ctx);
  const stated: Record<string, unknown> = isPlainObject(raw) ? raw : {};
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
  for (const file of files) walk(file, (node) => {
    const found = decorated(node, ctx) ?? registered(node, ctx);
    if (found && !out.has(found[0])) out.set(...found);
  });
  return out;
}

const withoutPlace = ({ ttl, partitionBy, cache }: CacheModelEntry): CacheOptions => ({ ...(ttl === undefined ? {} : { ttl }), ...(partitionBy ? { partitionBy } : {}), ...(cache === undefined ? {} : { cache }) });

/** The row of `symbol` in the fragment of the dependency that declares it. */
function dependencyRow(symbol: ts.Symbol, ctx: ExtractorContext): CacheModelEntry | undefined {
  const id = modelIdOf(symbol, ctx);
  return declaringFragment(symbol, ctx)?.cacheModels?.find((r) => r.model === id);
}

const nearest = (symbol: ts.Symbol, registrations: Map<ts.Symbol, Registration>, ctx: ExtractorContext): Found | undefined =>
  nearestInChain(symbol, ctx.checker, (owner) => {
    const registration = registrations.get(owner);
    if (registration) return { options: registration.options, registration };
    const inherited = dependencyRow(owner, ctx);
    return inherited && { options: withoutPlace(inherited) };
  });

/**
 * One row per own model that is cacheable, then one per model of another package this package registers. `models` must be
 * the entries `extractModels` returned: a copy has lost its class declaration.
 */
export function cacheModelsOf(ctx: ExtractorContext, files: readonly ts.SourceFile[], models: ModelEntry[]): CacheModelEntry[] {
  const registrations = programDeclares(ctx.program, CACHE_ORM) ? registrationsIn(files, ctx) : new Map<ts.Symbol, Registration>();
  const covered = new Set<ts.Symbol>();
  const rows: CacheModelEntry[] = [];

  for (const model of models) {
    const declaration = modelDeclarationOf(model);
    const symbol = declaration?.name && ctx.checker.getSymbolAtLocation(declaration.name);
    const found = symbol && nearest(symbol, registrations, ctx);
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
export function isCacheable(symbol: ts.Symbol, rows: readonly CacheModelEntry[], ctx: ExtractorContext): boolean {
  const own = new Set(rows.map((r) => r.model));
  const declared = ctx.checker.getDeclaredTypeOfSymbol(symbol);
  return [declared, ...baseChain(ctx.checker, declared)].some((current) => {
    const owner = current.getSymbol();
    return owner !== undefined && (own.has(modelIdOf(owner, ctx)) || dependencyRow(owner, ctx) !== undefined);
  });
}
