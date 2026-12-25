import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { inspect } from 'util';
import { InternalLogger } from '@spinajs/internal-logger';
import { SSMClient } from '@aws-sdk/client-ssm';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { AwsParameterStoreVarProtocol, AwsSecretsManagerVarProtocol } from '../src/index.js';

const rejection = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => (e as Error).message,
  );

describe('the fallback of a fetched value', () => {
  beforeEach(() => {
    sinon.stub(SecretsManagerClient.prototype, 'send').callsFake((command: unknown) => {
      const { SecretId } = (command as { input: { SecretId: string } }).input;
      return Promise.resolve({ SecretString: SecretId === 'json' ? '{"a":1}' : 'not json' });
    });
    sinon.stub(SSMClient.prototype, 'send').callsFake((command: unknown) => {
      const { Name } = (command as { input: { Name?: string } }).input;
      return Name ? Promise.resolve({ Parameter: { Value: Name === 'json' ? '{"a":1}' : 'not json' } }) : Promise.reject(new Error('AccessDenied'));
    });
  });

  afterEach(() => {
    sinon.restore();
  });

  for (const Protocol of [AwsSecretsManagerVarProtocol, AwsParameterStoreVarProtocol]) {
    it(`${Protocol.name}: ?default= and ?optional= apply to a value that is not JSON`, async () => {
      expect(await new Protocol().getVar('text?default=d#a', {})).to.equal('d');
      expect(await new Protocol().getVar('text?optional=true#a', {})).to.equal('');
      expect(await rejection(new Protocol().getVar('text#a', {}))).to.contain('not valid JSON');
    });

    it(`${Protocol.name}: a value that is not JSON is not logged`, async () => {
      const warn = sinon.stub(InternalLogger, 'warn');
      await new Protocol().getVar('text?default=d#a', {});
      expect(warn.calledOnce).to.equal(true);
      expect(inspect(warn.args)).to.not.include('not json');
    });

    it(`${Protocol.name}: a missing JSON key is an empty string, whatever the default`, async () => {
      expect(await new Protocol().getVar('json?default=d#b', {})).to.equal('');
      expect(await new Protocol().getVar('json#a', {})).to.equal(1);
    });
  }

  it('applies to a parameter tree that cannot be read', async () => {
    expect(await new AwsParameterStoreVarProtocol().getVar('/prod/app/*?optional=true', {})).to.equal('');
    expect(await rejection(new AwsParameterStoreVarProtocol().getVar('/prod/app/*', {}))).to.equal('AccessDenied');
  });
});
