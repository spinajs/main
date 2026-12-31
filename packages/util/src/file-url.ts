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

// Native code and a Promise combinator have a frame without a line: `at Array.forEach (<anonymous>)`, `at async Promise.all (index 0)`.
const FRAME_WITH_LINE = /^at .*:\d+:\d+\)?$/;
const NODE_FRAME = /[ (]node:/;

/**
 * The stack frame of the nearest caller that `skip` does not match, as V8 writes it: `at listTasks (/app/src/tasks.ts:12:5)`.
 * For a message that names the application's line: `skip` matches the frames of the packages in between. Frames of node
 * and frames without a line are always skipped.
 *
 * @param skip - tested against the text of a frame; its path is in the form of the platform, or a `file://` url
 * @param depth - how many frames to read, when the caller sits deeper than `Error.stackTraceLimit`
 * @returns undefined when no frame is left
 * @example
 * const site = callSite(/[\\/]my-package[\\/](src|lib)[\\/]/) ?? 'unknown call site';
 */
export function callSite(skip: RegExp, depth = Error.stackTraceLimit): string | undefined {
  const holder: { stack?: string } = {};
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = depth;
  try {
    Error.captureStackTrace(holder, callSite);
  } finally {
    Error.stackTraceLimit = limit;
  }

  const frames = (holder.stack ?? '').split('\n').map((line) => line.trim());
  return frames.find((frame) => FRAME_WITH_LINE.test(frame) && !NODE_FRAME.test(frame) && !skip.test(frame));
}
