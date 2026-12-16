import { ts } from '@spinajs/compiler-api';
import type { ModelEntry, PersonalDataEntry, SourceRef } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { literalValue, propertyNameText } from '../decorators.js';
import { fragmentOf } from '../dependency-bases.js';
import { owningPackage, type OwningPackage } from '../schema/framework-members.js';
import { baseChain } from '../symbols.js';
import { classSymbolOf, modelIdOf, otherPackageOf, unwrapped } from './access-resources.js';
import { declaredDecorator, isFunctionOf, originOf, programDeclares } from './decorator-origin.js';
import { modelDeclarationOf } from './models.js';

export const PRIVACY = '@spinajs/privacy';

type Facts = Omit<PersonalDataEntry, 'model' | 'source'>;

/** `subject`, `model` or `column:<name>`: a nearer declaration of the same key hides the inherited one. */
type Key = string;

interface Declaration {
  facts: Facts;
  /** Absent for a declaration read from a dependency's fragment: the row then points at the model. */
  source?: SourceRef;
}

type Local = Map<ts.Symbol, Map<Key, Required<Declaration>>>;

type Declarations = Map<Key, Declaration>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function statedOf(options: ts.Expression | undefined, ctx: ExtractorContext): Record<string, unknown> {
  const raw = literalValue(options, ctx);
  return isRecord(raw) ? raw : {};
}

function timing(stated: Record<string, unknown>): Pick<Facts, 'retention' | 'retentionFrom' | 'purpose'> {
  const { retention, retentionFrom, purpose } = stated;
  return {
    ...(typeof retention === 'string' ? { retention } : {}),
    ...(typeof retentionFrom === 'string' ? { retentionFrom } : {}),
    ...(typeof purpose === 'string' ? { purpose } : {}),
  };
}

function subjectFacts(options: ts.Expression | undefined, ctx: ExtractorContext): Facts {
  const { type } = statedOf(options, ctx);
  return { subject: true, ...(typeof type === 'string' ? { subjectType: type } : {}) };
}

function modelFacts(options: ts.Expression | undefined, ctx: ExtractorContext): Facts {
  const stated = statedOf(options, ctx);
  const { erase } = stated;
  return { ...(erase === 'blank' || erase === 'delete' ? { erase } : {}), ...timing(stated) };
}

/** The erased value itself never reaches the manifest, only whether it differs per row. */
function columnFacts(column: string, options: ts.Expression | undefined, ctx: ExtractorContext): Facts {
  const stated = statedOf(options, ctx);
  const { category, erasedValue } = stated;
  const constant = erasedValue === null || typeof erasedValue === 'string' || typeof erasedValue === 'number' || typeof erasedValue === 'boolean';
  return {
    column,
    ...(typeof category === 'string' ? { category } : {}),
    ...(erasedValue === 'unique' ? { erasedValue: 'unique' as const } : constant ? { erasedValue: 'constant' as const } : {}),
    ...timing(stated),
  };
}

function add(out: Local, symbol: ts.Symbol, key: Key, facts: Facts, node: ts.Node, ctx: ExtractorContext): void {
  const own = out.get(symbol) ?? new Map<Key, Required<Declaration>>();
  own.set(key, { facts, source: ctx.sourceRef(node) });
  out.set(symbol, own);
}

/** `@PersonalData.Model`, only through the `PersonalData` that `@spinajs/privacy` declares. */
function isPersonalModel(decorator: ts.Decorator, ctx: ExtractorContext): boolean {
  const expr = decorator.expression;
  const callee = ts.isCallExpression(expr) ? expr.expression : expr;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'Model') return false;
  const owner = originOf(callee.expression, ctx);
  return owner?.name === 'PersonalData' && owner.package === PRIVACY;
}

function classDeclarations(node: ts.ClassDeclaration, symbol: ts.Symbol, out: Local, ctx: ExtractorContext): void {
  const subject = declaredDecorator(node, PRIVACY, ['DataSubject'], ctx);
  if (subject) add(out, symbol, 'subject', subjectFacts(subject.decorator.args[0], ctx), node, ctx);
  const personal = (ts.getDecorators(node) ?? []).find((d) => isPersonalModel(d, ctx));
  const options = personal && ts.isCallExpression(personal.expression) ? personal.expression.arguments[0] : undefined;
  if (personal) add(out, symbol, 'model', modelFacts(options, ctx), node, ctx);
  for (const member of node.members) {
    if (!ts.isPropertyDeclaration(member)) continue;
    const column = declaredDecorator(member, PRIVACY, ['PersonalData'], ctx);
    const name = column && propertyNameText(member.name);
    if (column && name) add(out, symbol, `column:${name}`, columnFacts(name, column.decorator.args[0], ctx), member, ctx);
  }
}

function registration(node: ts.CallExpression, out: Local, ctx: ExtractorContext): void {
  const name = ['registerDataSubject', 'registerPersonalData'].find((fn) => isFunctionOf(node.expression, fn, PRIVACY, ctx.checker));
  if (name === undefined || node.arguments.length === 0) return;
  const symbol = classSymbolOf(unwrapped(node.arguments[0]), ctx.checker);
  if (symbol === undefined || !(symbol.flags & ts.SymbolFlags.Class)) {
    // The decorators of @spinajs/privacy pass the decorated class through.
    if (ctx.packageName !== PRIVACY) ctx.warn('PRV001', `${name}() is called with an argument that names no class, so the build cannot tell which model it marks: the manifest does not list that personal data and the data map leaves it out. Call ${name} once per class, with the class`, node.arguments[0]);
    return;
  }
  if (name === 'registerDataSubject') {
    add(out, symbol, 'subject', subjectFacts(node.arguments[1], ctx), node, ctx);
  } else {
    const column = literalValue(node.arguments[1], ctx);
    if (typeof column === 'string') add(out, symbol, `column:${column}`, columnFacts(column, node.arguments[2], ctx), node, ctx);
  }
}

