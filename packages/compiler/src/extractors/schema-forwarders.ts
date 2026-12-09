import ts from 'typescript';
import type { ExtractorContext } from '../context.js';
import { resolveAlias, valueSymbolAt } from '../symbols.js';
import { registerChainOf } from './register-chain.js';
import { tokenKey } from './injections.js';
import { SCHEMA_REGISTRARS } from './values.js';

type Step = { prop: string } | 'each';

/**
 * Parameter `index` reaches a schema registration through `steps`: `options.schemas` iterated is
 * `[{ prop: 'schemas' }, 'each']`. A rest parameter is the array of the arguments from `index` on.
 */
interface Forward {
  index: number;
  steps: Step[];
  rest: boolean;
  /** The length of the path a cycle started from: one read against results not final yet may grow MAX_STEPS past it. */
  base: number;
}

// How many steps a cycle may add to a path past the longest path its function writes into the cycle.
const MAX_STEPS = 4;
// How many paths a cycle built a function keeps; a walker over many properties builds exponentially many.
const MAX_CYCLIC = 256;

type FunctionWithBody = (ts.FunctionDeclaration | ts.MethodDeclaration | ts.ConstructorDeclaration | ts.ArrowFunction | ts.FunctionExpression) & { body: ts.Node };

const isFunctionWithBody = (node: ts.Node | undefined): node is FunctionWithBody =>
  node !== undefined &&
  (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
  node.body !== undefined;

/** A function a call can name, so each call of it can be checked; a callback such as `forEach((s) => …)` is not one. */
function isNamedFunction(fn: ts.Node): boolean {
  if (ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn) || ts.isConstructorDeclaration(fn)) return true;
  return (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && (ts.isVariableDeclaration(fn.parent) || ts.isPropertyDeclaration(fn.parent)) && fn.parent.initializer === fn;
}

const isRegistrarCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && SCHEMA_REGISTRARS.has(node.expression.text);

function isConciseBody(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node)) return false;
  let body: ts.Node = node;
  while (body.parent !== undefined && ts.isParenthesizedExpression(body.parent)) body = body.parent;
  return body.parent !== undefined && ts.isArrowFunction(body.parent) && body.parent.body === body;
}

/**
 * The schema a statement, or the body of an arrow function, registers: the argument of a registrar called by name, or
 * the target of `register(x).asValue('__configurationSchema__')`.
 */
export function registeredSchema(node: ts.Node, ctx: ExtractorContext): { schema: ts.Expression | undefined } | undefined {
  const expr = ts.isExpressionStatement(node) ? node.expression : isConciseBody(node) ? node : undefined;
  if (!expr) return undefined;
  if (isRegistrarCall(expr)) return { schema: expr.arguments[0] };
  const chain = registerChainOf(expr);
  return chain?.calls.some((c) => c.name === 'asValue' && tokenKey(c.args[0], ctx) === '__configurationSchema__') ? { schema: chain.target } : undefined;
}

export interface ParameterPath {
  param: ts.ParameterDeclaration;
  steps: Step[];
}

/** The parameter of a named function an expression reads, and the path from it. */
export function parameterPath(expr: ts.Expression, checker: ts.TypeChecker): ParameterPath | undefined {
  if (ts.isParenthesizedExpression(expr) || ts.isNonNullExpression(expr)) return parameterPath(expr.expression, checker);
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return parameterPath(expr.left, checker);
  if (ts.isPropertyAccessExpression(expr)) {
    const inner = parameterPath(expr.expression, checker);
    return inner && { param: inner.param, steps: [...inner.steps, { prop: expr.name.text }] };
  }
  return ts.isIdentifier(expr) ? identifierPath(expr, checker) : undefined;
}

function identifierPath(expr: ts.Identifier, checker: ts.TypeChecker): ParameterPath | undefined {
  const decl = valueSymbolAt(checker, expr)?.valueDeclaration;
  if (decl && ts.isParameter(decl)) return ts.isIdentifier(decl.name) && isNamedFunction(decl.parent) ? { param: decl, steps: [] } : undefined;
  const loop = decl && ts.isVariableDeclaration(decl) ? decl.parent.parent : undefined;
  const inner = loop && ts.isForOfStatement(loop) ? parameterPath(loop.expression, checker) : undefined;
  return inner && { param: inner.param, steps: [...inner.steps, 'each'] };
}

/**
 * The function, method, function-valued variable or property, or constructor (`new`) of this program a call runs. Of an
 * overloaded function, the implementation; a `.d.ts` declaration has no body to read.
 */
