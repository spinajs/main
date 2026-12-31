import { isAbstractClass } from './abstract.js';
import { ts } from '@spinajs/compiler-api';
import type { MiddlewareRef, PolicyRef, SocketCommandEntry, SocketContractEntry, SocketControllerEntry, SocketEventEntry, TypeRef } from '@spinajs/manifest';
import { classesIn, type Extractor, type ExtractorContext, type NamedClass } from '../context.js';
import { decoratorsOf, findDecorator, identifierName, literalValue, type DecoratorInfo } from '../decorators.js';
import { declaredDecorator, decoratorOrigin, isFunctionOf } from './decorator-origin.js';
import { fieldsOf } from './fields-read.js';
import { alsoOf, AUTHZ_HTTP, HTTP, HTTP_SOCKET, literalArgs, permissionsOf, policyGroupsOf, spreadArgs } from './policies.js';
import { owningPackage } from '../schema/framework-members.js';
import { resolveAlias } from '../symbols.js';
import { isReference } from '../type-shapes.js';
import { fragmentOf } from '../dependency-bases.js';

type NamedMethod = ts.MethodDeclaration & { name: ts.Identifier };

interface SocketAccessArgs {
  permission?: ts.Expression;
  options?: ts.Expression;
  /** A spread whose array the build cannot find. */
  unread?: ts.SpreadElement;
}

/** The arguments of `@SocketAccess` on `node`, with spreads of array constants expanded. */
function socketAccessArgs(node: ts.HasDecorators, ctx: ExtractorContext): SocketAccessArgs | undefined {
  const d = declaredDecorator(node, HTTP_SOCKET, ['SocketAccess'], ctx)?.decorator;
  if (!d) return undefined;
  const args = spreadArgs(d, ctx);
  const unread = args.find(ts.isSpreadElement);
  if (!unread) return { permission: args[0], options: args[1] };
  return unread === args[0] ? { unread } : { permission: args[0], unread };
}

/** An unread spread keeps the rule with no permissions: dropping it would document a guarded handler as unguarded. */
function socketAccessOf(m: ts.HasDecorators, ctx: ExtractorContext): string[] | undefined {
  const args = socketAccessArgs(m, ctx);
  if (!args) return undefined;
  if (args.unread && !args.permission) {
    ctx.info('CMP001', `the arguments of @SocketAccess cannot be read (${args.unread.getText()}): recorded with unread permissions and with fields as filtering`, args.unread);
    return [];
  }
  if (args.unread) {
    ctx.info('CMP001', `the options of @SocketAccess cannot be read (${args.unread.getText()}): recorded with fields as filtering`, args.unread);
  }
  return permissionsOf(args.permission, ctx);
}

/** A `fields` the build cannot read counts as `'filter'`: the client must not type a result the server may redact as complete. */
function socketFieldsOf(node: ts.MethodDeclaration | ts.ClassDeclaration, ctx: ExtractorContext): SocketCommandEntry['fields'] {
  const args = socketAccessArgs(node, ctx);
  if (args?.unread) return 'filter';
  const options = args?.options;
  if (!options) return undefined;
  // a handler's options were always read once with notes, a class's never; fieldsOf reads quietly so that nothing is noted twice
  if (ts.isMethodDeclaration(node)) literalValue(options, ctx);
  const fields = fieldsOf(options, { checker: ctx.checker, info: () => undefined });
  if (fields.set && fields.value === undefined) {
    const result = ts.isMethodDeclaration(node) ? 'the result' : 'the result of each command without its own @SocketAccess';
    ctx.info('CMP001', `the fields option of @SocketAccess cannot be read (${options.getText()}): recorded as filtering, the generated client types ${result} as Redacted<T>`, options);
    return 'filter';
  }
  return fields.set && (fields.value === 'filter' || fields.value === 'filter-rows') ? fields.value : undefined;
}

