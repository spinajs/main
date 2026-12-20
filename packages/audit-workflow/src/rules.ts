import type { AuditInput, AuditOutcome } from '@spinajs/audit';
import { WORKFLOW_ENGINE_REASONS } from '@spinajs/workflow';
import type { SerializedError, WorkflowLifecycleEvent } from '@spinajs/workflow';

import { WORKFLOW_AUDIT_EVENTS } from './schema.js';

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

const strings = (value: unknown, fallback: readonly string[]): readonly string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : fallback);

const matches = (patterns: readonly string[], name: string): boolean => patterns.some((pattern) => (pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name));

/** Told in the caller's async context: the caller is their actor. The others come from the activation. */
export const CALLER_EVENTS: ReadonlySet<WorkflowLifecycleEvent['type']> = new Set(['instance.started', 'instance.signalled', 'instance.cancel-requested', 'instance.retry-requested']);

export interface WorkflowAuditRules {
  readonly trail: string;
  records(event: WorkflowLifecycleEvent): boolean;
}

/** `undefined` without an `audit.workflow` section naming its trail: nothing is recorded. */
export function workflowAuditRules(section: unknown): WorkflowAuditRules | undefined {
  if (!isRecord(section) || typeof section.trail !== 'string' || section.trail === '') return undefined;
  const trail = section.trail;
  const events = strings(section.events, WORKFLOW_AUDIT_EVENTS);
  // ctx.now(), uuid() and random() are journaled as markers: one trail row per call unless asked for (GV-Q7 A).
  const kinds = strings(section.kinds, ['step', 'emit']);
  const workflows = strings(section.workflows, ['*']);
  const exclude = strings(section.exclude, []);
  return {
    trail,
    records: (event) => events.includes(event.type) && (event.type !== 'step.finished' || kinds.includes(event.kind)) && matches(workflows, event.instance.workflow) && !matches(exclude, event.instance.workflow),
  };
}

// The message is left out: it can quote the data the step worked on, and a trail may be kept for years with no data subject to erase it by.
const errorOf = (error: SerializedError | null): Record<string, unknown> => (error === null ? {} : { error: { name: error.name, ...(error.step === undefined ? {} : { step: error.step }) } });

// A cancel() caller's own words are left out for the same reason as an error's message (GV19A-Q1).
const reasonOf = (reason: string): string => (WORKFLOW_ENGINE_REASONS.has(reason) ? reason : 'cancelled');

function outcomeOf(event: WorkflowLifecycleEvent): AuditOutcome {
  switch (event.type) {
    case 'step.finished':
    case 'step.compensated':
      return event.status === 'failed' ? 'failed' : 'ok';
    case 'instance.finished':
      // a compensated instance failed and was undone: it did not do what it was started for
      return event.status === 'failed' || event.status === 'compensated' ? 'failed' : 'ok';
    default:
      return 'ok';
  }
}

function detailsOf(event: WorkflowLifecycleEvent): Record<string, unknown> {
  switch (event.type) {
    case 'instance.signalled':
      return { signal: event.signal };
    case 'step.finished':
      return { step: event.step, kind: event.kind, status: event.status, attempt: event.attempt, durationMs: event.durationMs, ...errorOf(event.error) };
    case 'step.compensated':
      return { step: event.step, status: event.status };
    case 'instance.finished':
      return { status: event.status, ...(event.reason === null ? {} : { reason: reasonOf(event.reason) }) };
    default:
      return {};
  }
}

/** An `action` event `workflow.<event type>` with the instance as its subject. */
export function workflowAuditEvent(event: WorkflowLifecycleEvent): AuditInput {
  const { instance } = event;
  return {
    kind: 'action',
    action: `workflow.${event.type}`,
    outcome: outcomeOf(event),
    subject: { type: 'workflow', id: instance.id },
    data: { workflow: instance.workflow, version: instance.version, ...detailsOf(event) },
  };
}

const TRACEPARENT = /^[0-9a-f]{2}-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/;

/** The trace id of a W3C traceparent; none for a malformed or all-zero one. */
export function traceIdOf(traceParent: string | null): string | undefined {
  const traceId = traceParent === null ? undefined : TRACEPARENT.exec(traceParent)?.[1];
  return traceId === undefined || /^0+$/.test(traceId) ? undefined : traceId;
}
