import { DateTime } from 'luxon';
import { Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import type { IdentityRef } from '@spinajs/authn/contracts';
import type { ISession } from './contracts.js';
import { refFromKey } from './match.js';
import { decodeSessionData } from './session-codec.js';
import { UserSession } from './session.js';

/**
 * A stored session as its store read it. A value the store cannot turn into the type below is passed on as it is.
 * `undefined` and `null` both mean "none" for `Impersonator`, `ExternalKey` and `Tenant`.
 */
export interface StoredSession {
  SessionId: string;

  /** `principalKey` text of the owner. */
  Subject: unknown;

  /** `principalKey` text. */
  Impersonator?: unknown;

  /** `active` or `pending`; anything else counts as unreadable. */
  State: unknown;

  /** A `DateTime` or ISO text. Every session has one: `undefined` counts as unreadable. */
  Creation: unknown;

  /** A `DateTime` or ISO text. Only `undefined` never expires: `null` is what an invalid date becomes in JSON. */
  Expiration?: unknown;

  /** What `encodeSessionData` wrote, or the same JSON already parsed by the driver. */
  Data: unknown;

  ExternalKey?: unknown;

  Tenant?: unknown;
}

const PASSED = DateTime.fromMillis(0, { zone: 'utc' });

// Each answers undefined for a value it cannot read.
const textOf = (value: unknown) => (typeof value === 'string' ? value : undefined);

function ownerOf(value: unknown): IdentityRef | undefined {
  const ref = refFromKey(value);
  return ref?.id ? ref : undefined;
}

/** A number is no instant: luxon reads 2099 as a year. */
function instantOf(value: unknown): DateTime | undefined {
  const at = typeof value === 'string' ? DateTime.fromISO(value) : value;
  return DateTime.isDateTime(at) && at.isValid ? at : undefined;
}

function dataOf(value: unknown): Map<string, unknown> | undefined {
  try {
    return decodeSessionData(value);
  } catch {
    // The error is not logged: its message can quote the stored Data.
    return undefined;
  }
}

const isNone = (value: unknown) => value === undefined || value === null;

/** Builds the session of a stored row, with one rule for damaged rows in every persistent store. */
@Injectable()
export class StoredSessionReader {
  @Logger('session-store')
  protected Log!: Log;

  /**
   * `null` only without a readable owner. A row with another field that cannot be read answers a session whose
   * `Expiration` has passed: it signs nobody in, and a revocation still finds it by its owner.
   */
  public read(row: StoredSession): ISession | null {
    const subject = ownerOf(row.Subject);
    if (!subject) {
      return null;
    }

    const unreadable: string[] = [];
    const field = <T>(name: keyof StoredSession, value: T | undefined, absent = false): T | undefined => {
      if (value === undefined && !absent) {
        unreadable.push(name);
      }
      return value;
    };

    const session = new UserSession({
      SessionId: row.SessionId,
      Subject: subject,
      Impersonator: field('Impersonator', ownerOf(row.Impersonator), isNone(row.Impersonator)),
      State: field('State', row.State === 'active' || row.State === 'pending' ? row.State : undefined) ?? 'pending',
      Creation: field('Creation', instantOf(row.Creation)) ?? PASSED,
      Expiration: field('Expiration', instantOf(row.Expiration), row.Expiration === undefined),
      Data: field('Data', dataOf(row.Data)) ?? new Map<string, unknown>(),
      ExternalKey: field('ExternalKey', textOf(row.ExternalKey), isNone(row.ExternalKey)),
      Tenant: field('Tenant', textOf(row.Tenant), isNone(row.Tenant)),
    });

    if (unreadable.length > 0) {
      session.Expiration = PASSED;
      // Without the session id, which is the storage key of a credential.
      this.Log.warn({ subject: row.Subject, fields: unreadable }, 'A stored session of ${subject} has fields that cannot be read: ${fields}. It counts as expired');
    }
    return session;
  }
}