function payloadOf(m: NamedMethod, className: string, ctx: ExtractorContext): { payload: TypeRef; payloadIndex?: number; payloadSchema?: string } {
  const p = m.parameters.find((param) => findDecorator(param, 'Payload'));
  if (!p) return { payload: { text: 'void' } };
  const type = ctx.checker.getTypeAtLocation(p);
  // `@Payload(schema)`: the runtime validates this schema, not the one derived from the type.
  const schema = literalValue(findDecorator(p, 'Payload')?.args[0], ctx);
  const payloadSchema = schema !== undefined && schema !== null ? `spinajs/${ctx.packageName}/${className}.${m.name.text}.payload` : undefined;
  if (payloadSchema) ctx.schemas[payloadSchema] = schema;
  return { payload: { ...ctx.typeRef(type, p, `${className}_${m.name.text}_Payload`), ...ctx.runtimeTypeFields(type, p) }, payloadIndex: m.parameters.indexOf(p), ...(payloadSchema ? { payloadSchema } : {}) };
}

const STREAM_TYPES = new Set(['AsyncIterable', 'AsyncIterableIterator', 'AsyncGenerator']);

export function streamItemOf(type: ts.Type, ctx: ExtractorContext): ts.Type | undefined {
  if (!isReference(type) || !STREAM_TYPES.has(type.getSymbol()?.name ?? '')) return undefined;
  return ctx.checker.getTypeArguments(type)[0];
}

function resultOf(m: NamedMethod, className: string, ctx: ExtractorContext): Pick<SocketCommandEntry, 'result' | 'stream'> {
  const sig = ctx.checker.getSignatureFromDeclaration(m);
  if (!sig) return { result: { text: 'unknown' } };
  const returned = ctx.checker.getReturnTypeOfSignature(sig);
  const hint = `${className}_${m.name.text}_Result`;
  const item = streamItemOf(returned, ctx);
  return item ? { result: ctx.typeRef(item, m, hint), stream: true } : { result: ctx.typeRef(returned, m, hint) };
}

/** The policy class `@SocketAccess` mounts (http-socket access.ts). */
export const SOCKET_ACCESS_POLICY = 'SocketAccessPolicy';

type SocketScope = 'handler' | 'class';

/** http guard decorators, each with the socket form that `@spinajs/http-socket` mounts in its place. */
const HTTP_GUARDS = [
  [AUTHZ_HTTP, 'Access', 'SocketAccess'],
  [HTTP, 'Policy', 'SocketPolicy'],
] as const;

/** `@SocketAccess` joins the `@SocketPolicy` groups as one more alternative: its policy and the `also` policies, ANDed. */
function guardsOf(node: ts.HasDecorators, scope: SocketScope, ctx: ExtractorContext): { access?: string[]; policies: PolicyRef[][] } {
  const access = socketAccessOf(node, ctx);
  const policies = policyGroupsOf(node, ctx, 'socket');
  for (const [declaredIn, http, socket] of HTTP_GUARDS) {
    const written = declaredDecorator(node, declaredIn, [http], ctx)?.decorator;
    if (written) ctx.warn('AUTHZ013', `@${http} guards no socket handler: @spinajs/http-socket mounts @${socket}, so this check never runs here`, written.node);
  }
  if (access) policies.push([{ type: SOCKET_ACCESS_POLICY, options: [scope] }, ...alsoOf(socketAccessArgs(node, ctx)?.options, ctx).map((type) => ({ type, options: [] as unknown[] }))]);
  return { ...(access ? { access } : {}), policies };
}

/** `@UseSocketMiddleware(Type, ...options)` of `@spinajs/http-socket` on `node`, in source order; omitted when there are none. */
function socketMiddlewaresOf(node: ts.HasDecorators, ctx: ExtractorContext): { middlewares?: MiddlewareRef[] } {
  const middlewares = decoratorsOf(node).flatMap((d): MiddlewareRef[] => {
    const origin = decoratorOrigin(d, ctx);
    if (origin?.name !== 'UseSocketMiddleware' || origin.package !== HTTP_SOCKET) return [];
    const type = identifierName(d.args[0]) ?? 'unknown';
    const options = literalArgs(d.args.slice(1), ctx);
    return [options ? { type, options } : { type }];
  });
  return middlewares.length ? { middlewares } : {};
}

