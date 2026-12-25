import { ts } from '@spinajs/compiler-api';

const builtFiles = new Map<string, ts.SourceFile | undefined>();

/** The JavaScript tsc wrote next to a declaration file, which has lost every initializer. */
export function builtFileOf(declarationFile: string): ts.SourceFile | undefined {
  const path = declarationFile.replace(/\.d\.([mc]?)ts$/, '.$1js');
  if (!builtFiles.has(path)) {
    const text = path !== declarationFile ? ts.sys.readFile(path) : undefined;
    builtFiles.set(path, text !== undefined ? ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS) : undefined);
  }
  return builtFiles.get(path);
}
