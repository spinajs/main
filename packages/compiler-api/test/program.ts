import { dirname, resolve } from 'node:path';
import { ts } from '../src/index.js';

export interface TestProgram {
  program: ts.Program;
  checker: ts.TypeChecker;
  sourceFiles: ts.SourceFile[];
}

/** The program of a fixture's tsconfig and the files under the tsconfig's folder that are not declaration files. */
export function programOf(tsconfig: string): TestProgram {
  const path = resolve(tsconfig);
  const root = dirname(path);
  const parsed = ts.parseJsonConfigFileContent(ts.readConfigFile(path, (p) => ts.sys.readFile(p)).config, ts.sys, root);
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true } });
  return { program, checker: program.getTypeChecker(), sourceFiles: program.getSourceFiles().filter((f) => !f.isDeclarationFile && resolve(f.fileName).startsWith(root)) };
}
