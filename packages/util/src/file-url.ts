import { fileURLToPath } from 'node:url';

/** The path of a `file:` url, in forward slashes like the paths a glob scan gives. `windows` picks whose path rules apply. */
export function filePathOfUrl(url: string, windows = process.platform === 'win32'): string {
  const path = fileURLToPath(url, { windows });
  return windows ? path.replaceAll('\\', '/') : path;
}

/** Frames of the transpiler and of node, which sit between a decorator and the file it is used in. */
const TRANSPILER_FRAMES = ['tslib', 'reflect-metadata', '__decorate', '__esDecorate', 'node:internal'];

/**
 * The file of the nearest caller whose stack frame holds none of `skip`, read from the V8 stack. A decorator that
 * skips the frames of its own package gets the file it is used in.
 */
export function captureSourceFile(skip: string[]): string | undefined {
  const holder: { stack?: string } = {};
  Error.captureStackTrace(holder, captureSourceFile);

  const skipped = [...skip, ...TRANSPILER_FRAMES];
  for (const frame of holder.stack?.split('\n') ?? []) {
    if (skipped.some((marker) => frame.includes(marker))) {
      continue;
    }

    // `at name (path:line:col)` or `at path:line:col`
    const file = (/\(([^()]+):\d+:\d+\)\s*$/.exec(frame) ?? /at\s+([^\s()]+):\d+:\d+\s*$/.exec(frame))?.[1];
    if (file) {
      return file.startsWith('file://') ? filePathOfUrl(file) : file;
    }
  }

  return undefined;
}
