import ts from 'typescript';
import type { AuthzSection, CliCommandEntry, ControllerEntry, PolicyRef, RouteEntry, ScheduleEntry, SocketControllerEntry, SourceRef } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { findDecorator, identifierName, literalValue } from '../decorators.js';
import { extendsFrameworkClass } from '../schema/framework-members.js';
import { isAbstractClass } from './abstract.js';
import { accessOptionsOf, classAccessOptionsOf, classesBySource, methodOf, unfilteredInputOf, type AccessOptions } from './access-options.js';
import { classSymbolOf } from './access-resources.js';
import { SOCKET_ACCESS_POLICY } from './socket.js';

type EntryPoint = AuthzSection['entryPoints'][number];
type Resource = AuthzSection['resources'][number];

export interface AuthzInputs {
  controllers: ControllerEntry[];
  socketControllers: SocketControllerEntry[];
  schedules: ScheduleEntry[];
  commands: CliCommandEntry[];
  resources: Resource[];
}

const RESOURCE_ACTIONS = ['read', 'create', 'update', 'delete'];
const IGNORE = /^\/\/[^\S\r\n]*spinajs-authz-ignore[^\S\r\n]+(AUTHZ\d{3})[^\S\r\n]*:[^\S\r\n]*(\S.*?)\s*$/;

/** Class and handler scopes are ANDed at runtime (`createPolicyGate`); as OR-of-AND groups that is their cross product. */
export function combineScopes(outer: PolicyRef[][], inner: PolicyRef[][]): PolicyRef[][] {
  if (outer.length === 0) return inner;
  if (inner.length === 0) return outer;
  return outer.flatMap((o) => inner.map((i) => [...o, ...i]));
}

interface ScopeAccess {
  permissions?: string[];
  options: AccessOptions;
}

/** The scope an extractor left as the only option of an access ref; `handler` is the socket word for `route`. */
function scopeOf(ref: PolicyRef): 'class' | 'route' | undefined {
  const marker = ref.options?.[0];
  if (ref.type === 'AccessPolicy') return marker === 'class' || marker === 'route' ? marker : undefined;
  if (ref.type === SOCKET_ACCESS_POLICY) return marker === 'class' ? 'class' : marker === 'handler' ? 'route' : undefined;
  return undefined;
}

/**
 * The extractors record an access ref with its scope as the option; here it carries the permissions, then one object
 * with the literal resource extractor, `allowAnonymous` and `unfilteredInput` when there are any.
 */
function withPermissions(groups: PolicyRef[][], scopes: { class: ScopeAccess; route: ScopeAccess }): PolicyRef[][] {
  return groups.map((group) =>
    group.map((ref) => {
      const scope = scopeOf(ref);
      if (scope === undefined) return ref;
      const { permissions = [], options } = scopes[scope];
      return { type: ref.type, options: Object.keys(options).length ? [...permissions, options] : permissions };
    }),
  );
}

export const sourceKey = (s: SourceRef): string => `${s.file}:${s.line}:${s.col}`;

/** The id of a route in every `entryPoints` list of the manifest. */
export const routeEntryId = (r: RouteEntry): string => `${r.method.toUpperCase()} ${r.fullPath}`;

/** A route nothing guards still says what it is: open to anonymous callers, or public with a reason. */
function declaredOpen(access: PolicyRef[][], anonymous: boolean, reason: string | undefined): PolicyRef[][] {
  if (access.length) return access;
  if (anonymous) return [[{ type: 'AllowAnonymous', options: [] }]];
  return reason === undefined ? [] : [[{ type: 'Public', options: [reason] }]];
}

function routeEntryPoints(controllers: ControllerEntry[], classes: Map<string, ts.ClassDeclaration>, ctx: ExtractorContext): EntryPoint[] {
  return controllers.flatMap((c) => {
    const cls = classes.get(sourceKey(c.source));
    const classOptions = classAccessOptionsOf(cls, ctx);
    return c.routes.map((r) => {
      const anonymous = r.allowAnonymous === true || c.allowAnonymous === true;
      const method = methodOf(cls, r.handler, ctx);
      const unfilteredInput = unfilteredInputOf(method, cls, ctx);
      const flag = { ...(anonymous ? { allowAnonymous: true as const } : {}), ...(unfilteredInput !== undefined ? { unfilteredInput } : {}) };
      const scopes = { class: { permissions: c.access, options: { ...classOptions, ...flag } }, route: { permissions: r.access, options: { ...accessOptionsOf(method, ctx), ...flag } } };
      const access = withPermissions(combineScopes(c.policies, r.policies), scopes);
      return { kind: 'route' as const, id: routeEntryId(r), access: declaredOpen(access, anonymous, r.public ?? c.public), source: r.source };
    });
  });
}

