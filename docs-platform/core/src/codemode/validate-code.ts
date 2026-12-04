import { parse, type Node, type Program as AstProgram } from 'acorn';
import { full } from 'acorn-walk';

export interface PreparedProgram {
  ok: true;
  code: string;
  shape: 'body' | 'function';
  functionSource: string;
  lineOffset: number;
}

export interface ProgramError {
  ok: false;
  message: string;
  line?: number;
  column?: number;
}

const FENCE = /^\s*```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```\s*$/;
const HEADER = 'async function run(docs, console) {\n';

export function prepareProgram(source: string, maxChars: number): PreparedProgram | ProgramError {
  if (source.trim() === '') return { ok: false, message: 'code is empty' };
  if (source.length > maxChars) {
    return { ok: false, message: `code has ${source.length} characters, the limit is ${maxChars}` };
  }
  let code = FENCE.exec(source)?.[1] ?? source;

  let ast: AstProgram;
  try {
    ast = parseScript(code);
  } catch (err) {
    return syntaxError(err, 0);
  }
  const forbidden = findForbidden(ast);
  if (forbidden) return forbidden;

  const shape = isSingleFunction(ast) ? 'function' : 'body';
  if (shape === 'body') code = returnLastExpression(code, ast);

  const functionSource = shape === 'body' ? `${HEADER}${code}\n}\n` : `${HEADER}return await (\n${code}\n)();\n}\n`;
  const lineOffset = shape === 'body' ? 1 : 2;

  // A module parse with one default export proves the code cannot close the wrapper.
  try {
    const module = parse(`export default ${functionSource}`, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    if (module.body.length !== 1 || module.body[0]?.type !== 'ExportDefaultDeclaration') {
      return { ok: false, message: 'code must stay inside the function body' };
    }
  } catch (err) {
    return syntaxError(err, lineOffset);
  }
  return { ok: true, code, shape, functionSource, lineOffset };
}

function parseScript(code: string): AstProgram {
  return parse(code, {
    ecmaVersion: 'latest',
    sourceType: 'script',
    allowReturnOutsideFunction: true,
    allowAwaitOutsideFunction: true,
    locations: true,
  });
}

function findForbidden(ast: Node): ProgramError | undefined {
  let found: ProgramError | undefined;
  full(ast, (node) => {
    if (found) return;
    const isImportMeta = node.type === 'MetaProperty' && node.meta.name === 'import';
    if (node.type === 'ImportExpression' || isImportMeta) {
      const start = node.loc?.start;
      found = {
        ok: false,
        message: 'import() and import.meta are not available: everything goes through the docs object',
        ...(start === undefined ? {} : { line: start.line, column: start.column + 1 }),
      };
    }
  });
  return found;
}

function isSingleFunction(ast: AstProgram): boolean {
  const only = ast.body.length === 1 ? ast.body[0] : undefined;
  return (
    only?.type === 'ExpressionStatement' &&
    (only.expression.type === 'ArrowFunctionExpression' || only.expression.type === 'FunctionExpression')
  );
}

function returnLastExpression(code: string, ast: AstProgram): string {
  const last = ast.body.at(-1);
  if (last?.type !== 'ExpressionStatement') return code;
  return `${code.slice(0, last.start)}return ${code.slice(last.start)}`;
}

function syntaxError(err: unknown, lineOffset: number): ProgramError {
  const message = err instanceof Error ? err.message.replace(/ \(\d+:\d+\)$/, '') : String(err);
  const loc = locationOf(err);
  const base = { ok: false as const, message: `SyntaxError: ${message}` };
  if (!loc || loc.line - lineOffset < 1) return base;
  return { ...base, line: loc.line - lineOffset, column: loc.column };
}

function locationOf(err: unknown): { line: number; column: number } | undefined {
  if (typeof err !== 'object' || err === null || !('loc' in err)) return undefined;
  const loc = err.loc;
  if (typeof loc !== 'object' || loc === null || !('line' in loc) || !('column' in loc)) return undefined;
  return typeof loc.line === 'number' && typeof loc.column === 'number' ? { line: loc.line, column: loc.column + 1 } : undefined;
}
