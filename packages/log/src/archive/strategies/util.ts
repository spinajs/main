import { IStat } from "@spinajs/fs";
import GlobToRegExp from "glob-to-regexp";
import { posix } from "path";
import { ILogArchiveContext } from "../context.js";

/**
 * Prefix every archived file name gets.
 */
export const ARCHIVE_PREFIX = "archived_";

export interface IArchiveEntry {
  /**
   * Path of the archive relative to `archiveFs` base path.
   */
  path: string;
  stat: IStat;
}

/**
 * Joins archive dir + file name with forward slashes. fs providers resolve
 * paths against their base path and normalize separators, so a posix join keeps
 * behaviour identical across platforms.
 */
export function archivePath(ctx: ILogArchiveContext, name: string): string {
  return ctx.archiveDir ? posix.join(ctx.archiveDir, name) : name;
}

/** `archived_<name>_<seq><ext>`, the name LogArchiveService.moveToArchive() gives. */
const ARCHIVE_NAME = /^archived_(.*)_\d+(\.[^.]*)?$/;

/**
 * Lists the archives of this target's own log file in `ctx.archiveDir` on
 * `ctx.archiveFs`, sorted ascending by modification time ( oldest first, newest
 * last ). Archives of other log files, directories and unrelated files are ignored.
 */
export async function listArchives(ctx: ILogArchiveContext): Promise<IArchiveEntry[]> {
  let names: string[];
  try {
    names = await ctx.archiveFs.list(ctx.archiveDir || "/");
  } catch {
    // archive dir may not exist yet ( nothing rotated )
    return [];
  }

  // a placeholder matches any text, so archives of earlier dates of a dated path are found too
  const ownFile = GlobToRegExp(posix.basename(ctx.options.path.replace(/\$\{[^}]*\}/g, "*").replace(/\\/g, "/")));
  const entries: IArchiveEntry[] = [];

  for (const name of names) {
    const [, base, ext = ""] = ARCHIVE_NAME.exec(name.replace(/\.zip$/, "")) ?? [];
    if (base === undefined || !ownFile.test(base + ext)) {
      continue;
    }

    const p = archivePath(ctx, name);
    try {
      const stat = await ctx.archiveFs.stat(p);
      if (stat.IsDirectory) {
        continue;
      }
      entries.push({ path: p, stat });
    } catch {
      // stat can fail on a file removed concurrently - skip it
    }
  }

  entries.sort((a, b) => {
    const at = a.stat.ModifiedTime?.toMillis() ?? 0;
    const bt = b.stat.ModifiedTime?.toMillis() ?? 0;
    return at - bt;
  });

  return entries;
}
