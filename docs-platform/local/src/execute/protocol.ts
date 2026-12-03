import { MessagePort } from 'node:worker_threads';

import type { ExecuteLimits, PreparedProgram } from '@docs-platform/core/codemode';

export interface WorkerSetup {
  docsPort: MessagePort;
  signal: SharedArrayBuffer;
  maxMemoryBytes: number;
  maxStackBytes: number;
}

export interface RunRequest {
  kind: 'run';
  id: number;
  program: PreparedProgram;
  limits: ExecuteLimits;
}

export type WorkerMessage = { kind: 'ready' } | { kind: 'outcome'; id: number; outcome: unknown; memoryBytes: number };

export interface DocsRequest {
  seq: number;
  method: string;
  args: unknown[];
}

export type DocsReply = { seq: number; ok: true; value: unknown } | { seq: number; ok: false; message: string };

const LIMIT_KEYS = ['maxCodeChars', 'cpuMs', 'wallMs', 'subRequests', 'maxDocsCalls', 'maxResultChars', 'maxLogChars'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isWorkerSetup(value: unknown): value is WorkerSetup {
  return (
    isRecord(value) &&
    value['docsPort'] instanceof MessagePort &&
    value['signal'] instanceof SharedArrayBuffer &&
    typeof value['maxMemoryBytes'] === 'number' &&
    typeof value['maxStackBytes'] === 'number'
  );
}

export function isRunRequest(value: unknown): value is RunRequest {
  if (!isRecord(value) || value['kind'] !== 'run' || typeof value['id'] !== 'number') return false;
  const program = value['program'];
  const limits = value['limits'];
  return (
    isRecord(program) &&
    program['ok'] === true &&
    typeof program['functionSource'] === 'string' &&
    typeof program['lineOffset'] === 'number' &&
    isRecord(limits) &&
    LIMIT_KEYS.every((key) => typeof limits[key] === 'number')
  );
}

export function isWorkerMessage(value: unknown): value is WorkerMessage {
  if (!isRecord(value)) return false;
  if (value['kind'] === 'ready') return true;
  return value['kind'] === 'outcome' && typeof value['id'] === 'number' && typeof value['memoryBytes'] === 'number';
}

export function isDocsRequest(value: unknown): value is DocsRequest {
  return isRecord(value) && typeof value['seq'] === 'number' && typeof value['method'] === 'string' && Array.isArray(value['args']);
}

export function isDocsReply(value: unknown): value is DocsReply {
  if (!isRecord(value) || typeof value['seq'] !== 'number') return false;
  return value['ok'] === true || (value['ok'] === false && typeof value['message'] === 'string');
}