function socketEntryPoints(controllers: SocketControllerEntry[], classes: Map<string, ts.ClassDeclaration>, ctx: ExtractorContext): EntryPoint[] {
  return controllers.flatMap((c) => {
    const cls = classes.get(sourceKey(c.source));
    const classScope = { permissions: c.access, options: classAccessOptionsOf(cls, ctx) };
    const fullName = (name: string): string => (c.prefix ? `${c.prefix}.${name}` : name);
    const access = (handler: { handler?: string; access?: string[]; policies?: PolicyRef[][] }): PolicyRef[][] =>
      withPermissions(combineScopes(c.policies ?? [], handler.policies ?? []), { class: classScope, route: { permissions: handler.access, options: accessOptionsOf(methodOf(cls, handler.handler, ctx), ctx) } });
    return [
      ...c.commands.map((cmd) => ({ kind: 'socket-command' as const, id: fullName(cmd.name), access: access(cmd), source: cmd.source })),
      ...c.events.map((ev) => ({ kind: 'socket-event' as const, id: fullName(ev.name), access: access(ev), source: c.source })),
    ];
  });
}

/** `@SystemTask(reason)` by the source of the class it decorates. */
function systemTasks(files: readonly ts.SourceFile[], ctx: ExtractorContext): Map<string, string> {
  const out = new Map<string, string>();
  for (const st of files.flatMap((f) => f.statements)) {
    const reason = ts.isClassDeclaration(st) ? literalValue(findDecorator(st, 'SystemTask')?.args[0], ctx) : undefined;
    if (typeof reason === 'string') out.set(sourceKey(ctx.sourceRef(st)), reason);
  }
  return out;
}

const accessFromOptions = (value: unknown): PolicyRef[][] => {
  const permissions = typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((p): p is string => typeof p === 'string') : [];
  return permissions.length ? [[{ type: 'AccessPolicy', options: permissions }]] : [];
};

function systemEntry(kind: EntryPoint['kind'], id: string, source: SourceRef, system: Map<string, string>, access: PolicyRef[][] = []): EntryPoint {
  const reason = system.get(sourceKey(source));
  return { kind, id, access, ...(reason !== undefined ? { system: reason } : {}), source };
}

function jobEntryPoint(st: ts.Statement, ctx: ExtractorContext, system: Map<string, string>): EntryPoint | undefined {
  if (!ts.isClassDeclaration(st) || !st.name || isAbstractClass(st) || !ctx.isSubclassOf(st, 'QueueJob', '@spinajs/queue')) return undefined;
  // extractQueueMessages notes a non-literal option of this decorator.
  const options = literalValue(findDecorator(st, 'Job')?.args[0], { checker: ctx.checker, info: () => undefined }) as { access?: unknown } | undefined;
  return systemEntry('queue-handler', `job:${st.name.text}`, ctx.sourceRef(st), system, accessFromOptions(options?.access));
}

function isConsumeCall(node: ts.Node, ctx: ExtractorContext): node is ts.CallExpression {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'consume' || node.arguments.length < 2) return false;
  return extendsFrameworkClass(ctx.checker, ctx.checker.getTypeAtLocation(node.expression.expression), 'QueueService', '@spinajs/queue');
}

/** A consumed event says why its handler runs with no access through `@SystemTask` on the event class. */
function eventSystemTask(call: ts.CallExpression, ctx: ExtractorContext): { system?: string } {
  const decl = classSymbolOf(call.arguments[0], ctx.checker)?.declarations?.find(ts.isClassDeclaration);
  const reason = decl ? literalValue(findDecorator(decl, 'SystemTask')?.args[0], ctx) : undefined;
  return typeof reason === 'string' ? { system: reason } : {};
}

