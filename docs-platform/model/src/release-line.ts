export interface ReleaseLine {
  state: 'released' | 'next';
  /** `v4 (next)` before the first documented minor is released, then the released minor, `v4.0`. */
  label: string;
  /** Path under `docs/` of the newest What's new page whose minor is released; the oldest page before that. */
  whatsNew: string;
}

export interface WhatsNewPage {
  /** Path under `docs/`. */
  sourcePath: string;
  /** `4.0` */
  version: string;
  released: boolean;
}

interface Minor {
  major: number;
  minor: number;
}

export const WHATS_NEW = /^whats-new-(\d+)\.(\d+)\.md$/;
const VERSION = /^(\d+)\.(\d+)\.\d+/;
const MINOR_PRERELEASE = /^\d+\.\d+\.0-/;

/** The `whats-new-X.Y.md` pages of `docs/`, newest first. A prerelease such as 4.0.0-rc.1 counts as before 4.0. */
export function whatsNewPages(version: string, sourcePaths: readonly string[]): WhatsNewPage[] {
  const current = currentMinor(version);
  const limit = MINOR_PRERELEASE.test(version) ? 0 : 1;
  return sourcePaths
    .flatMap((sourcePath) => {
      const minor = minorOf(WHATS_NEW, sourcePath);
      return minor === undefined ? [] : [{ sourcePath, minor }];
    })
    .sort((a, b) => compareMinors(b.minor, a.minor))
    .map(({ sourcePath, minor }) => ({ sourcePath, version: format(minor), released: compareMinors(minor, current) < limit }));
}

/** `undefined` when `docs/` has no `whats-new-X.Y.md` page. */
export function releaseLine(version: string, sourcePaths: readonly string[]): ReleaseLine | undefined {
  const pages = whatsNewPages(version, sourcePaths);
  const oldest = pages.at(-1);
  if (oldest === undefined) return undefined;
  const newest = pages.find(({ released }) => released);
  if (newest === undefined) return { state: 'next', label: `v${String(parseInt(oldest.version, 10))} (next)`, whatsNew: oldest.sourcePath };
  return { state: 'released', label: `v${MINOR_PRERELEASE.test(version) ? newest.version : format(currentMinor(version))}`, whatsNew: newest.sourcePath };
}

function currentMinor(version: string): Minor {
  const current = minorOf(VERSION, version);
  if (current === undefined) throw new Error(`"${version}" is not a package version`);
  return current;
}

function format({ major, minor }: Minor): string {
  return `${String(major)}.${String(minor)}`;
}

function minorOf(pattern: RegExp, value: string): Minor | undefined {
  const match = pattern.exec(value);
  return match === null ? undefined : { major: Number(match[1]), minor: Number(match[2]) };
}

function compareMinors(a: Minor, b: Minor): number {
  return a.major - b.major || a.minor - b.minor;
}
