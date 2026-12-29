import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { readFragment, type ts } from '@spinajs/compiler-api';
import type { ControllerEntry, ManifestFragment, SocketControllerEntry, SourceRef } from '@spinajs/manifest';
import type { ExtractorContext } from './context.js';
import type { ExternalBases } from './extractors/inherited-routes.js';
import { owningPackage, type OwningPackage } from './schema/framework-members.js';

const NO_FRAGMENT = 'ships no manifest fragment';
const UNREADABLE = 'has a manifest fragment this compiler cannot read';

export interface LocatedFragment {
  owner: OwningPackage;
  fragment?: ManifestFragment;
  problem?: typeof NO_FRAGMENT | typeof UNREADABLE;
}

export function fragmentOf(owner: OwningPackage): LocatedFragment {
  const path = owner.fragment ? join(owner.root, owner.fragment) : undefined;
  if (!path || !existsSync(path)) return { owner, problem: NO_FRAGMENT };
  const fragment = readFragment(path);
  return fragment ? { owner, fragment } : { owner, problem: UNREADABLE };
}

function fragmentReader(): (symbol: ts.Symbol) => ManifestFragment | undefined {
  const byRoot = new Map<string, ManifestFragment | undefined>();
  return (symbol) => {
    const file = symbol.declarations?.[0]?.getSourceFile();
    const owner = file?.isDeclarationFile ? owningPackage(file.fileName) : undefined;
    if (!owner) return undefined;
    if (!byRoot.has(owner.root)) byRoot.set(owner.root, fragmentOf(owner).fragment);
    return byRoot.get(owner.root);
  };
}

/**
 * The fragment of the dependency that declares `symbol`: a class of a dependency is only a `.d.ts` here, without decorators.
 * It is found by the folder of that file, because a package can be installed twice.
 */
export const declaringFragment = (symbol: ts.Symbol, ctx: ExtractorContext): ManifestFragment | undefined => ctx.once(fragmentReader)(symbol);

const stem = (file: string): string => file.replace(/\.d\.[mc]?ts$|\.[mc]?[jt]s$/, '');

/**
 * The entry for `declarationFile` among same-named ones: `lib/x/y.d.ts` of the dependency against `src/x/y.ts` in its
 * fragment. Only the outDir and rootDir differ, so of the sources ending in `x/y` the shortest is the module itself.
 */
function inModuleOf<T extends { source: SourceRef }>(entries: T[], declarationFile: string, located: LocatedFragment): T | undefined {
  const outDir = located.fragment?.package.outDir ?? 'lib';
  const rel = stem(relative(located.owner.root, declarationFile).replaceAll('\\', '/'));
  const tail = rel.startsWith(`${outDir}/`) ? rel.slice(outDir.length + 1) : rel;
  const candidates = entries.map((e) => ({ e, declared: stem(e.source.file) })).filter(({ declared }) => declared === tail || declared.endsWith(`/${tail}`));
  return candidates.sort((a, b) => a.declared.length - b.declared.length)[0]?.e;
}

/**
 * Entries for base classes declared in other packages. Their declaration files carry no decorators, so the decorator facts
 * come from the owning package's manifest fragment; `withInheritedRoutes` re-types them through the checker as for a local base.
 */
export function dependencyBases(ctx: ExtractorContext): ExternalBases {
  const byRoot = new Map<string, LocatedFragment>();
  const byFile = new Map<string, LocatedFragment | undefined>();
  const reported = new Set<string>();

  const locateFile = (file: string): LocatedFragment | undefined => {
    const owner = owningPackage(file);
    if (!owner || owner.name === ctx.packageName) return undefined;
    const located = byRoot.get(owner.root) ?? fragmentOf(owner);
    byRoot.set(owner.root, located);
    return located;
  };

  const locate = (file: string): LocatedFragment | undefined => {
    if (!byFile.has(file)) byFile.set(file, locateFile(file));
    return byFile.get(file);
  };

  const find = <T extends { className: string; source: SourceRef }>(decl: ts.ClassDeclaration, pick: (f: ManifestFragment) => T[]): T | undefined => {
    const className = decl.name?.text;
    const file = decl.getSourceFile().fileName;
    const located = className ? locate(file) : undefined;
    if (!className || !located) return undefined;
    if (!located.fragment) {
      const key = `${located.owner.name}:${className}`;
      if (!reported.has(key)) {
        const message = `${className} from ${located.owner.name}, which ${located.problem}: the routes and handlers it declares are not in the manifest`;
        // An unreadable fragment is the app's to fix (rebuild or upgrade the dependency); a package without one may be fine.
        if (located.problem === UNREADABLE) ctx.warn('CMP009', message);
        else ctx.info('CMP009', message);
      }
      reported.add(key);
      return undefined;
    }
    const named = pick(located.fragment).filter((e) => e.className === className);
    return named.length <= 1 ? named[0] : inModuleOf(named, file, located);
  };

  return {
    controller: (decl) => find<ControllerEntry>(decl, (f) => [...f.controllers, ...(f.controllerBases ?? [])]),
    socketController: (decl) => find<SocketControllerEntry>(decl, (f) => [...f.socketControllers, ...(f.socketControllerBases ?? [])]),
  };
}
