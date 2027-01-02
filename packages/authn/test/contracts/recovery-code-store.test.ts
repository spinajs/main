import * as chai from 'chai';
import 'mocha';
import { sha256 } from '@spinajs/util/crypto';

import type { IdentityRef } from '../../src/contracts/credentials.js';
import { RecoveryCodeStore } from '../../src/contracts/mfa.js';

const expect = chai.expect;

const alice: IdentityRef = { type: 'user', id: 'alice' };

class MemoryRecoveryCodes extends RecoveryCodeStore {
  hashes: string[] = [];
  readonly asked: string[] = [];
  async remove(): Promise<void> {
    this.hashes = [];
  }
  protected async replace(_id: IdentityRef, hashes: readonly string[]): Promise<void> {
    this.hashes = [...hashes];
  }
  protected async spend(_id: IdentityRef, hash: string): Promise<boolean> {
    this.asked.push(hash);
    return this.hashes.includes(hash);
  }
}

describe('RecoveryCodeStore', () => {
  it('makes distinct 80 bit codes, and its store sees their SHA-256 only', async () => {
    const store = new MemoryRecoveryCodes();
    const codes = await store.issue(alice, 10);
    expect(Object.isFrozen(codes)).to.eq(true);
    expect(new Set(codes).size).to.eq(10);
    for (const code of codes) expect(code).to.match(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
    expect(store.hashes).to.deep.eq(codes.map((code) => sha256(code.replaceAll('-', ''))));
    expect(await store.issue(alice, 0)).to.deep.eq([]);
    expect(store.hashes).to.deep.eq([]);
  });

  it('reads a code in lower case, with spaces and without dashes', async () => {
    const store = new MemoryRecoveryCodes();
    const [code] = await store.issue(alice, 1);
    for (const typed of [code, ` ${code.toLowerCase()} `, code.replaceAll('-', ''), code.replaceAll('-', ' ')]) expect(await store.redeem(alice, typed), typed).to.eq(true);
  });

  it('never asks the store for a malformed code', async () => {
    const store = new MemoryRecoveryCodes();
    for (const bad of ['', 'ABCD', 'A'.repeat(17), '1'.repeat(16), 'ß'.repeat(8), 'ı'.repeat(16), 12, null, undefined]) expect(await store.redeem(alice, bad as string), String(bad)).to.eq(false);
    expect(store.asked).to.deep.eq([]);
  });
});
