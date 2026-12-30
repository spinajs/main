import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { CacheTagLog, CacheTagLog_2026_11_17_00_00_00 } from '../../src/index.js';
import { otherTransport } from '../support/app.js';
import { appendForeign } from '../support/log.js';
import { IsoWard, MYSQL, MYSQL_LATIN1, POSTGRES, isoDriver, onServer } from '../support/servers.js';

for (const server of [MYSQL, MYSQL_LATIN1, POSTGRES]) {
  onServer(server, 'cache_tag_log', () => {
    const migration = new CacheTagLog_2026_11_17_00_00_00();
    let log: CacheTagLog;

    beforeEach(async () => {
      log = DI.resolve(CacheTagLog);
      await migration.down(isoDriver());
      await migration.up(isoDriver());
    });

    const tagsAfter = async (seq: number, limit = 100): Promise<string[]> => (await log.readAfter(isoDriver(), seq, limit)).map((row) => row.tag);

    it('keeps the rows of a committed transaction, in order, and none of one that rolled back', async () => {
      await isoDriver()
        .transaction(async () => {
          await log.append(isoDriver(), ['undone'], 'here');
          throw new Error('roll back');
        })
        .catch(() => undefined);
      await isoDriver().transaction(() => log.append(isoDriver(), ['a', 'b', 'c'], 'here'));
      const [first, second, third] = await log.readAfter(isoDriver(), 0, 100);

      expect([first.tag, second.tag, third.tag]).to.deep.eq(['a', 'b', 'c']);
      expect(first.origin).to.eq('here');
      expect(first.createdAt).to.be.closeTo(Date.now(), 60_000);
      expect(await tagsAfter(first.seq, 1)).to.deep.eq(['b']);
      expect((await log.readSeqs(isoDriver(), [first.seq, third.seq, third.seq + 1])).map((row) => row.tag).sort()).to.deep.eq(['a', 'c']);
      expect(await log.lastSeqBefore(isoDriver(), Date.now())).to.eq(third.seq);
    });

    it('prunes the rows past the retention and keeps the others', async () => {
      await appendForeign(1, 'old', 0, isoDriver());
      await appendForeign(2, 'new', Date.now(), isoDriver());

      expect(await log.prune()).to.eq(1);
      expect(await tagsAfter(0)).to.deep.eq(['new']);
    });

    it('commits a write whose tag holds any character, and another process reads the tag as it was written', async () => {
      const schema = isoDriver().schema();
      await schema.dropTable('cache_orm_iso_ward').ifExists();
      await schema.createTable('cache_orm_iso_ward', (table) => {
        table.string('Name', 32).primaryKey().exact();
      });
      await DI.get(Orm)?.reloadTableInfo();
      const other = await otherTransport();
      const got: string[] = [];
      const leave = await other.listen(({ tags }) => got.push(...tags));

      try {
        await isoDriver().transaction(() => IsoWard.insert({ Name: 'łódź 東京 🏥' }));
        await other.poll();
      } finally {
        leave();
      }

      expect(await IsoWard.where('Name', 'łódź 東京 🏥')).to.have.length(1);
      expect(got).to.include('row:cache_orm_iso_ward:łódź 東京 🏥');
    });
  }, 'DbMessageTransport');
}
