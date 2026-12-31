import 'mocha';
import { expect } from 'chai';
import sinon from 'sinon';
import { CreateBucketCommand, HeadBucketCommand, S3Client, S3ServiceException } from '@aws-sdk/client-s3';
import { checkOptions, ConfigVar, InvalidConfiguration, OptionsSchema } from '@spinajs/configuration';
import { DI, IContainer, Injectable, NewInstance, PerInstanceCheck, ResolveException } from '@spinajs/di';
import { IOFail } from '@spinajs/exceptions';
import { InternalLogger } from '@spinajs/internal-logger';

import { CloudFrontSigner, fsS3, IS3Config } from './../src/index.js';
import { newProvider, quiet } from './backends.js';
import { TEST_RSA_PRIVATE_KEY } from './common.js';

type Entry = Record<string, unknown>;

const SECRET = 'hunter2-secret';
const CLOUDFRONT = { service: 'CloudFrontUrlSigner', domain: 'https://cdn.example', publicKeyId: 'K2TEST', privateKey: TEST_RSA_PRIVATE_KEY };

const entry = (options: Entry = {}): Entry => ({ service: 'fsS3', name: 'media', bucket: 'acme-media', ...options });

function refusal(action: () => unknown): InvalidConfiguration {
  try {
    action();
  } catch (err) {
    expect(err).to.be.instanceOf(InvalidConfiguration);
    return err as InvalidConfiguration;
  }
  throw new Error('expected a refusal');
}

@Injectable('fs')
@PerInstanceCheck()
@OptionsSchema({ type: 'object', required: ['aws'], properties: { aws: { type: 'object' }, createBucketIfNotExists: { type: 'boolean', default: false } } })
class fsS3Account extends fsS3 {}

@Injectable()
@NewInstance()
class UncheckedSigner {
  constructor(public options: Entry) {}
}

function offline(options: Partial<IS3Config>): fsS3 {
  const s3 = newProvider(options);
  Object.defineProperty(s3, 'Logger', { value: quiet });
  Object.defineProperty(s3, 'AwsConfig', { value: { region: 'us-east-1', credentials: { accessKeyId: 'a', secretAccessKey: 'b' } } });
  return s3;
}

@Injectable()
@NewInstance()
@OptionsSchema({ type: 'object', required: ['cdnUrl'], properties: { cdnUrl: { type: 'string' }, ttl: { type: 'integer', default: 60 }, bucket: {}, s3Client: {} } })
class CdnSigner {
  constructor(public options: Entry) {}
}

