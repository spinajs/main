import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Log, LogTarget } from '@spinajs/log';
import type { ICommonTargetOptions, ILogEntry } from '@spinajs/log';
import { useTestApp } from '@spinajs/testing';
import { DynamoDbTables } from '../src/index.js';
import { FakeDynamo, ValidationException } from '../src/testing/index.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@NewInstance()
@Injectable('DynamoDbTablesRecorder')
class DynamoDbTablesRecorder extends LogTarget<ICommonTargetOptions> {
  public readonly entries: ILogEntry[] = [];

  public write(entry: ILogEntry): void {
    this.entries.push(entry);
  }
}

const TABLE = { name: 'orders', key: 'OrderId', ttl: 'ExpiresAt' };
const denied = () => Object.assign(new Error('not authorized'), { name: 'AccessDeniedException' });

describe('DynamoDbTables', function () {
  this.timeout(15000);

  const app = useTestApp({
    config: { logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] } },
  });

  let fake: FakeDynamo;
  let recorder: DynamoDbTablesRecorder;

  beforeEach(() => {
    fake = new FakeDynamo(TABLE.key);
    recorder = DI.resolve(Log, ['dynamodb']).addTarget({ name: 'Recorder', type: 'DynamoDbTablesRecorder' }, { level: 'trace' }) as DynamoDbTablesRecorder;
  });

  const ensure = async () => (await app().resolve(DynamoDbTables)).ensure(fake, TABLE);
  const commands = () => fake.sent.map((s) => s.command);
  const messages = () => recorder.entries.map((e) => e.Variables.message);

  /** The table is CREATING until DescribeTable was asked `looks` times. */
  function activeAfter(looks: number): void {
    fake.tableStatus = 'CREATING';
    let seen = 0;
    fake.around = (command, _input, run) => {
      if (command === 'DescribeTableCommand' && ++seen > looks) {
        fake.tableStatus = 'ACTIVE';
      }
      return run();
    };
  }

  it('creates a missing table with a string hash key and on-demand billing, and turns on its TTL', async () => {
    await ensure();

    expect(fake.sent.find((s) => s.command === 'CreateTableCommand')?.input).to.deep.equal({
      TableName: 'orders',
      AttributeDefinitions: [{ AttributeName: 'OrderId', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'OrderId', KeyType: 'HASH' }],
      BillingMode: 'PAY_PER_REQUEST',
    });
    expect(fake.ttlAttribute).to.equal('ExpiresAt');
    expect(messages()).to.deep.equal([]);
  });

  it('leaves a table that is ready alone', async () => {
    fake.tableExists = true;
    fake.ttlAttribute = 'ExpiresAt';

    await ensure();

    expect(commands()).to.deep.equal(['DescribeTableCommand', 'DescribeTimeToLiveCommand']);
  });

  it('two processes that start at once on a missing table both succeed', async () => {
    await Promise.all([ensure(), ensure()]);

    expect(commands().filter((c) => c === 'CreateTableCommand'), 'both found no table').to.have.length(2);
    expect(fake.ttlAttribute).to.equal('ExpiresAt');
  });

  it('waits for a table another process is still creating before it sets the TTL', async () => {
    fake.tableExists = true;
    activeAfter(2);

    await ensure();

    expect(commands()).to.deep.equal(['DescribeTableCommand', 'DescribeTableCommand', 'DescribeTableCommand', 'DescribeTimeToLiveCommand', 'UpdateTimeToLiveCommand']);
    expect(fake.ttlAttribute).to.equal('ExpiresAt');
  });

  it('waits for the table it created itself', async () => {
    activeAfter(2);

    await ensure();

    expect(commands().slice(0, 4)).to.deep.equal(['DescribeTableCommand', 'CreateTableCommand', 'DescribeTableCommand', 'DescribeTableCommand']);
    expect(fake.ttlAttribute).to.equal('ExpiresAt');
  });

  it('does not wait for a table that is being changed, because it serves requests', async () => {
    fake.tableExists = true;
    fake.tableStatus = 'UPDATING';
    fake.ttlAttribute = 'ExpiresAt';

    await ensure();

    expect(commands()).to.deep.equal(['DescribeTableCommand', 'DescribeTimeToLiveCommand']);
  });

  it('accepts a TTL that another process enabled first', async () => {
    fake.tableExists = true;
    fake.around = (command, _input, run) => {
      if (command === 'UpdateTimeToLiveCommand') {
        fake.ttlAttribute = 'ExpiresAt';
      }
      return run();
    };

    await ensure();

    expect(commands()).to.include('UpdateTimeToLiveCommand');
    expect(messages()).to.deep.equal([]);
  });

  it('leaves a TTL that is still being enabled alone', async () => {
    fake.tableExists = true;
    fake.around = (command, _input, run) => (command === 'DescribeTimeToLiveCommand' ? Promise.resolve({ TimeToLiveDescription: { TimeToLiveStatus: 'ENABLING', AttributeName: 'ExpiresAt' } }) : run());

    await ensure();

    expect(commands()).to.deep.equal(['DescribeTableCommand', 'DescribeTimeToLiveCommand']);
    expect(messages()).to.deep.equal([]);
  });

  it('fails when the TTL is refused as invalid for another reason than being enabled already', async () => {
    fake.around = (command, _input, run) => (command === 'UpdateTimeToLiveCommand' ? Promise.reject(new ValidationException('Time to live has been modified multiple times within a fixed interval')) : run());

    await expect(ensure()).to.be.rejectedWith('modified multiple times');
  });

  it('warns about a TTL on another attribute and keeps it', async () => {
    fake.tableExists = true;
    fake.ttlAttribute = 'Other';

    await ensure();

    expect(fake.ttlAttribute).to.equal('Other');
    expect(messages()).to.have.length(1);
    expect(messages()[0]).to.contain('Table orders expires items by Other, not ExpiresAt');
  });

  it('warns when the role may not read the TTL setting and changes nothing', async () => {
    fake.tableExists = true;
    fake.around = (command, _input, run) => (command === 'DescribeTimeToLiveCommand' ? Promise.reject(denied()) : run());

    await ensure();

    expect(commands()).to.not.include('UpdateTimeToLiveCommand');
    expect(messages()).to.have.length(1);
    expect(messages()[0]).to.contain('Cannot read the TTL setting of table orders');
  });

  for (const command of ['DescribeTableCommand', 'CreateTableCommand', 'UpdateTimeToLiveCommand']) {
    it(`fails when ${command} is refused`, async () => {
      fake.around = (name, _input, run) => (name === command ? Promise.reject(denied()) : run());

      await expect(ensure()).to.be.rejected.and.eventually.have.property('name', 'AccessDeniedException');
    });
  }
});
