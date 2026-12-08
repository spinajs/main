import type { Diagnostic, SourceRef } from '@spinajs/manifest';
import type { ts } from './ts.js';

export type JsonSchema = { [keyword: string]: unknown };

export interface DeriveOptions {
  idPrefix: string;
  maxDepth: number;
  sourceRef?: (node: ts.Node) => SourceRef;
  /** Names the declaring type when the node lies outside the analyzed package, so diagnostics can say where the type came from. */
  foreignOwner?: (node: ts.Node) => string | undefined;
  /** Members declared here are left out of object schemas (framework base classes). */
  excludeMembersOf?: (declaration: ts.Declaration) => boolean;
  /** Which type produced each registry entry, kept across calls to detect id collisions. */
  owners?: Map<string, ts.Type>;
  /** Handlers of plugins: asked after enums, primitives and well-known types, before every structural handler. */
  handlers?: readonly TypeHandler[];
}

export interface DeriveContext {
  checker: ts.TypeChecker;
  node: ts.Node;
  options: DeriveOptions;
  registry: Map<string, JsonSchema>;
  diagnostics: Diagnostic[];
  seen: Map<ts.Type, string>;
  owners: Map<string, ts.Type>;
  /** Union and intersection aliases being derived on the current path, and the ones found to refer to themselves. */
  aliasStack: Set<ts.Type>;
  recursiveAliases: Set<ts.Type>;
  depth: number;
  /** Handlers recurse through this, so they never import the engine. */
  derive: (ctx: DeriveContext, type: ts.Type) => JsonSchema;
}

/** Answers with the schema of a type it knows, or `undefined` to let the next handler try. */
export type TypeHandler = (ctx: DeriveContext, type: ts.Type) => JsonSchema | undefined;

export function schemaDiagnostic(ctx: DeriveContext, code: 'SCH001' | 'SCH002' | 'SCH004' | 'SCH005' | 'SCH006', severity: Diagnostic['severity'], message: string): void {
  const owner = ctx.options.foreignOwner?.(ctx.node);
  ctx.diagnostics.push({ code, severity, message: owner ? `${message} (declared in ${owner})` : message, source: ctx.options.sourceRef?.(ctx.node) });
}
