import { MfaSecretStore } from '@spinajs/authn/contracts';
import type { IdentityRef, MfaRecord } from '@spinajs/authn/contracts';
import { _between, _check_arg, _integer, _is_number, _is_string, _max_length, _non_empty } from '@spinajs/util';
import { identityKey } from '@spinajs/authn-orm/identity';

const MAX_STEP = 32;

function text(value: unknown, what: string, max = Number.MAX_SAFE_INTEGER): string {
  return _check_arg(_is_string(_non_empty(), _max_length(max)))(value, what);
}

const rowKey = (id: IdentityRef, step: string): string => JSON.stringify([identityKey(id), text(step, 'step', MAX_STEP)]);

const copy = (row: MfaRecord): MfaRecord => Object.freeze({ ...row, confirmedAt: row.confirmedAt && new Date(row.confirmedAt.getTime()), createdAt: new Date(row.createdAt.getTime()) });

/** In-process store for tests and single-process apps; it loses every enrolment on restart. */
export class MemoryMfaSecretStore extends MfaSecretStore {
  private readonly rows = new Map<string, MfaRecord>();

  async get(id: IdentityRef, step: string): Promise<MfaRecord | null> {
    const row = this.rows.get(rowKey(id, step));
    return row ? copy(row) : null;
  }

  async put(id: IdentityRef, step: string, secretEnc: string, keyId: string): Promise<boolean> {
    const key = rowKey(id, step);
    const row: MfaRecord = Object.freeze({ secretEnc: text(secretEnc, 'secretEnc'), keyId: text(keyId, 'keyId', 32), confirmedAt: null, lastStep: null, createdAt: new Date() });
    if (this.rows.get(key)?.confirmedAt) {
      return false;
    }
    this.rows.set(key, row);
    return true;
  }

  async confirm(id: IdentityRef, step: string, expectedSecretEnc: string): Promise<boolean> {
    const key = rowKey(id, step);
    text(expectedSecretEnc, 'expectedSecretEnc');
    const row = this.rows.get(key);
    if (!row || row.confirmedAt || row.secretEnc !== expectedSecretEnc) {
      return false;
    }
    this.rows.set(key, Object.freeze({ ...row, confirmedAt: new Date() }));
    return true;
  }

  async acceptStep(id: IdentityRef, step: string, timeStep: number): Promise<boolean> {
    const key = rowKey(id, step);
    _check_arg(_is_number(_integer(), _between(0, Number.MAX_SAFE_INTEGER)))(timeStep, 'timeStep');
    const row = this.rows.get(key);
    if (!row || (row.lastStep !== null && row.lastStep >= timeStep)) {
      return false;
    }
    this.rows.set(key, Object.freeze({ ...row, lastStep: timeStep }));
    return true;
  }

  async remove(id: IdentityRef, step: string): Promise<void> {
    this.rows.delete(rowKey(id, step));
  }
}
