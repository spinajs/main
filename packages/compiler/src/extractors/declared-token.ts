import { ts } from '@spinajs/compiler-api';
import { builtFileOf } from './built-file.js';
import { evaluateKey } from './key-evaluator.js';
import { calleeName } from '../decorators.js';

const MAX_DEPTH = 6;

function topLevelDeclaration(sf: ts.SourceFile, name: string): ts.VariableDeclaration | undefined {
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const found = statement.declarationList.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === name);
    if (found) return found;
  }
  return undefined;
}

/** The initializer of a top-level `const`: a `let` or `var` may be reassigned before the value is read. */
function topLevelConst(sf: ts.SourceFile, name: string): ts.Expression | undefined {
  const decl = topLevelDeclaration(sf, name);
  return decl && ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const ? decl.initializer : undefined;
}

/** Modules that `export * from`, `export { name } from` or `import { name } from` bring `name` in from. */
function reexportSources(sf: ts.SourceFile, name: string): { spec: string; exported: string }[] {
  const out: { spec: string; exported: string }[] = [];
  for (const s of sf.statements) {
    if (!ts.isExportDeclaration(s) && !ts.isImportDeclaration(s)) continue;
    const spec = s.moduleSpecifier;
    if (!spec || !ts.isStringLiteral(spec)) continue;
    const clause = ts.isExportDeclaration(s) ? s.exportClause : s.importClause?.namedBindings;
    if (!clause) out.push({ spec: spec.text, exported: name });
    else if (ts.isNamedExports(clause) || ts.isNamedImports(clause)) {
      for (const el of clause.elements) if (el.name.text === name) out.push({ spec: spec.text, exported: el.propertyName?.text ?? name });
    }
  }
  return out;
}

function stringConst(sf: ts.SourceFile, name: string, options: ts.CompilerOptions, depth: number): string | undefined {
  // A local binding of any kind shadows what an import brings in, so a local `let` ends the search unread.
  if (topLevelDeclaration(sf, name)) {
    const init = topLevelConst(sf, name);
    return init ? stringValue(init, sf, options, depth + 1) : undefined;
  }
  if (depth >= MAX_DEPTH) return undefined;
  for (const { spec, exported } of reexportSources(sf, name)) {
    const declarationFile = ts.resolveModuleName(spec, sf.fileName, options, ts.sys).resolvedModule?.resolvedFileName;
    const next = declarationFile && builtFileOf(declarationFile);
    const value = next ? stringConst(next, exported, options, depth + 1) : undefined;
    if (value !== undefined) return value;
  }
  return undefined;
}

function stringValue(expr: ts.Expression, sf: ts.SourceFile, options: ts.CompilerOptions, depth: number): string | undefined {
  if (depth > MAX_DEPTH) return undefined;
  return evaluateKey(expr, (id) => (ts.isIdentifier(id) ? stringConst(sf, id.text, options, depth) : undefined));
}

/** Key of `export const NAME = token(key)`, read from the JavaScript next to a declaration file. A failure names the step that failed. */
export function declaredTokenKey(declarationFile: string, name: string, options: ts.CompilerOptions): { key: string } | { failure: string } {
  const built = builtFileOf(declarationFile);
  if (!built) return { failure: 'its package has no JavaScript file next to its declaration file' };
  const init = topLevelConst(built, name);
  const arg = init && ts.isCallExpression(init) && calleeName(init.expression) === 'token' ? init.arguments[0] : undefined;
  if (!arg) return { failure: `${name} is not a top-level token(...) constant in the JavaScript of its package` };
  const key = stringValue(arg, built, options, 0);
  return key === undefined ? { failure: 'its key in the JavaScript of its package is not a literal string' } : { key };
}
