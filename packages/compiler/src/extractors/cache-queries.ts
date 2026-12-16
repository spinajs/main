import { ts } from '@spinajs/compiler-api';
import type { MarkerReader } from '@spinajs/compiler-api';
import type { CacheModelEntry, ModelEntry, ModelRelation } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { chainOf, memberMarker, QueryTracer, scopeOf, type Chain } from '../flow/query-values.js';
import { isModelType, ORM } from '../model-members.js';
import { extendsFrameworkClass } from '../schema/framework-members.js';
import { unwrapExpression } from '../symbols.js';
import { modelIdOf } from './access-resources.js';
import { CACHE_ORM, dependencyFacts, isCacheable, type FragmentFacts } from './cache-models.js';
import { programDeclares } from './decorator-origin.js';

/** The marker `@spinajs/cache-orm` writes on `.cache()`. */
export const CACHE_QUERY_MARKER = 'cache-query';

/** Relations whose populate query is merged into the parent statement. */
const MERGED_RELATIONS: ReadonlySet<ModelRelation['kind']> = new Set(['belongsTo', 'forwardBelongsTo', 'hasManyToMany']);

const MERGED = 'throws InvalidOperation: that query is merged into the parent statement and never runs on its own. Call .cache() on the parent statement';
const PRINCIPAL = '.cache() on a statement filtered by .accessible() throws CacheOpaqueStatement, whatever its tags: a statement filtered per principal is not cached until authz names the tags of its filter';

interface Facts {
  readonly ctx: ExtractorContext;
  readonly models: readonly ModelEntry[];
  readonly cacheModels: readonly CacheModelEntry[];
  readonly dependency: (symbol: ts.Symbol) => FragmentFacts | undefined;
}

const partsOf = (type: ts.Type): readonly ts.Type[] => (type.isIntersection() ? type.types : [type]);

const isSelect = (markers: MarkerReader, type: ts.Type): boolean => partsOf(markers.checker.getNonNullableType(type)).some((p) => markers.markedType(p, 'query')?.value === 'select');

/** The model a select builder reads, from its row type `M[]` or `M`. */
function builderModel(markers: MarkerReader, type: ts.Type): ts.Symbol | undefined {
  const { checker } = markers;
  for (const part of partsOf(checker.getNonNullableType(type))) {
    const marked = markers.markedType(part, 'query');
    const row = marked?.value === 'select' ? marked.typeArguments.at(0) : undefined;
    const element = row !== undefined && checker.isArrayType(row) ? checker.getIndexTypeOfType(row, ts.IndexKind.Number) : row;
    if (element !== undefined && isModelType(checker, element)) return element.getSymbol();
  }
  return undefined;
}

/** `Order` in `leftJoin(Order)`: the model a class argument constructs. */
const modelClassOf = (checker: ts.TypeChecker, expr: ts.Expression): ts.Symbol | undefined =>
  checker
    .getTypeAtLocation(expr)
    .getConstructSignatures()
    .map((s) => s.getReturnType())
    .find((t) => isModelType(checker, t))
    ?.getSymbol();

/** A `RawQuery`, or an `sql` fragment (it has `sql` and `bindings`, as the sql extractor tells it). */
function isRaw(checker: ts.TypeChecker, type: ts.Type): boolean {
  const value = checker.getNonNullableType(type);
  return extendsFrameworkClass(checker, value, 'RawQuery', ORM) || (value.getProperty('sql') !== undefined && value.getProperty('bindings') !== undefined);
}

/** `.cache()` may sit in the middle of a chain: the outermost call is the whole statement. */
function outermost(call: ts.CallExpression): ts.CallExpression {
  let current = call;
  while (ts.isPropertyAccessExpression(current.parent) && ts.isCallExpression(current.parent.parent) && current.parent.parent.expression === current.parent) current = current.parent.parent;
  return current;
}

/** The function `this` belongs to: arrow functions keep the `this` of their parent. */
function thisOwner(node: ts.Node): ts.Node | undefined {
  for (let current = node.parent; current; current = current.parent) {
    if (!ts.isArrowFunction(current) && ts.isFunctionLike(current)) return current;
  }
  return undefined;
}

