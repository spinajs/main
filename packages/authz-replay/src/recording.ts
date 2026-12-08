import { AuthzConfigError, SYSTEM, runWithPrincipal } from '@spinajs/authz';
import type { DecisionRecord } from '@spinajs/authz';
import { instantOf } from '@spinajs/authz-ir';
import { AuthzDecisionLogEntry, readDecisionRecord } from '@spinajs/authz-orm/audit';
import { Injectable } from '@spinajs/di';
import { RecordingSource, RecordingUnreadable } from '@spinajs/replay';
import type { Recording } from '@spinajs/replay';

import { AUTHZ_POLICY_ARTIFACT, AUTHZ_REPLAY_DOMAIN } from './names.js';

/** The payload of an authz recording: the record as `readDecisionRecord` read it, and the keys the log cut. */
export class DecisionRecording {
  constructor(
    readonly record: DecisionRecord,
    readonly truncated: readonly string[],
  ) {}
}

/** The plain columns of a logged row, read as SYSTEM on the primary, as the log's own reads are. */
export async function decisionLogRow(id: string): Promise<AuthzDecisionLogEntry | undefined> {
  return runWithPrincipal(SYSTEM, async () => {
    // first() is typed as the model; a missing row is undefined at run time.
    const row: AuthzDecisionLogEntry | undefined = await AuthzDecisionLogEntry.query().onPrimary().where('id', id).first();
    return row;
  });
}

function recordingOf(record: DecisionRecord, truncated: readonly string[]): Recording {
  return {
    id: record.id,
    domain: AUTHZ_REPLAY_DOMAIN,
    at: instantOf(record),
    now: new Date(record.at),
    durationMs: record.durationMs ?? 0,
    outcome: record.allowed ? 'allow' : 'deny',
    versions: { [AUTHZ_POLICY_ARTIFACT]: record.policyHash },
    inputsHash: record.inputsHash,
    payload: new DecisionRecording(record, truncated),
  };
}

/** The recordings of the authz domain: the rows of `authz_decision_log`. */
@Injectable(RecordingSource)
export class DecisionRecordingSource extends RecordingSource {
  readonly domain = AUTHZ_REPLAY_DOMAIN;

  /** @throws RecordingUnreadable for a logged row that does not read back as a record */
  async load(id: string): Promise<Recording | undefined> {
    let read: Awaited<ReturnType<typeof readDecisionRecord>>;
    try {
      read = await readDecisionRecord(id);
    } catch (err) {
      // Lane L's rule 1: a row that is there but unreadable is reported; any other fault, a bad id among them, is thrown.
      if (!(err instanceof AuthzConfigError) || (await decisionLogRow(id)) === undefined) throw err;
      throw new RecordingUnreadable(err.message, err);
    }
    return read === undefined ? undefined : recordingOf(read.record, read.truncated);
  }
}
