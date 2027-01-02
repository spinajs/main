import type { DecisionRecord } from '@spinajs/authz';
import { DbDecisionLog } from '@spinajs/authz-orm/audit';
import { DI } from '@spinajs/di';
import { Log } from '@spinajs/log';
import sinon from 'sinon';

/** Writes `records` with DbDecisionLog, which only logs a write that fails: here it rejects. */
export async function logDecisions(records: DecisionRecord[]): Promise<void> {
  const error = sinon.stub(DI.resolve<Log>(Log, ['authz-decision-log']), 'error');
  try {
    await new DbDecisionLog().write(records);
    sinon.assert.notCalled(error);
  } finally {
    error.restore();
  }
}
