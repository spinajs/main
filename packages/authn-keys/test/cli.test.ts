import 'mocha';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { generateKeyPair } from '@spinajs/authn-testing';
import { CLI_ACTOR } from '@spinajs/authn/contracts';
import { AddKey, ListKeys, RevokeKey } from '../src/cli/index.js';
import authnKeysConfig from '../src/config/authn-keys.js';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Log, LogTarget } from '@spinajs/log';
import type { ICommonTargetOptions, ILogEntry } from '@spinajs/log';
import { disposeTestApps } from '@spinajs/testing';
import { keysParts } from './harness.js';

@NewInstance()
@Injectable('KeyCliRecorder')
class Recorder extends LogTarget<ICommonTargetOptions> {
  public readonly lines: string[] = [];

  public write({ Variables }: ILogEntry): void {
    this.lines.push(String(Variables.message));
  }
}

describe('authn:key-add, authn:key-list, authn:key-revoke', () => {
  let dir: string;
  let printed: string[];
  let log: Log | undefined;

  async function keys() {
    const parts = await keysParts({}, 'sqlite');
    log = DI.resolve(Log, ['authn-keys']);
    printed = (log.addTarget({ name: 'KeyCli', type: 'KeyCliRecorder' }, { level: 'info' }) as Recorder).lines;
    return parts;
  }

  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'authn-keys-cli-'));
  });
  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  afterEach(async () => {
    await log?.removeTarget('KeyCli');
    await disposeTestApps();
  });

  it('adds a service key from inline JWK, lists it and revokes it, recording the CLI as actor', async () => {
    const p = await keys();
    const kp = generateKeyPair('EdDSA');
    await (await p.container.resolve(AddKey)).execute('service', 'runner-1', { jwk: JSON.stringify({ ...kp.publicJwk, kid: 'ignored', alg: 'RS256' }), name: 'runner', expires: '2099-01-01T00:00:00Z' });
    assert.deepStrictEqual(printed.splice(0), [`Key registered: kid ${kp.kid}, EdDSA, thumbprint ${kp.kid}`]);
    const [key] = await p.registry.list({ type: 'service', id: 'runner-1' });
    assert.deepStrictEqual({ createdBy: key.createdBy, name: key.name, expiresAt: key.expiresAt?.toISOString() }, { createdBy: CLI_ACTOR, name: 'runner', expiresAt: '2099-01-01T00:00:00.000Z' });

    const list = await p.container.resolve(ListKeys);
    await list.execute('service', 'runner-1');
    const [line, ...more] = printed.splice(0);
    assert.deepStrictEqual(more, []);
    assert.ok(line.startsWith(`${kp.kid}  EdDSA  runner  created `) && line.includes('revoked -'), line);
    await list.execute('service', 'nobody');
    assert.deepStrictEqual(printed.splice(0), ['No keys']);

    const revoke = await p.container.resolve(RevokeKey);
    await assert.rejects(revoke.execute('agent', 'runner-1', kp.kid), /no key/, 'another owner type');
    await revoke.execute('service', 'runner-1', kp.kid);
    assert.deepStrictEqual(printed, [`Key ${kp.kid} revoked`]);
    assert.ok((await p.registry.byId(kp.kid))?.revokedAt);
    assert.deepStrictEqual(p.events.all().find((e) => e.type === 'key.revoke')?.actor, CLI_ACTOR);
  });

  it('reads a PEM public key or a JWK file and refuses private keys', async () => {
    const p = await keys();
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const pem = join(dir, 'pub.pem');
    writeFileSync(pem, pair.publicKey.export({ format: 'pem', type: 'spki' }));
    const add = await p.container.resolve(AddKey);
    await add.execute('agent', 'a-1', { file: pem, kid: 'agent-key-1' });
    assert.ok(printed[0].startsWith('Key registered: kid agent-key-1, ES256'));

    const jwkFile = join(dir, 'pub.json');
    writeFileSync(jwkFile, JSON.stringify(generateKeyPair('EdDSA').publicJwk));
    await add.execute('agent', 'a-1', { file: jwkFile });

    const priv = join(dir, 'priv.pem');
    writeFileSync(priv, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }));
    await assert.rejects(add.execute('agent', 'a-1', { file: priv }), /never a private key/);
    const privJwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
    await assert.rejects(add.execute('agent', 'a-1', { jwk: JSON.stringify(privJwk) }), /invalid_key/);
  });

  it('refuses user keys, bad input and duplicates', async () => {
    const p = await keys();
    const kp = generateKeyPair('EdDSA');
    const cmd = await p.container.resolve(AddKey);
    await assert.rejects(cmd.execute('user', 'u-1', { jwk: JSON.stringify(kp.publicJwk) }), /invalid_proof/);
    await assert.rejects(cmd.execute('group', 'g', { jwk: JSON.stringify(kp.publicJwk) }), /a user, a service or an agent/);
    await assert.rejects(cmd.execute('service', 's', {}), /exactly one of --jwk or --file/);
    await assert.rejects(cmd.execute('service', 's', { jwk: '{', file: 'x' }), /exactly one/);
    await assert.rejects(cmd.execute('service', 's', { jwk: 'not json' }), /neither JSON nor a PEM/);
    await assert.rejects(cmd.execute('service', 's', { jwk: JSON.stringify(kp.publicJwk), expires: 'tomorrow' }), /ISO 8601/);
    await assert.rejects(cmd.execute('service', 's', { jwk: JSON.stringify(kp.publicJwk), kid: 'a b' }), /invalid_key/);
    await assert.rejects(cmd.execute('service', 's', { jwk: JSON.stringify(kp.publicJwk), expires: '2099-01-01T00:00:00' }), /with Z or an offset/);
    for (const expires of ['2099-01-01', '2099-02-30T00:00:00Z', '2099-01-01T00:00:00+0100']) {
      await assert.rejects(cmd.execute('service', 's', { jwk: JSON.stringify(kp.publicJwk), expires }), /with Z or an offset/, expires);
    }
    await cmd.execute('service', 's', { jwk: JSON.stringify(kp.publicJwk) });
    await assert.rejects(cmd.execute('service', 's2', { jwk: JSON.stringify(kp.publicJwk) }), /duplicate/);
  });

  it('ships only the CLI scan dir in its config', () => {
    assert.deepStrictEqual(Object.keys(authnKeysConfig.system.dirs), ['cli']);
    assert.ok(authnKeysConfig.system.dirs.cli.every((d) => d.replace(/\\/g, '/').includes('@spinajs/authn-keys/lib/')));
  });
});
