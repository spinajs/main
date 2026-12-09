import { GLOBAL_TYPE, IRFragmentSource } from '@spinajs/authz-ir';
import type { IRFragment, RelationDef } from '@spinajs/authz-ir';
import { Injectable, Singleton } from '@spinajs/di';

/** `via` of the `parent` of files and directories: decision replay derives it from the path (`fsAncestors`). */
export const FS_ANCESTRY = 'fs';

const pathParent = (): RelationDef => ({ allowed: ['dir', 'fs'], source: { kind: 'ancestor', via: FS_ANCESTRY } });

/**
 * The scope chain of fs refs in the policy IR, step by step as `fsAncestors` walks it: a file or a directory has its
 * directory or the filesystem root as `parent`, a filesystem `$global`.
 */
export function fsToIR(): IRFragment {
  return {
    model: 'adapter:fs',
    types: {
      fs: { relations: { parent: { allowed: [GLOBAL_TYPE], source: { kind: 'ancestor', via: GLOBAL_TYPE } } }, permissions: {} },
      dir: { relations: { parent: pathParent() }, permissions: {} },
      file: { relations: { parent: pathParent() }, permissions: {} },
    },
  };
}

/** Registered at import, as the resource adapter is, so every policy compiled in the process holds the chain. */
@Singleton()
@Injectable(IRFragmentSource)
export class FsIRFragmentSource extends IRFragmentSource {
  fragment(): IRFragment {
    return fsToIR();
  }
}
