import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { WriteCaptureRequired, WriteObserver } from '@spinajs/orm';
import type { CaptureInterest, CapturedWrite, WriteStatement } from '@spinajs/orm';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { bootUow, registerUowConnection, UowClient, UowTag } from './uowFixture.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

const BUILT: string[] = [];
const ASKED: string[] = [];
const OBSERVED: string[] = [];
const CONDITIONS: string[] = [];
const STATEMENTS: WriteStatement[] = [];

const label = (write: WriteStatement): string => `${write.kind}:${write.model.name}`;

class ForTags extends WriteObserver {
  constructor() {
    super();
    BUILT.push('tags');
  }

  public interest(statement: WriteStatement): CaptureInterest | undefined {
    ASKED.push(`tags:${label(statement)}`);
    STATEMENTS.push(statement);
    return { columns: ['Name'], transactional: false };
  }

  public observe(write: CapturedWrite): Promise<void> {
    OBSERVED.push(`tags:${label(write)}:${write.rows.length}`);
    return Promise.resolve();
  }
}

class ForAll extends WriteObserver {
  constructor() {
    super();
    BUILT.push('all');
  }

  public interest(statement: WriteStatement): CaptureInterest | undefined {
    ASKED.push(`all:${label(statement)}`);
    return undefined;
  }

  public observe(): Promise<void> {
    return Promise.resolve();
  }
}

const tagWrites = (statement: WriteStatement): boolean => {
  CONDITIONS.push(label(statement));
  STATEMENTS.push(statement);
  return statement.model === UowTag;
};

describe('write observers registered for some writes (sqlite)', function () {
  this.timeout(20000);

  before(() => {
    registerUowConnection();
  });

  beforeEach(async () => {
    BUILT.length = 0;
    ASKED.length = 0;
    OBSERVED.length = 0;
    CONDITIONS.length = 0;
    STATEMENTS.length = 0;
    await bootUow();
  });

  afterEach(async () => {
    (await DI.resolve(Configuration)).set('db.WriteCapture.Required', []);
    for (const observer of [ForTags, ForAll]) DI.unregister(observer);
    DI.clearCache();
  });

  it('neither builds nor asks an observer for the writes its when rejects', async () => {
    DI.register(ForTags).as(WriteObserver, { when: tagWrites });

    const client = new UowClient({ Name: 'a' });
    await client.insert();
    await UowClient.update({ Name: 'b' }).where({ Id: client.Id });
    await UowClient.destroy(client.Id);

    expect(BUILT).to.deep.eq([]);
    expect(ASKED).to.deep.eq([]);
    expect(CONDITIONS).to.deep.eq(['insert:UowClient', 'update:UowClient', 'delete:UowClient']);
  });

  it('hands an observer the writes its when accepts', async () => {
    DI.register(ForTags).as(WriteObserver, { when: tagWrites });

    const tag = new UowTag({ Name: 'a' });
    await tag.insert();
    await UowTag.update({ Name: 'b' }).where({ Id: tag.Id });
    await UowTag.destroy(tag.Id);

    expect(BUILT).to.deep.eq(['tags']);
    expect(OBSERVED).to.deep.eq(['tags:insert:UowTag:1', 'tags:update:UowTag:1', 'tags:delete:UowTag:1']);
  });

  it('gives when the statement object interest() gets', async () => {
    DI.register(ForTags).as(WriteObserver, { when: tagWrites });

    await new UowTag({ Name: 'a' }).insert();

    expect(STATEMENTS).to.have.length(2);
    expect(STATEMENTS[0]).to.equal(STATEMENTS[1]);
  });

  it('gives when the kind of the write', async () => {
    DI.register(ForTags).as(WriteObserver, { when: (statement: WriteStatement) => statement.kind === 'delete' });

    const tag = new UowTag({ Name: 'a' });
    await tag.insert();
    await tag.destroy();

    expect(ASKED).to.deep.eq(['tags:delete:UowTag']);
  });

  it('asks an observer registered without when for every write, as before', async () => {
    DI.register(ForAll).as(WriteObserver);
    DI.register(ForTags).as(WriteObserver, { when: tagWrites });

    await new UowClient({ Name: 'a' }).insert();
    await new UowTag({ Name: 'b' }).insert();

    expect(ASKED).to.deep.eq(['all:insert:UowClient', 'all:insert:UowTag', 'tags:insert:UowTag']);
    expect(OBSERVED).to.deep.eq(['tags:insert:UowTag:1']);
  });

  it('counts an observer whose when rejects a write as not taking it, for db.WriteCapture.Required', async () => {
    DI.register(ForTags).as(WriteObserver, { when: (statement: WriteStatement) => statement.model === UowClient });
    (await DI.resolve(Configuration)).set('db.WriteCapture.Required', ['uow_tag']);

    await expect(UowTag.insert({ Name: 'a' })).to.be.rejectedWith(WriteCaptureRequired, 'no WriteObserver takes this insert');
    expect(BUILT).to.deep.eq([]);
  });
});