/** `this.cache()` in a `function` handed to a method of a select builder: the call it is handed to. */
function callbackCall(receiver: ts.Expression, markers: MarkerReader): { call: ts.CallExpression; method: string; owner: ts.Expression } | undefined {
  if (receiver.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
  const fn = thisOwner(receiver);
  let argument: ts.Node | undefined = fn;
  while (argument?.parent && ts.isParenthesizedExpression(argument.parent)) argument = argument.parent;
  const call = argument?.parent;
  if (!fn || !ts.isFunctionExpression(fn) || !call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return undefined;
  if (!call.arguments.some((a) => unwrapExpression(a) === fn)) return undefined;
  const owner = call.expression.expression;
  const onSelect = isSelect(markers, markers.checker.getTypeAtLocation(owner)) || modelClassOf(markers.checker, owner) !== undefined;
  return onSelect ? { call, method: call.expression.name.text, owner } : undefined;
}

function relationKind(model: ts.Symbol, name: string, f: Facts): ModelRelation['kind'] | undefined {
  const id = modelIdOf(model, f.ctx);
  const entry = f.models.find((m) => m.id === id) ?? f.dependency(model)?.models.find((m) => m.id === id);
  return entry?.relations.find((r) => r.name === name)?.kind;
}

function mergedProblem(receiver: ts.Expression, f: Facts): string | undefined {
  const { markers } = f.ctx;
  const at = callbackCall(receiver, markers);
  if (!at) return undefined;
  // The flow code tells a populate by its name as well (query-values.ts populatedPaths).
  if (at.method !== 'populate') return `.cache() in the callback of ${at.method}() ${MERGED}`;
  const first = at.call.arguments.at(0);
  const relation = first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined;
  const model = builderModel(markers, markers.checker.getTypeAtLocation(at.owner)) ?? modelClassOf(markers.checker, at.owner);
  const kind = relation !== undefined && model !== undefined ? relationKind(model, relation, f) : undefined;
  return kind !== undefined && MERGED_RELATIONS.has(kind) ? `.cache() in the populate callback of ${kind} relation "${relation}" ${MERGED}` : undefined;
}

function bodyAround(node: ts.Node): ts.Node {
  for (let current = node.parent; current; current = current.parent) {
    if ((ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current) || ts.isArrowFunction(current) || ts.isMethodDeclaration(current)) && current.body) return current.body;
  }
  return node.getSourceFile();
}

function filteredPerPrincipal(chain: Chain, call: ts.CallExpression, markers: MarkerReader): boolean {
  if (chain.calls.some((c) => scopeOf(markers, c.call) === 'accessible')) return true;
  if (!ts.isIdentifier(chain.root)) return false;
  return new QueryTracer(markers).run(bodyAround(call)).traced(chain.root)?.value.scoped.accessible === true;
}

/** A model the manifest knows: this package's, or one a dependency's fragment lists; the build cannot judge any other. */
function knownModel(model: ts.Symbol, f: Facts): boolean {
  const id = modelIdOf(model, f.ctx);
  return f.models.some((m) => m.id === id) || (f.dependency(model)?.models.some((m) => m.id === id) ?? false);
}

function untrackedModel(chain: Chain, receiver: ts.Expression, f: Facts): ts.Symbol | undefined {
  const { markers } = f.ctx;
  const joined = chain.calls.filter((c) => c.name !== 'populate').flatMap((c) => c.call.arguments.map((a) => modelClassOf(markers.checker, a)));
  return [builderModel(markers, markers.checker.getTypeAtLocation(receiver)), ...joined].find((m): m is ts.Symbol => m !== undefined && knownModel(m, f) && !isCacheable(m, f.cacheModels, f.dependency, f.ctx));
}

/** The options are an object literal that names no `tags`; a variable or a spread may name them. */
const withoutTags = (options: ts.Expression | undefined): boolean =>
  options !== undefined &&
  ts.isObjectLiteralExpression(options) &&
  options.properties.every((p) => !ts.isSpreadAssignment(p) && !((ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === 'tags'));

function opaqueArgument(chain: Chain, markers: MarkerReader): string | undefined {
  for (const { call } of chain.calls) {
    for (const argument of call.arguments) {
      const type = markers.checker.getTypeAtLocation(argument);
      if (isRaw(markers.checker, type)) return 'a raw SQL fragment';
      if (isSelect(markers, type)) return 'a sub-select';
    }
  }
  return undefined;
}

/** The first refusal the run would throw for this call, in the run's order: merged, principal, untracked, opaque. */
function problemOf(call: ts.CallExpression, receiver: ts.Expression, f: Facts): string | undefined {
  const chain = chainOf(outermost(call));
  if (!chain) return undefined;
  const merged = mergedProblem(receiver, f);
  if (merged !== undefined) return merged;
  if (filteredPerPrincipal(chain, call, f.ctx.markers)) return PRINCIPAL;
  const model = untrackedModel(chain, receiver, f);
  if (model !== undefined) return `.cache() reads ${model.name}, which is not declared cacheable, and throws CacheUntrackedTable. Declare it with @Cacheable() or registerCacheable(${model.name})`;
  const what = withoutTags(call.arguments.at(0)) ? opaqueArgument(chain, f.ctx.markers) : undefined;
  return what === undefined
    ? undefined
    : `.cache() without tags on a statement with ${what} throws CacheOpaqueStatement unless cache.orm.onOpaque is 'skip': the cache cannot tell which rows it reads. Name the tags its rows depend on: .cache({ ttl, tags: ['any:<table>'] })`;
}

/** CACHE005: every `.cache()` call the build can follow that throws at run time, reported in the fragment. */
export function checkCacheQueries(ctx: ExtractorContext, files: readonly ts.SourceFile[], models: readonly ModelEntry[], cacheModels: readonly CacheModelEntry[]): void {
  if (!programDeclares(ctx.program, CACHE_ORM)) return;
  const facts: Facts = { ctx, models, cacheModels, dependency: dependencyFacts() };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && memberMarker(ctx.markers, node, CACHE_QUERY_MARKER) !== undefined) {
      const problem = problemOf(node, node.expression.expression, facts);
      if (problem !== undefined) ctx.warn('CACHE005', problem, node.expression.name);
    }
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
}
