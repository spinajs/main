import { ts } from '@spinajs/compiler-api';
import { inheritSocketHandlers, type SocketCommandEntry, type SocketControllerEntry, type SocketEventEntry, type TypeRef } from '@spinajs/manifest';
import type { ExtractorContext, NamedClass } from '../context.js';
import { contractOf, type ExternalBases } from './inherited-routes.js';
import { methodTypeOf, withInherited, type Ancestor } from './lineage.js';
import { socketDeclarationOf, streamItemOf } from './socket.js';

/** The handler's signature as `sub` sees it, when that differs from the declaring class's view. */
function signatureSeenBy(handler: string, sub: NamedClass, declaring: ts.ClassDeclaration, ctx: ExtractorContext): ts.Signature | undefined {
  const seen = methodTypeOf(sub, handler, ctx.checker);
  return seen && seen !== methodTypeOf(declaring, handler, ctx.checker) ? seen.getCallSignatures()[0] : undefined;
}

/** Only the contract types (`text`, `schema`) change: `ref` stays where the `@Payload` decorator ran. */
function payloadSeenBy(entry: { payload: TypeRef; payloadIndex?: number }, signature: ts.Signature, sub: NamedClass, hint: string, ctx: ExtractorContext): TypeRef {
  const param = entry.payloadIndex !== undefined ? signature.parameters[entry.payloadIndex] : undefined;
  return param ? contractOf(ctx.typeRef(ctx.checker.getTypeOfSymbolAtLocation(param, sub), sub, `${hint}_Payload`), entry.payload) : entry.payload;
}

function commandSeenBy(c: SocketCommandEntry, sub: NamedClass, declaring: ts.ClassDeclaration, ctx: ExtractorContext): SocketCommandEntry {
  const signature = signatureSeenBy(c.handler, sub, declaring, ctx);
  if (!signature) return c;
  const hint = `${sub.name.text}_${c.handler}`;
  const returned = ctx.checker.getReturnTypeOfSignature(signature);
  // A streamed command records the item type, as the extractor does for its own commands.
  const item = c.stream ? streamItemOf(returned, ctx) : returned;
  const result = item ? ctx.typeRef(item, sub, `${hint}_Result`) : c.result;
  return { ...c, payload: payloadSeenBy(c, signature, sub, hint, ctx), result };
}

function eventSeenBy(e: SocketEventEntry, sub: NamedClass, declaring: ts.ClassDeclaration, ctx: ExtractorContext): SocketEventEntry {
  const signature = e.handler && signatureSeenBy(e.handler, sub, declaring, ctx);
  return signature ? { ...e, payload: payloadSeenBy(e, signature, sub, `${sub.name.text}_${e.handler}`, ctx) } : e;
}

function inheritFrom(own: SocketControllerEntry, node: NamedClass, ancestor: Ancestor<SocketControllerEntry>, ctx: ExtractorContext): SocketControllerEntry {
  const base = ancestor.entry;
  const seen = {
    ...base,
    commands: base.commands.map((c) => commandSeenBy(c, node, ancestor.declaration, ctx)),
    events: base.events.map((e) => eventSeenBy(e, node, ancestor.declaration, ctx)),
  };
  return { ...inheritSocketHandlers(own, [seen]), bases: [base.id, ...(base.bases ?? [])] };
}

/** Every socket entry with the handlers its ancestors contribute, in input order. Entries are resolved ancestors first, each once. */
export function withInheritedHandlers(entries: SocketControllerEntry[], ctx: ExtractorContext, external: ExternalBases): SocketControllerEntry[] {
  return withInherited(entries, ctx.checker, socketDeclarationOf, (decl) => external.socketController(decl), (own, node, ancestor) => inheritFrom(own, node, ancestor, ctx));
}

/**
 * Only an ancestor's `payloadIndex` is read back. An event's `handler` stays: a subclass in another package matches its
 * redeclared events by method, as http-socket does, and without the handler it could only match by event name.
 */
export function withoutRetypingHints(entry: SocketControllerEntry): SocketControllerEntry {
  if (entry.bases) return entry;
  return {
    ...entry,
    commands: entry.commands.map(({ payloadIndex: _payloadIndex, ...c }) => c),
    events: entry.events.map(({ payloadIndex: _payloadIndex, ...e }) => e),
  };
}
