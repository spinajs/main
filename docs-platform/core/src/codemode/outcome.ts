import type { ExecuteLimits } from './limits.ts';
import type { ProgramError } from './validate-code.ts';

export interface SandboxError {
  name: string;
  message: string;
  stack: string;
}

export type SandboxOutcome =
  | { ok: true; json: string; totalChars: number; logs: string[]; droppedLogs: number }
  | { ok: false; error: SandboxError; logs: string[]; droppedLogs: number };

export interface ToolText {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

export function hostFailure(name: string, message: string): SandboxOutcome {
  return { ok: false, error: { name, message, stack: '' }, logs: [], droppedLogs: 0 };
}

export function parseOutcome(raw: unknown): SandboxOutcome {
  if (!isRecord(raw)) return hostFailure('SandboxError', 'the sandbox returned no outcome');
  const rawLogs = raw['logs'];
  const logs = Array.isArray(rawLogs) ? rawLogs.filter((l): l is string => typeof l === 'string') : [];
  const droppedLogs = typeof raw['droppedLogs'] === 'number' ? raw['droppedLogs'] : 0;
  const json = raw['json'];
  if (raw['ok'] === true && typeof json === 'string') {
    const totalChars = typeof raw['totalChars'] === 'number' ? raw['totalChars'] : json.length;
    return { ok: true, json, totalChars, logs, droppedLogs };
  }
  const error = raw['error'];
  if (raw['ok'] === false && isRecord(error)) {
    return {
      ok: false,
      error: { name: text(error['name'], 'Error'), message: text(error['message'], ''), stack: text(error['stack'], '') },
      logs,
      droppedLogs,
    };
  }
  return hostFailure('SandboxError', 'the sandbox returned an invalid outcome');
}

// Agent code shares the harness's global scope and can patch what it uses, so every cap is applied again here.
export function formatOutcome(outcome: SandboxOutcome, lineOffset: number, limits: ExecuteLimits): ToolText {
  const consoleText = formatLogs(outcome.logs, outcome.droppedLogs, limits.maxLogChars);
  if (outcome.ok) {
    const shown = outcome.json.slice(0, limits.maxResultChars);
    const total = Math.max(outcome.totalChars, outcome.json.length);
    const parts = [shown];
    if (total > shown.length) parts.push(truncationNote(total, shown.length));
    if (consoleText) parts.push(consoleText);
    return { content: [{ type: 'text', text: parts.join('\n') }] };
  }
  const where = userLocation(outcome.error.stack, lineOffset);
  const head = `${outcome.error.name}: ${outcome.error.message}`.slice(0, limits.maxResultChars) + locationSuffix(where);
  return { content: [{ type: 'text', text: [head, consoleText].filter((p) => p !== '').join('\n') }], isError: true };
}

export function formatProgramError(error: ProgramError): ToolText {
  const where = error.line === undefined ? undefined : { line: error.line, ...(error.column === undefined ? {} : { column: error.column }) };
  return { content: [{ type: 'text', text: error.message + locationSuffix(where) }], isError: true };
}

export function truncationNote(total: number, shown: number): string {
  return `[truncated: the result has ${total} characters, ${shown} are shown. Return less: pick fields, slice arrays, or count instead of listing.]`;
}

export function userLocation(stack: string, lineOffset: number): { line: number; column?: number } | undefined {
  const match = /user\.js:(\d+)(?::(\d+))?/.exec(stack);
  if (!match) return undefined;
  const line = Number(match[1]) - lineOffset;
  if (!(line >= 1)) return undefined;
  return match[2] === undefined ? { line } : { line, column: Number(match[2]) };
}

function locationSuffix(where: { line: number; column?: number } | undefined): string {
  if (!where) return '';
  return where.column === undefined ? ` (line ${where.line})` : ` (line ${where.line}, column ${where.column})`;
}

function formatLogs(logs: string[], dropped: number, maxChars: number): string {
  if (logs.length === 0 && dropped === 0) return '';
  const body = logs.join('\n').slice(0, maxChars);
  const tail = dropped > 0 ? `\n[${dropped} console lines dropped]` : '';
  return `--- console ---\n${body}${tail}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}