function calleeOf(call: ts.CallExpression | ts.NewExpression, checker: ts.TypeChecker): FunctionWithBody | undefined {
  const target = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
  const declarations = resolveAlias(checker, checker.getSymbolAtLocation(target))?.declarations ?? [];
  const candidates: Array<ts.Node | undefined> = ts.isNewExpression(call)
    ? declarations.filter(ts.isClassLike).flatMap((c) => c.members.filter(ts.isConstructorDeclaration))
    : declarations.map((d) => (ts.isVariableDeclaration(d) || ts.isPropertyDeclaration(d) ? d.initializer : d));
  return candidates.find((fn): fn is FunctionWithBody => isFunctionWithBody(fn) && !fn.getSourceFile().isDeclarationFile);
}

/** The arguments up to the first spread: after one, the position of an argument says nothing. */
function argumentsOf(call: ts.CallExpression | ts.NewExpression): ts.Expression[] {
  const all = call.arguments ? [...call.arguments] : [];
  const spread = all.findIndex(ts.isSpreadElement);
  return spread === -1 ? all : all.slice(0, spread);
}

interface Frame {
  fn: ts.Node;
  partial: Forward[];
  reentered: boolean;
  /** Indices on `open` of the frames below this one whose partial result it read. */
  deps: Set<number>;
}

interface Unsettled {
  forwards: Forward[];
  deps: Set<number>;
}

const settled = new WeakMap<ts.Node, Forward[]>();
// Results read against a partial result, reused until a frame they read reads again or is done.
const unsettled = new Map<ts.Node, Unsettled>();
const open: Frame[] = [];
/** Functions whose forwards miss paths a cycle cut, their own or a callee's; their callers get a CMP001 note. */
const truncated = new WeakSet<ts.Node>();

const dependOn = (index: number): void => {
  for (const f of open.slice(index + 1)) f.deps.add(index);
};

const forgetReadersOf = (index: number): void => {
  for (const [fn, entry] of unsettled) if (entry.deps.has(index)) unsettled.delete(fn);
};

// A done frame's result is what its readers read in its last round, but it is final only once the frames it read are:
// its readers wait on those instead. A cut in that last round reaches them too.
const releaseReadersOf = (index: number, frameDeps: Set<number>, cut: boolean): void => {
  for (const [fn, entry] of unsettled) {
    if (!entry.deps.delete(index)) continue;
    if (cut) truncated.add(fn);
    for (const dep of frameDeps) entry.deps.add(dep);
    if (entry.deps.size > 0) continue;
    unsettled.delete(fn);
    settled.set(fn, entry.forwards);
  }
};

/**
 * A function inside a cycle is read against the partial result of the function the cycle re-enters. Such a result is not
 * settled, and the re-entered function is read again until its result stops growing, so the order calls are met in does
 * not matter. The fixpoint exists because a path a cycle builds is bounded (see `readForwards`).
 */
function forwardsOf(fn: FunctionWithBody, ctx: ExtractorContext): Forward[] {
  const done = settled.get(fn);
  if (done) return done;
  const at = open.findIndex((f) => f.fn === fn);
  const reentered = at >= 0 ? open.at(at) : undefined;
  if (reentered) {
    reentered.reentered = true;
    dependOn(at);
    return reentered.partial;
  }
  const cached = unsettled.get(fn);
  if (cached) {
    for (const index of cached.deps) dependOn(index);
    return cached.forwards;
  }
  const index = open.length;
  const frame: Frame = { fn, partial: [], reentered: false, deps: new Set() };
  open.push(frame);
  for (;;) {
    frame.reentered = false;
    const next = readForwards(fn, ctx);
    const grew = next.length > frame.partial.length;
    frame.partial = next;
    if (!frame.reentered || !grew) break;
    forgetReadersOf(index);
  }
  open.pop();
  releaseReadersOf(index, frame.deps, truncated.has(fn));
  if (frame.deps.size === 0) settled.set(fn, frame.partial);
  else unsettled.set(fn, { forwards: frame.partial, deps: frame.deps });
  return frame.partial;
}

/** How many times a function body was read for forwards; a test bounds it. */
export const forwarderReads = { count: 0 };

const keyOf = ({ index, steps, rest }: Forward): string => JSON.stringify([index, steps, rest]);

/**
 * A forward read from a result that is not final yet (a cycle) may grow with each round (`f(o) { f(o.inner) }`). It is
 * dropped once the steps the cycle added pass MAX_STEPS plus the longest path the function writes into such a call, and
 * at most MAX_CYCLIC of them, the shortest, are kept. A function that drops one, or reads the result of one that did, is
 * marked.
 */
