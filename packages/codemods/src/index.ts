import type { Node, Project, SourceFile } from 'ts-morph';
import { libMjsImports } from './transforms/lib-mjs-imports.js';
import { esmModuleSupport } from './transforms/esm-module-support.js';
import { problemJsonNote } from './transforms/problem-json-note.js';
import { httpMiddlewareHooks } from './transforms/http-middleware-hooks.js';
import { removedNames } from './transforms/removed-names.js';

/** records something a transform could not rewrite; shown to the user at the end of the run */
export type Report = (node: Node, message: string) => void;

export interface Transform {
  name: string;
  description: string;
  /** returns true when it changed the file */
  apply(project: Project, file: SourceFile, report?: Report): boolean;
}

export const V4_TRANSFORMS: Transform[] = [libMjsImports, esmModuleSupport, problemJsonNote, httpMiddlewareHooks, removedNames];

export * from './run.js';