function eventOf(m: NamedMethod, className: string, ev: DecoratorInfo, ctx: ExtractorContext): SocketEventEntry {
  const { access, policies } = guardsOf(m, 'handler', ctx);
  return {
    name: (literalValue(ev.args[0], ctx) as string | undefined) ?? m.name.text,
    handler: m.name.text,
    ...payloadOf(m, className, ctx),
    ...(access ? { access } : {}),
    ...(policies.length ? { policies } : {}),
  };
}

function commandOf(m: NamedMethod, className: string, cmd: DecoratorInfo, ctx: ExtractorContext): SocketCommandEntry {
  const { access, policies } = guardsOf(m, 'handler', ctx);
  const middlewares = socketMiddlewaresOf(m, ctx);
  const fields = access ? socketFieldsOf(m, ctx) : undefined;
  return {
    name: (literalValue(cmd.args[0], ctx) as string | undefined) ?? m.name.text,
    handler: m.name.text,
    ...payloadOf(m, className, ctx),
    ...resultOf(m, className, ctx),
    options: (literalValue(cmd.args[1], ctx) as SocketCommandEntry['options'] | undefined) ?? {},
    ...(access ? { access } : {}),
    ...(fields ? { fields } : {}),
    policies,
    ...middlewares,
    source: ctx.sourceRef(m),
  };
}

const HTTP_SOCKET_COMMON = '@spinajs/http-socket-common';

function isDefineContract(init: ts.Expression | undefined, ctx: ExtractorContext): init is ts.CallExpression {
  return !!init && ts.isCallExpression(init) && isFunctionOf(init.expression, 'defineContract', HTTP_SOCKET_COMMON, ctx.checker);
}

function contractIdOf(decl: ts.VariableDeclaration & { name: ts.Identifier }, call: ts.CallExpression, ctx: ExtractorContext): string {
  return (literalValue(call.arguments[0], ctx) as string | undefined) ?? `${ctx.packageName}:${decl.name.text}`;
}

/** A contract declared in a dependency is only a `.d.ts` here; its id lives in the dependency's manifest fragment, found by package and export name. */
function dependencyContractId(decl: ts.VariableDeclaration & { name: ts.Identifier }): string | undefined {
  const owner = decl.getSourceFile().isDeclarationFile ? owningPackage(decl.getSourceFile().fileName) : undefined;
  if (!owner) return undefined;
  const socketContracts = fragmentOf(owner).fragment?.socketContracts ?? [];
  const exported = decl.name.text;
  return (socketContracts.find((c) => c.exportName === exported) ?? socketContracts.find((c) => c.id === `${owner.name}:${exported}`))?.id;
}

/** The id of the contract named by `@SocketController(prefix, { contract })`; its declaration must be a `defineContract` call in a source file. */
function boundContractOf(sc: DecoratorInfo, ctx: ExtractorContext): string | undefined {
  const options = sc.args[1];
  if (!options || !ts.isObjectLiteralExpression(options)) return undefined;
  const property = options.properties.find((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name.getText() === 'contract');
  const expr = property && (ts.isPropertyAssignment(property) ? property.initializer : (property as ts.ShorthandPropertyAssignment).name);
  if (!expr) return undefined;

  const symbol = resolveAlias(ctx.checker, ctx.checker.getSymbolAtLocation(expr));
  const decl = symbol?.valueDeclaration;
  if (decl && ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name)) {
    const named = decl as ts.VariableDeclaration & { name: ts.Identifier };
    if (ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const && isDefineContract(decl.initializer, ctx)) return contractIdOf(named, decl.initializer, ctx);

    const imported = dependencyContractId(named);
    if (imported) return imported;
  }
  ctx.warn(
    'SOCK004',
    `cannot resolve the contract bound to this socket controller: ${expr.getText()} is neither a defineContract() const in this package (a let or var may be reassigned, so it is not read) nor exported by a dependency with a manifest fragment; give it an explicit id with defineContract('<id>') or export it from a package with a manifest fragment`,
    expr,
  );
  return undefined;
}

