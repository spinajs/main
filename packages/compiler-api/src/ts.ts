import ts from 'typescript';

/** The one TypeScript of a compile. The engine and every plugin take it from here, never from `typescript`: `SyntaxKind` numbers differ between versions. */
export { ts };
