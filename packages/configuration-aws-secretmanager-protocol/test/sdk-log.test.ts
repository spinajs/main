import { expect } from 'chai';
import sinon from 'sinon';
import { inspect } from 'util';
import { InternalLogger } from '@spinajs/internal-logger';

import { AwsParameterStoreVarProtocol, AwsSecretsManagerVarProtocol } from '../src/index.js';

const VALUE = 'made-up-value';
const LEVELS = ['trace', 'debug', 'info', 'success', 'warn', 'error', 'fatal', 'security'] as const;

/** SDK client options that answer every request with `body`; the real middleware stack of the client runs, its logger included. */
function answering(body: unknown, statusCode = 200) {
  return {
    region: 'eu-central-1',
    credentials: { accessKeyId: 'unit', secretAccessKey: 'unit' },
    maxAttempts: 1,
    requestHandler: {
      handle: () => Promise.resolve({ response: { statusCode, headers: { 'content-type': 'application/x-amz-json-1.1' }, body: Buffer.from(JSON.stringify(body)) } }),
    },
  };
}

describe('AWS SDK log entries', () => {
  let stubs: sinon.SinonStub[];

  const logged = () => inspect(stubs.flatMap((s) => s.args as unknown[]), { depth: Infinity, maxArrayLength: null });

  beforeEach(() => {
    stubs = LEVELS.map((level) => sinon.stub(InternalLogger, level));
  });

  afterEach(() => {
    sinon.restore();
  });

  it('do not hold the values of a parameter hierarchy', async () => {
    const parameterStore = answering({ Parameters: [{ Name: '/app/db/password', Type: 'SecureString', Value: VALUE }] });

    expect(await new AwsParameterStoreVarProtocol().getVar('app/*', { aws: { parameterStore } })).to.deep.equal({ db: { password: VALUE } });

    expect(logged()).to.include('GetParametersByPathCommand').and.to.include("Path: '/app'");
    expect(logged()).to.not.include(VALUE);
  });

  it('do not hold the value of one parameter', async () => {
    const parameterStore = answering({ Parameter: { Name: '/app/key', Type: 'SecureString', Value: VALUE } });

    expect(await new AwsParameterStoreVarProtocol().getVar('/app/key', { aws: { parameterStore } })).to.equal(VALUE);

    expect(logged()).to.include('GetParameterCommand');
    expect(logged()).to.not.include(VALUE);
  });

  it('do not hold the value of a secret', async () => {
    for (const answer of [{ SecretString: VALUE }, { SecretBinary: Buffer.from(VALUE).toString('base64') }]) {
      expect(await new AwsSecretsManagerVarProtocol().getVar('app/key', { aws: { secretsManager: answering(answer) } })).to.be.oneOf([VALUE, Buffer.from(VALUE).toString('base64')]);
    }

    expect(logged()).to.include('GetSecretValueCommand');
    expect(logged()).to.not.include(VALUE);
    expect(logged()).to.not.include(inspect(Buffer.from(VALUE)).slice(8, -1));
  });

  it('name the command of a failed request', async () => {
    const parameterStore = answering({ __type: 'ParameterNotFound', message: 'missing' }, 400);

    expect(await new AwsParameterStoreVarProtocol().getVar('/app/key?default=local', { aws: { parameterStore } })).to.equal('local');

    expect(logged()).to.include('GetParameterCommand').and.to.include('ParameterNotFound');
  });
});
