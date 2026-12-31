import { ts } from '@spinajs/compiler-api';
import type { ModelEntry, ModelTenant, TenancyModel } from '@spinajs/manifest';
import { walk, type ExtractorContext } from '../context.js';
import { literalValue } from '../decorators.js';
import { classSymbolOf, modelIdOf, otherPackageOf } from './access-resources.js';
import { declaredDecorator, isFunctionOf, programDeclares } from './decorator-origin.js';
import { modelDeclarationOf } from './models.js';
import { nearestInChain, unwrapExpression } from '../symbols.js';
import { declaringFragment } from '../dependency-bases.js';
import { isPlainObject } from '@spinajs/util';

export const TENANCY_ORM = '@spinajs/tenancy-orm';

interface Registration {
  tenant: ModelTenant;
  node: ts.Node;
}

interface Found {
  tenant: ModelTenant;
  registration?: Registration;
}

/** Only what the options state: a member that is missing or not a literal is the application's default. */
function tenantOf(options: ts.Expression | undefined, ctx: ExtractorContext): ModelTenant {
  const raw = literalValue(options, ctx);
  const stated: Record<string, unknown> = isPlainObject(raw) ? raw : {};
  const { isolation, column, rls } = stated;
  return {
    ...(isolation === 'row' || isolation === 'schema' ? { isolation } : {}),
    ...(typeof column === 'string' || column === false ? { column } : {}),
    ...(typeof rls === 'boolean' ? { rls } : {}),
  };
}

function decorated(node: ts.Node, ctx: ExtractorContext): [ts.Symbol, Registration] | undefined {
  if (!ts.isClassDeclaration(node) || !node.name) return undefined;
  const found = declaredDecorator(node, TENANCY_ORM, ['Tenant'], ctx);
  const symbol = found && ctx.checker.getSymbolAtLocation(node.name);
  return found && symbol ? [symbol, { tenant: tenantOf(found.decorator.args[0], ctx), node }] : undefined;
}

function registered(node: ts.Node, ctx: ExtractorContext): [ts.Symbol, Registration] | undefined {
  if (!ts.isCallExpression(node) || node.arguments.length === 0 || !isFunctionOf(node.expression, 'registerTenantModel', TENANCY_ORM, ctx.checker)) return undefined;
  const symbol = classSymbolOf(unwrapExpression(node.arguments[0]), ctx.checker);
  if (symbol === undefined || !(symbol.flags & ts.SymbolFlags.Class)) {
    ctx.warn('TEN016', 'registerTenantModel() is called with an argument that names no class, so the build cannot tell which model it makes a tenant model: the manifest does not list it and no tenancy rule checks it. Call registerTenantModel once per class, with the class', node.arguments[0]);
    return undefined;
  }
  return [symbol, { tenant: tenantOf(node.arguments[1], ctx), node }];
}

/** `@Tenant` classes and literal `registerTenantModel(Model, options?)` calls; the first one of a class wins. */
function registrationsIn(files: readonly ts.SourceFile[], ctx: ExtractorContext): Map<ts.Symbol, Registration> {
  const out = new Map<ts.Symbol, Registration>();
  for (const file of files) walk(file, (node) => {
    const found = decorated(node, ctx) ?? registered(node, ctx);
    if (found && !out.has(found[0])) out.set(...found);
  });
  return out;
}

const nearestTenant = (symbol: ts.Symbol, registrations: Map<ts.Symbol, Registration>, ctx: ExtractorContext): Found | undefined =>
  nearestInChain(symbol, ctx.checker, (owner) => {
    const registration = registrations.get(owner);
    if (registration) return { tenant: registration.tenant, registration };
    const inherited = declaringFragment(owner, ctx)?.models.find((m) => m.className === owner.name)?.tenant;
    return inherited && { tenant: inherited };
  });

/**
 * One row per tenant model of the package, then one per model of another package it registers. `models` must be the
 * entries `extractModels` returned: a copy has lost its class declaration.
 */
export function tenantModelsOf(ctx: ExtractorContext, files: readonly ts.SourceFile[], models: ModelEntry[]): TenancyModel[] {
  const registrations = programDeclares(ctx.program, TENANCY_ORM) ? registrationsIn(files, ctx) : new Map<ts.Symbol, Registration>();
  const covered = new Set<ts.Symbol>();
  const rows: TenancyModel[] = [];

  for (const model of models) {
    const declaration = modelDeclarationOf(model);
    const symbol = declaration?.name && ctx.checker.getSymbolAtLocation(declaration.name);
    const found = symbol && nearestTenant(symbol, registrations, ctx);
    if (!symbol || !found) continue;
    covered.add(symbol);
    rows.push({ model: model.id, tenant: found.tenant, source: found.registration ? ctx.sourceRef(found.registration.node) : model.source });
  }

  for (const [symbol, registration] of registrations) {
    if (covered.has(symbol) || otherPackageOf(symbol, ctx) === undefined) continue;
    rows.push({ model: modelIdOf(symbol, ctx), tenant: registration.tenant, source: ctx.sourceRef(registration.node) });
  }
  return rows;
}