/** The decorated classes and literal registration calls of the package; the last declaration of a key wins, as at run time. */
function declarationsIn(files: readonly ts.SourceFile[], ctx: ExtractorContext): Local {
  const out: Local = new Map();
  const visit = (node: ts.Node): void => {
    const symbol = ts.isClassDeclaration(node) && node.name ? ctx.checker.getSymbolAtLocation(node.name) : undefined;
    if (symbol && ts.isClassDeclaration(node)) classDeclarations(node, symbol, out, ctx);
    if (ts.isCallExpression(node)) registration(node, out, ctx);
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return out;
}

const keyOf = (row: PersonalDataEntry): Key => (row.column !== undefined ? `column:${row.column}` : row.subject ? 'subject' : 'model');
function factsOf(row: PersonalDataEntry): Facts {
  const { model: _model, source: _source, ...facts } = row;
  return facts;
}

/** A class from a dependency is only a `.d.ts` here, without decorators: what it declares is in that package's fragment. */
function dependencyPersonalData(ctx: ExtractorContext): (symbol: ts.Symbol) => Declarations | undefined {
  const owners = new Map<string, OwningPackage | undefined>();
  const rows = new Map<string, readonly PersonalDataEntry[]>();
  const ownerOf = (file: string): OwningPackage | undefined => {
    if (!owners.has(file)) owners.set(file, owningPackage(file));
    return owners.get(file);
  };
  const rowsOf = (owner: OwningPackage): readonly PersonalDataEntry[] => {
    let found = rows.get(owner.root);
    if (!found) {
      found = fragmentOf(owner).fragment?.personalData ?? [];
      rows.set(owner.root, found);
    }
    return found;
  };
  return (symbol) => {
    const file = symbol.declarations?.[0]?.getSourceFile();
    const owner = file?.isDeclarationFile ? ownerOf(file.fileName) : undefined;
    if (!owner?.fragment) return undefined;
    const id = modelIdOf(symbol, ctx);
    const own = rowsOf(owner).filter((r) => r.model === id);
    return own.length ? new Map(own.map((r) => [keyOf(r), { facts: factsOf(r) }])) : undefined;
  };
}

/** The declarations of a class and its bases, the nearest one of each key first. */
function inherited(symbol: ts.Symbol, local: Local, dependency: (symbol: ts.Symbol) => Declarations | undefined, checker: ts.TypeChecker): Declarations {
  const out: Declarations = new Map();
  const declared = checker.getDeclaredTypeOfSymbol(symbol);
  for (const current of [declared, ...baseChain(checker, declared)]) {
    const owner = current.getSymbol();
    if (!owner) break;
    // A package may register more on a dependency's model: the registry merges both, this package's last.
    const own = new Map([...(dependency(owner) ?? []), ...(local.get(owner) ?? [])]);
    // A subject is the marked class only, as `declaredSubject` of @spinajs/privacy.
    for (const [key, declaration] of own) if (!out.has(key) && (key !== 'subject' || owner === symbol)) out.set(key, declaration);
  }
  return out;
}

const rank = (key: Key): number => (key === 'subject' ? 0 : key === 'model' ? 1 : 2);

/** Rows of one model, the class-level ones first. */
function rowsFor(model: string, declarations: Iterable<[Key, Required<Declaration>]>): PersonalDataEntry[] {
  return [...declarations].sort(([a], [b]) => rank(a) - rank(b)).map(([, { facts, source }]) => ({ model, ...facts, source }));
}

/** A declaration read from a dependency's fragment points at the model that inherits it. */
const placed = (declarations: Declarations, fallback: SourceRef): Array<[Key, Required<Declaration>]> =>
  [...declarations].map(([key, { facts, source }]) => [key, { facts, source: source ?? fallback }]);

/**
 * The personal-data declarations of `@spinajs/privacy` as manifest rows: those of each own model, inherited from its bases,
 * then those this package registers for a model of another package. `models` must be the entries `extractModels`
 * returned: a copy has lost its class declaration.
 */
export function personalDataOf(ctx: ExtractorContext, files: readonly ts.SourceFile[], models: ModelEntry[]): PersonalDataEntry[] {
  if (!programDeclares(ctx.program, PRIVACY)) return [];
  const local = declarationsIn(files, ctx);
  const dependency = dependencyPersonalData(ctx);
  const covered = new Set<ts.Symbol>();
  const rows: PersonalDataEntry[] = [];

  for (const model of models) {
    const declaration = modelDeclarationOf(model);
    const symbol = declaration?.name && ctx.checker.getSymbolAtLocation(declaration.name);
    if (!symbol) continue;
    covered.add(symbol);
    rows.push(...rowsFor(model.id, placed(inherited(symbol, local, dependency, ctx.checker), model.source)));
  }

  for (const [symbol, declarations] of local) {
    if (covered.has(symbol) || otherPackageOf(symbol, ctx) === undefined) continue;
    rows.push(...rowsFor(modelIdOf(symbol, ctx), declarations));
  }
  return rows;
}
