import 'mocha';
import { expect } from 'chai';

import { DI } from '@spinajs/di';

import { MySqlOrmDriver } from '../src/index.js';

describe('mysql insert', function () {
  this.timeout(15000);

  let driver: MySqlOrmDriver;

  beforeEach(async () => {
    driver = await DI.resolve(MySqlOrmDriver, [{ Name: 'mysql-insert-test', Driver: 'orm-driver-mysql' } as any]);
  });

  afterEach(() => {
    DI.clearCache();
  });

  const insert = () => driver.insert().into('campaign_status').values({ CampaignId: 1, Status: 3 });

  it('compiles orReplace to REPLACE INTO', () => {
    const result = insert().orReplace().toDB();

    expect(result.expression).to.eq('REPLACE INTO `campaign_status` (`CampaignId`,`Status`) VALUES (?,?)');
    expect(result.bindings).to.deep.eq([1, 3]);
  });

  it('compiles orIgnore to INSERT IGNORE', () => {
    expect(insert().orIgnore().toDB().expression).to.eq('INSERT IGNORE INTO `campaign_status` (`CampaignId`,`Status`) VALUES (?,?)');
  });

  it('keeps a plain insert plain', () => {
    expect(insert().toDB().expression).to.eq('INSERT INTO `campaign_status` (`CampaignId`,`Status`) VALUES (?,?)');
  });

  const upsert = (update: string[], conflict?: string) => {
    const query = driver.insert().into('campaign_status').values({ Status: 3, CampaignId: 1 });
    query.onDuplicate(conflict).update(update);
    return query.toDB();
  };

  it('keeps an upsert with an update list as before', () => {
    const result = upsert(['Status'], 'CampaignId');

    expect(result.expression).to.eq('INSERT INTO `campaign_status` (`Status`,`CampaignId`) VALUES (?,?) ON DUPLICATE KEY UPDATE `Status` = VALUES(`Status`)');
    expect(result.bindings).to.deep.eq([3, 1]);
  });

  // INSERT IGNORE would also turn every other error of the row into a warning
  it('compiles an upsert with an empty update list as a plain INSERT that sets its conflict column to itself', () => {
    const result = upsert([], 'CampaignId');

    expect(result.expression).to.eq('INSERT INTO `campaign_status` (`Status`,`CampaignId`) VALUES (?,?) ON DUPLICATE KEY UPDATE `CampaignId` = `CampaignId`');
    expect(result.bindings).to.deep.eq([3, 1]);
  });

  it('without a conflict column, sets the first inserted column to itself', () => {
    expect(upsert([]).expression).to.eq('INSERT INTO `campaign_status` (`Status`,`CampaignId`) VALUES (?,?) ON DUPLICATE KEY UPDATE `Status` = `Status`');
  });

  it('writes into the database given to into()', () => {
    const result = driver.insert().into('campaign_status', 'archive').values({ CampaignId: 1, Status: 3 }).toDB();

    expect(result.expression).to.eq('INSERT INTO `archive`.`campaign_status` (`CampaignId`,`Status`) VALUES (?,?)');
  });
});