function diArgsOf(node: ts.ClassDeclaration, ctx: ExtractorContext): NonNullable<SocketControllerEntry['diArgs']> {
  return node.members.filter(ts.isMethodDeclaration).flatMap((m) =>
    m.parameters.flatMap((p, index) => (findDecorator(p, 'FromDI') ? [{ handler: m.name.getText(), index, ...ctx.runtimeTypeFields(ctx.checker.getTypeAtLocation(p), p) }] : [])),
  );
}

function controllerOf(node: NamedClass, sc: DecoratorInfo | undefined, ctx: ExtractorContext): SocketControllerEntry {
  const commands: SocketCommandEntry[] = [];
  const events: SocketControllerEntry['events'] = [];
  for (const m of node.members) {
    if (!ts.isMethodDeclaration(m) || !ts.isIdentifier(m.name)) continue;
    const named = m as NamedMethod;
    const cmd = findDecorator(m, 'Command');
    const ev = findDecorator(m, 'OnEvent');
    if (cmd) commands.push(commandOf(named, node.name.text, cmd, ctx));
    else if (ev) events.push(eventOf(named, node.name.text, ev, ctx));
  }
  const contract = sc && boundContractOf(sc, ctx);
  const diArgs = diArgsOf(node, ctx);
  const { access, policies } = guardsOf(node, 'class', ctx);
  const middlewares = socketMiddlewaresOf(node, ctx);
  const fields = access ? socketFieldsOf(node, ctx) : undefined;
  return {
    id: `${ctx.packageName}:${node.name.text}`,
    className: node.name.text,
    prefix: (literalValue(sc?.args[0], ctx) as string | undefined) ?? '',
    ...(contract ? { contract } : {}),
    ...(access ? { access } : {}),
    ...(fields ? { fields } : {}),
    ...(policies.length ? { policies } : {}),
    ...middlewares,
    commands,
    events,
    ...(diArgs.length ? { diArgs } : {}),
    source: ctx.sourceRef(node),
  };
}

const declarations = new WeakMap<SocketControllerEntry, NamedClass>();

/** The class an entry of this run was extracted from; entries read from a fragment have none. */
export const socketDeclarationOf = (entry: SocketControllerEntry): NamedClass | undefined => declarations.get(entry);

function socketControllersIn(file: ts.SourceFile, ctx: ExtractorContext, wanted: (node: ts.ClassDeclaration, sc: DecoratorInfo | undefined) => boolean): SocketControllerEntry[] {
  return classesIn(file, (node) => wanted(node, findDecorator(node, 'SocketController'))).map((node) => {
    const entry = controllerOf(node, findDecorator(node, 'SocketController'), ctx);
    declarations.set(entry, node);
    return entry;
  });
}

export const extractSocketControllers: Extractor<SocketControllerEntry> = (ctx, file) => socketControllersIn(file, ctx, (node, sc) => !!sc && !isAbstractClass(node));

const SOCKET_HANDLER_DECORATORS = ['Command', 'OnEvent', 'OnConnect', 'OnDisconnect'];
const hasSocketHandler = (node: ts.ClassDeclaration): boolean => node.members.some((m) => ts.isMethodDeclaration(m) && SOCKET_HANDLER_DECORATORS.some((name) => findDecorator(m, name)));