describe('fsS3 options schema', () => {
  let warn: sinon.SinonStub;

  beforeEach(() => {
    warn = sinon.stub(InternalLogger, 'warn');
  });

  afterEach(() => {
    sinon.restore();
  });

  it('fills the defaults and leaves the entry as it was', () => {
    const given = entry();
    expect(checkOptions(fsS3, given)).to.deep.equal(entry({ createBucketIfNotExists: true, conditionalDelete: true }));
    expect(given).to.deep.equal(entry());
  });

  it('requires a bucket', () => {
    for (const bucket of [undefined, null, '']) {
      expect(refusal(() => checkOptions(fsS3, entry({ bucket }), 'fs.providers.0')).violations.map((v) => v.path)).to.deep.equal(['fs.providers.0.bucket']);
    }
  });

  it('requires the service of a signer', () => {
    const { message } = refusal(() => checkOptions(fsS3, entry({ signer: { privateKey: SECRET } }), 'fs.providers.0'));
    expect(message).to.include('fs.providers.0.signer.service');
    expect(message).to.not.include(SECRET);
    expect(refusal(() => checkOptions(fsS3, entry({ signer: 'S3UrlSigner' }), 'fs.providers.0')).message).to.include('fs.providers.0.signer must be object');
  });

  it('reads booleans given as text and as a variable', () => {
    const checked = checkOptions(fsS3, entry({ createBucketIfNotExists: 'false', conditionalDelete: new ConfigVar(() => 'false') }));
    expect(checked).to.include({ createBucketIfNotExists: false, conditionalDelete: false });
    expect(refusal(() => checkOptions(fsS3, entry({ conditionalDelete: 'no' }), 'p')).message).to.include('p.conditionalDelete must be boolean');
  });

  it('declares every key the docs and fsService name', () => {
    for (const options of [{ createBucketIfNotExists: false }, { conditionalDelete: false }, { provider: 'local' }, { signer: { service: 'S3UrlSigner' } }, { signer: CLOUDFRONT }, { signer: { service: 'PublicCdnSigner', cdnUrl: 'https://cdn.acme.com' } }]) {
      checkOptions(fsS3, entry(options));
    }
    sinon.assert.notCalled(warn);

    checkOptions(fsS3, entry({ buckett: 'x' }));
    sinon.assert.calledOnceWithMatch(warn, { path: 'fsS3.buckett', suggestion: 'bucket' });
  });

  it('lets a subclass add its options and change a default', () => {
    const credentials = () => Promise.resolve({ accessKeyId: 'a', secretAccessKey: SECRET });
    const checked = checkOptions(fsS3Account, entry({ aws: { region: 'eu-west-1', credentials } }));
    expect(checked).to.include({ createBucketIfNotExists: false, conditionalDelete: true });
    expect(checked.aws).to.have.property('credentials', credentials);
    sinon.assert.notCalled(warn);

    expect(refusal(() => checkOptions(fsS3Account, entry({ bucket: undefined }), 'p')).violations.map((v) => v.path)).to.have.members(['p.bucket', 'p.aws']);
  });

  describe('missing bucket', () => {
    const boot = async (options: Partial<IS3Config>): Promise<boolean> => {
      const send = sinon.stub(S3Client.prototype, 'send').resolves();
      send.withArgs(sinon.match.instanceOf(HeadBucketCommand)).rejects(Object.assign(new Error('missing'), { name: 'NotFound' }));
      const s3 = offline({ name: 'media', bucket: 'acme-media', ...options });
      try {
        await s3.resolve();
      } finally {
        await s3.dispose();
      }
      return send.getCalls().some((c) => (c.args as unknown[])[0] instanceof CreateBucketCommand);
    };

    it('is created by default', async () => {
      expect(await boot({})).to.equal(true);
    });

    it('stops the boot with createBucketIfNotExists: false', async () => {
      await expect(boot({ createBucketIfNotExists: false })).to.be.rejectedWith(IOFail, 'does not exist');
    });

    /** Boots two providers that both find the bucket missing; S3 refuses the second CreateBucket with `code` and shows the bucket only at the fourth look. */
    const bootTwo = async (code: string): Promise<void> => {
      const send = sinon.stub(S3Client.prototype, 'send');
      const looks = send.withArgs(sinon.match.instanceOf(HeadBucketCommand)).resolves();
      for (const look of [0, 1, 2]) looks.onCall(look).rejects(Object.assign(new Error('missing'), { name: 'NotFound' }));
      const creations = send.withArgs(sinon.match.instanceOf(CreateBucketCommand)).resolves();
      creations.onCall(1).rejects(new S3ServiceException({ name: code, message: code, $fault: 'client', $metadata: { httpStatusCode: 409 } }));
      const instances = [offline({ name: 'media', bucket: 'acme-media', createBucketIfNotExists: true }), offline({ name: 'media', bucket: 'acme-media', createBucketIfNotExists: true })];
      try {
        await Promise.all(instances.map((s3) => s3.resolve()));
      } finally {
        await Promise.all(instances.map((s3) => s3.dispose()));
      }
      expect(creations.callCount).to.equal(2);
    };

    for (const code of ['BucketAlreadyOwnedByYou', 'OperationAborted']) {
      it(`starts both instances that create it at the same time (${code})`, async () => {
        await bootTwo(code);
      });
    }

    it('stops the boot with the bucket and the answer of S3 when the bucket never appears', async () => {
      const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const send = sinon.stub(S3Client.prototype, 'send').rejects(Object.assign(new Error('missing'), { name: 'NotFound' }));
      send.withArgs(sinon.match.instanceOf(CreateBucketCommand)).rejects(new S3ServiceException({ name: 'OperationAborted', $fault: 'client', $metadata: { httpStatusCode: 409 } }));
      const s3 = offline({ name: 'media', bucket: 'acme-media', createBucketIfNotExists: true });

      let failure: unknown;
      const booted = s3.resolve().catch((err: unknown) => {
        failure = err;
      });
      for (let second = 0; second < 90 && failure === undefined; second++) await clock.tickAsync(1000);
      await booted;
      await s3.dispose();

      expect(failure).to.be.instanceOf(IOFail);
      expect((failure as IOFail).message).to.equal("Bucket 'acme-media' did not become available within 60 s after S3 refused to create it (OperationAborted)");
      expect((failure as IOFail).inner).to.be.instanceOf(Error).with.property('name', 'TimeoutError');
    });

    it('stops the boot when another account owns the name', async () => {
      await expect(bootTwo('BucketAlreadyExists')).to.be.rejectedWith(S3ServiceException, 'BucketAlreadyExists');
    });
  });

  describe('signer', () => {
    beforeEach(() => {
      sinon.stub(S3Client.prototype, 'send').resolves();
    });

    const boot = async (signer: Entry): Promise<unknown> => {
      const s3 = offline({ name: 'media', bucket: 'acme-media', signer: signer as IS3Config['signer'] });
      try {
        await s3.resolve();
        return Reflect.get(s3, 'Signer');
      } finally {
        await s3.dispose();
      }
    };

    it('boots with the shipped signers without a warning', async () => {
      expect(await boot(CLOUDFRONT)).to.be.instanceOf(CloudFrontSigner);
      const key = Buffer.from(TEST_RSA_PRIVATE_KEY);
      const signer = await boot({ ...CLOUDFRONT, privateKey: key });
      expect(await (signer as CloudFrontSigner).sign('a.txt')).to.include('Key-Pair-Id=K2TEST');
      await boot({ service: 'S3UrlSigner' });
      sinon.assert.notCalled(warn);
    });

    it('refuses a CloudFront signer without its keys', async () => {
      for (const key of ['domain', 'publicKeyId', 'privateKey']) {
        for (const value of [undefined, null, '']) {
          const error = await boot({ ...CLOUDFRONT, privateKey: SECRET, [key]: value }).then(
            () => expect.fail(`${key} was accepted`),
            (err: unknown) => err as InvalidConfiguration,
          );
          expect(error).to.be.instanceOf(InvalidConfiguration);
          expect(error.message).to.include(`fs.providers.media.signer.${key}`);
          expect(error.message).to.include('class CloudFrontSigner');
          expect(error.message).to.not.include(SECRET);
        }
      }
    });

    it('checks the class registered over CloudFrontSigner', async () => {
      const snapshot = DI.RootContainer.snapshot();
      try {
        DI.register(CdnSigner).as('CloudFrontSigner');
        const signer = await boot({ service: 'CloudFrontUrlSigner', cdnUrl: 'https://cdn.acme.com' });
        expect(signer).to.be.instanceOf(CdnSigner);
        expect((signer as CdnSigner).options).to.include({ cdnUrl: 'https://cdn.acme.com', ttl: 60 });
        await expect(boot({ service: 'CloudFrontUrlSigner' })).to.be.rejectedWith(InvalidConfiguration, 'fs.providers.media.signer.cdnUrl');
      } finally {
        await DI.RootContainer.restore(snapshot);
      }
    });

    it('takes a signer from a factory', async () => {
      const snapshot = DI.RootContainer.snapshot();
      try {
        DI.register((_container: IContainer, options: Entry) => new UncheckedSigner(options)).as('FactorySigner');
        expect(await boot({ service: 'FactorySigner' })).to.be.instanceOf(UncheckedSigner);
      } finally {
        await DI.RootContainer.restore(snapshot);
      }
    });

    it('stops the boot when nothing is registered under the service', async () => {
      await expect(boot({ service: 'NoSuchSigner', privateKey: SECRET })).to.be.rejectedWith(ResolveException, 'Signer NoSuchSigner of fs provider media is not registered');
    });

    it('checks the class registered last under the name', async () => {
      const snapshot = DI.RootContainer.snapshot();
      try {
        DI.register(UncheckedSigner).as('CloudFrontUrlSigner');
        const signer = (await boot({ service: 'CloudFrontUrlSigner', cdnUrl: 'https://cdn.acme.com' })) as UncheckedSigner;
        expect(signer.options).to.include({ cdnUrl: 'https://cdn.acme.com', bucket: 'acme-media' });
      } finally {
        await DI.RootContainer.restore(snapshot);
      }
    });
  });
});
