export interface ReleaseLine {
  state: 'released' | 'next';
  /** `v4 (next)` before the first documented minor is released, then the released minor, `v4.0`. */
  label: string;
  /** Path under `docs/` of the newest What's new page whose minor is released; the oldest page before that. */
  whatsNew: string;
}

interface Minor {
  major: number;
  minor: number;
}

const WHATS_NEW = /^whats-new-(\d+)\.(\d+)\.md$/;
const VERSION = /^(\d+)\.(\d+)\.\d+/;
const MINOR_PRERELEASE = /^\d+\.\d+\.0-/;

/** `undefined` when `docs/` has no `whats-new-X.Y.md` page. A prerelease such as 4.0.0-rc.1 counts as before 4.0. */
export function releaseLine(version: string, sourcePaths: readonly string[]): ReleaseLine | undefined {
  const current = minorOf(VERSION, version);
  if (current === undefined) throw new Error(`"${version}" is not a package version`);
  const pages = sourcePaths
    .flatMap((sourcePath) => {
      const minor = minorOf(WHATS_NEW, sourcePath);
      return minor === undefined ? [] : [{ sourcePath, ...minor }];
    })
    .sort(compareMinors);
  const oldest = pages[0];
  if (oldest === undefined) return undefined;
  const prerelease = MINOR_PRERELEASE.test(version);
  const newest = pages.findLast((page) => compareMinors(page, current) < (prerelease ? 0 : 1));
  if (newest === undefined) return { state: 'next', label: `v${String(oldest.major)} (next)`, whatsNew: oldest.sourcePath };
  const released = prerelease ? newest : current;
  return { state: 'released', label: `v${String(released.major)}.${String(released.minor)}`, whatsNew: newest.sourcePath };
}

function minorOf(pattern: RegExp, value: string): Minor | undefined {
  const match = pattern.exec(value);
  return match === null ? undefined : { major: Number(match[1]), minor: Number(match[2]) };
}

function compareMinors(a: Minor, b: Minor): number {
  return a.major - b.major || a.minor - b.minor;
}