const SOCKET_CLASS_GUARDS = ['SocketAccess', 'SocketPolicy', 'SocketPolicyGroup', 'UseSocketMiddleware'];
const hasSocketClassGuard = (node: ts.ClassDeclaration, ctx: ExtractorContext): boolean => !!declaredDecorator(node, HTTP_SOCKET, SOCKET_CLASS_GUARDS, ctx);

/** Nothing mounts an abstract or undecorated base, but a subclass serves its handlers, looks their types up here and inherits its class guards. */
export const extractSocketControllerBases: Extractor<SocketControllerEntry> = (ctx, file) =>
  socketControllersIn(file, ctx, (node, sc) => (isAbstractClass(node) || !sc) && (hasSocketHandler(node) || hasSocketClassGuard(node, ctx)) && ctx.isSubclassOf(node, 'BaseSocketController', HTTP_SOCKET));

function membersOf(type: ts.Type, ctx: ExtractorContext, node: ts.Node): Map<string, ts.Type> {
  return new Map(type.getProperties().map((p) => [p.name, ctx.checker.getTypeOfSymbolAtLocation(p, node)]));
}

function refsOf(type: ts.Type | undefined, ctx: ExtractorContext, node: ts.Node, hintPrefix: string): Record<string, TypeRef> {
  const out: Record<string, TypeRef> = {};
  if (type) for (const [name, t] of membersOf(type, ctx, node)) out[name] = ctx.typeRef(t, node, `${hintPrefix}_${name}`);
  return out;
}

/** The `[payload, result]` tuples of a contract, by name. */
function exchangesOf(type: ts.Type | undefined, ctx: ExtractorContext, node: ts.Node, hintPrefix: string): SocketContractEntry['commands'] {
  const out: SocketContractEntry['commands'] = {};
  if (!type) return out;
  for (const [name, tuple] of membersOf(type, ctx, node)) {
    const [payload, result] = ctx.checker.getTypeArguments(tuple as ts.TypeReference);
    out[name] = { payload: ctx.typeRef(payload, node, `${hintPrefix}_${name}_Payload`), result: ctx.typeRef(result, node, `${hintPrefix}_${name}_Result`) };
  }
  return out;
}

function contractOf(decl: ts.VariableDeclaration & { name: ts.Identifier }, shape: ts.Type, ctx: ExtractorContext): SocketContractEntry {
  const top = membersOf(shape, ctx, decl);
  const commands = exchangesOf(top.get('commands'), ctx, decl, decl.name.text);
  const events = refsOf(top.get('events'), ctx, decl, `${decl.name.text}_event`);
  const clientEvents = refsOf(top.get('clientEvents'), ctx, decl, `${decl.name.text}_clientEvent`);
  const requests = exchangesOf(top.get('requests'), ctx, decl, `${decl.name.text}_request`);
  return {
    id: `${ctx.packageName}:${decl.name.text}`,
    commands,
    events,
    clientEvents,
    ...(Object.keys(requests).length ? { requests } : {}),
    source: ctx.sourceRef(decl),
  };
}

export const extractSocketContracts: Extractor<SocketContractEntry> = (ctx, file) => {
  const out: SocketContractEntry[] = [];
  for (const st of file.statements) {
    if (!ts.isVariableStatement(st) || !(st.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const decl of st.declarationList.declarations) {
      const init = decl.initializer;
      const typeArg = isDefineContract(init, ctx) ? init.typeArguments?.[0] : undefined;
      if (!typeArg || !isDefineContract(init, ctx) || !ts.isIdentifier(decl.name)) continue;
      const named = decl as ts.VariableDeclaration & { name: ts.Identifier };
      const id = contractIdOf(named, init, ctx);
      // the default id already encodes the export name
      const exportName = id === `${ctx.packageName}:${named.name.text}` ? {} : { exportName: named.name.text };
      out.push({ ...contractOf(named, ctx.checker.getTypeFromTypeNode(typeArg), ctx), id, ...exportName });
    }
  }
  return out;
};