/** `QueueJob` subclasses run `execute`; an event runs the callback a literal `consume(Event, handler)` call passes. */
function queueEntryPoints(files: readonly ts.SourceFile[], ctx: ExtractorContext, system: Map<string, string>): EntryPoint[] {
  const out: EntryPoint[] = files.flatMap((f) => f.statements.flatMap((st) => jobEntryPoint(st, ctx, system) ?? []));
  const visit = (node: ts.Node): void => {
    const message = isConsumeCall(node, ctx) ? identifierName(node.arguments[0]) : undefined;
    const id = message && `event:${message}`;
    if (id && !out.some((e) => e.id === id || e.id === `job:${message}`)) out.push({ kind: 'queue-handler', id, access: [], ...eventSystemTask(node as ts.CallExpression, ctx), source: ctx.sourceRef(node) });
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return out;
}

export interface IgnoreComment {
  code: string;
  reason: string;
  line: number;
  col: number;
}

/**
 * The `//` comments of a file, read as comment ranges so that a marker inside a string or template is none.
 * Every comment follows some token, punctuation included (`{ // …`, `, // …`), so the ranges are read after each
 * token's end: the trailing ones on its line and the leading ones on the lines below. JSDoc nodes sit inside a
 * comment and are not walked. The comment scanner reads JSX text as code, so a range inside it is dropped.
 */
function lineComments(file: ts.SourceFile): ts.CommentRange[] {
  const out = new Map<number, ts.CommentRange>();
  const jsxText: ts.Node[] = [];
  const add = (ranges: ts.CommentRange[] | undefined): void => {
    for (const r of ranges ?? []) if (r.kind === ts.SyntaxKind.SingleLineCommentTrivia) out.set(r.pos, r);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) return;
    if (ts.isJsxText(node)) jsxText.push(node);
    const children = node.getChildren(file);
    children.forEach(visit);
    if (children.length > 0) return;
    add(ts.getTrailingCommentRanges(file.text, node.getEnd()));
    add(ts.getLeadingCommentRanges(file.text, node.getEnd()));
  };
  add(ts.getLeadingCommentRanges(file.text, 0));
  visit(file);
  return [...out.values()].filter((r) => !jsxText.some((t) => r.pos >= t.pos && r.pos < t.end)).sort((a, b) => a.pos - b.pos);
}

export function ignoreCommentsOf(file: ts.SourceFile): IgnoreComment[] {
  return lineComments(file).flatMap((range) => {
    const match = IGNORE.exec(file.text.slice(range.pos, range.end));
    if (match === null) return [];
    const { line, character } = file.getLineAndCharacterOfPosition(range.pos);
    return [{ code: match[1], reason: match[2], line: line + 1, col: character + 1 }];
  });
}

function ignoresIn(files: readonly ts.SourceFile[], ctx: ExtractorContext): AuthzSection['ignores'] {
  return files.flatMap((file) => ignoreCommentsOf(file).map(({ code, reason, line, col }) => ({ code, reason, source: { ...ctx.sourceRef(file), line, col } })));
}

/** What authz-orm's adapter registers for every resource type at runtime. */
function modelPermissions(resources: Resource[]): AuthzSection['permissions'] {
  const types = [...new Set(resources.map((r) => r.type))];
  return types.flatMap((type) => RESOURCE_ACTIONS.map((action) => ({ name: `${type}:${action}`, declaredIn: 'model' as const })));
}

/** The authz facts the extractors read; the flow pass adds `findings` and `flow`. */
export type AuthzFacts = Omit<AuthzSection, 'findings' | 'flow'>;

/** The package's authz facts; undefined when it declares nothing. */
export function authzSectionOf(ctx: ExtractorContext, files: readonly ts.SourceFile[], inputs: AuthzInputs): AuthzFacts | undefined {
  const system = systemTasks(files, ctx);
  const classes = classesBySource(files, ctx, sourceKey);
  const entryPoints = [
    ...routeEntryPoints(inputs.controllers, classes, ctx),
    ...socketEntryPoints(inputs.socketControllers, classes, ctx),
    ...queueEntryPoints(files, ctx, system),
    ...inputs.schedules.map((s) => systemEntry('schedule', s.name, s.source, system)),
    ...inputs.commands.map((c) => systemEntry('cli', c.name, c.source, system)),
  ];
  const section: AuthzFacts = { resources: inputs.resources, permissions: modelPermissions(inputs.resources), entryPoints, ignores: ignoresIn(files, ctx) };
  return section.resources.length || section.entryPoints.length || section.ignores.length ? section : undefined;
}
