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
}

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

const forwardsRead = new WeakMap<ts.Node, Forward[]>();
const reading: ts.Node[] = [];
/** Functions a call came back to while they were read: their forwards miss what goes around the cycle. */
const onCycle = new WeakSet<ts.Node>();

/**
 * A call that comes back to a function still being read forwards nothing, so a cycle is followed once: each function on
 * it is marked, and its callers get a CMP001 note.
 */
function forwardsOf(fn: FunctionWithBody, ctx: ExtractorContext): Forward[] {
  const known = forwardsRead.get(fn);
  if (known) return known;
  const at = reading.indexOf(fn);
  if (at >= 0) {
    for (const f of reading.slice(at)) onCycle.add(f);
    return [];
  }
  reading.push(fn);
  const forwards = readForwards(fn, ctx);
  reading.pop();
  forwardsRead.set(fn, forwards);
  return forwards;
}

function readForwards(fn: FunctionWithBody, ctx: ExtractorContext): Forward[] {
  const out = new Map<string, Forward>();
  const add = ({ expr, steps: after }: Passed): void => {
    const path = parameterPath(expr, ctx.checker);
    const index = path ? fn.parameters.indexOf(path.param) : -1;
    if (!path || index < 0) return;
    const forward = { index, steps: [...path.steps, ...after], rest: path.param.dotDotDotToken !== undefined };
    out.set(JSON.stringify(forward), forward);
  };
  const visit = (node: ts.Node): void => {
    const site = registeredSchema(node, ctx);
    if (site?.schema) add({ expr: site.schema, steps: [] });
    for (const argument of forwardedArguments(node, ctx)) for (const passed of passedAt(argument.expr, argument.steps)) add(passed);
    ts.forEachChild(node, visit);
  };
  visit(fn.body);
  return [...out.values()];
}

/** An expression and the path left to follow in it. */
interface Passed {
  expr: ts.Expression;
  steps: Step[];
}

/** The arguments of a call that its callee forwards to a registration, each with the path left to follow in it. */
function forwardedArguments(node: ts.Node, ctx: ExtractorContext): Passed[] {
  if (!(ts.isCallExpression(node) || ts.isNewExpression(node)) || isRegistrarCall(node)) return [];
  const callee = calleeOf(node, ctx.checker);
  if (!callee) return [];
  const args = argumentsOf(node);
  return forwardsOf(callee, ctx).flatMap(({ index, steps, rest }) => {
    const arg = args.at(index);
    if (!rest) return arg ? [{ expr: arg, steps }] : [];
    const [first, ...after] = steps;
    return first === 'each' ? args.slice(index).map((expr) => ({ expr, steps: after })) : [];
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

/** A call of a function on a cycle, for a CMP001 note at the call. */
export function forwardingCutAt(node: ts.Node, ctx: ExtractorContext): { callee: string } | undefined {
  if (!(ts.isCallExpression(node) || ts.isNewExpression(node))) return undefined;
  const callee = calleeOf(node, ctx.checker);
  return callee && onCycle.has(callee) ? { callee: node.expression.getText() } : undefined;
}