function readForwards(fn: FunctionWithBody, ctx: ExtractorContext): Forward[] {
  forwarderReads.count++;
  const kept = new Map<string, Forward>();
  const cyclic = new Map<string, Forward>();
  let ownLongest = 0;
  let cut = false;
  const add = ({ expr, steps: after }: Passed, from: Forward | undefined): void => {
    const path = parameterPath(expr, ctx.checker);
    const index = path ? fn.parameters.indexOf(path.param) : -1;
    if (!path || index < 0) return;
    const steps = [...path.steps, ...after];
    const forward: Forward = { index, steps, rest: path.param.dotDotDotToken !== undefined, base: from ? from.base : steps.length };
    if (!from) {
      kept.set(keyOf(forward), forward);
      return;
    }
    ownLongest = Math.max(ownLongest, path.steps.length);
    const known = cyclic.get(keyOf(forward));
    if (!known || forward.base > known.base) cyclic.set(keyOf(forward), forward);
  };
  const visit = (node: ts.Node): void => {
    const site = registeredSchema(node, ctx);
    if (site?.schema) add({ expr: site.schema, steps: [] }, undefined);
    const markCut = (): void => {
      cut = true;
    };
    for (const argument of forwardedArguments(node, ctx, markCut)) for (const passed of passedAt(argument.expr, argument.steps)) add(passed, argument.from);
    ts.forEachChild(node, visit);
  };
  visit(fn.body);
  const bound = MAX_STEPS + ownLongest;
  const fresh = [...cyclic].filter(([key]) => !kept.has(key)).map(([, forward]) => forward);
  const within = fresh.filter((f) => f.steps.length <= Math.max(bound, MAX_STEPS + f.base)).sort((a, b) => a.steps.length - b.steps.length);
  if (within.length < fresh.length || within.length > MAX_CYCLIC) cut = true;
  if (cut) truncated.add(fn);
  return [...kept.values(), ...within.slice(0, MAX_CYCLIC)];
}

/** An expression and the path left to follow in it. */
interface Passed {
  expr: ts.Expression;
  steps: Step[];
}

/**
 * The arguments of a call that its callee forwards to a registration, each with the path left to follow in it, and the
 * callee's forward when its result is not final yet.
 */
function forwardedArguments(node: ts.Node, ctx: ExtractorContext, onCut?: () => void): Array<Passed & { from: Forward | undefined }> {
  if (!(ts.isCallExpression(node) || ts.isNewExpression(node)) || isRegistrarCall(node)) return [];
  const callee = calleeOf(node, ctx.checker);
  if (!callee) return [];
  const args = argumentsOf(node);
  const forwards = forwardsOf(callee, ctx);
  if (onCut && truncated.has(callee) && forwards.length > 0) onCut();
  const final = settled.has(callee);
  return forwards.flatMap((forward) => {
    const { index, steps, rest } = forward;
    const from = final ? undefined : forward;
    const arg = args.at(index);
    if (!rest) return arg ? [{ expr: arg, steps, from }] : [];
    const [first, ...after] = steps;
    return first === 'each' ? args.slice(index).map((expr) => ({ expr, steps: after, from })) : [];
  });
}

/**
 * Follows `steps` into object and array literals. Where a value is no literal the rest of the path is left on it: a
 * forwarder's parameter passes it on, anything else is not read.
 */
function passedAt(arg: ts.Expression, steps: readonly Step[]): Passed[] {
  if (steps.length === 0) return [{ expr: arg, steps: [] }];
  if (ts.isParenthesizedExpression(arg)) return passedAt(arg.expression, steps);
  const [step, ...rest] = steps;
  if (step === 'each') {
    return ts.isArrayLiteralExpression(arg) ? arg.elements.flatMap((e) => (ts.isSpreadElement(e) ? [] : passedAt(e, rest))) : [{ expr: arg, steps: [...steps] }];
  }
  if (!ts.isObjectLiteralExpression(arg)) return [{ expr: arg, steps: [...steps] }];
  for (const p of arg.properties) {
    if (!(ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) || p.name.text !== step.prop) continue;
    return passedAt(ts.isPropertyAssignment(p) ? p.initializer : p.name, rest);
  }
  return [];
}

/** What the default of a forwarded parameter holds at its path: a call that leaves the argument out registers that. */
export function defaultSchemas(path: ParameterPath): ts.Expression[] {
  return path.param.initializer ? schemasIn(passedAt(path.param.initializer, path.steps)) : [];
}

const schemasIn = (passed: Passed[]): ts.Expression[] => passed.flatMap(({ expr, steps }) => (steps.length === 0 ? [expr] : []));

/** The schemas a call passes to a function of this program that registers what it is given. */
export function schemasPassedBy(node: ts.Node, ctx: ExtractorContext): ts.Expression[] {
  return schemasIn(forwardedArguments(node, ctx).flatMap(({ expr, steps }) => passedAt(expr, steps)));
}

/** A call of a function whose forwards miss paths a cycle cut, for a CMP001 note at the call. */
export function forwardingCutAt(node: ts.Node, ctx: ExtractorContext): { callee: string } | undefined {
  if (!(ts.isCallExpression(node) || ts.isNewExpression(node))) return undefined;
  const callee = calleeOf(node, ctx.checker);
  return callee && truncated.has(callee) ? { callee: node.expression.getText() } : undefined;
}
