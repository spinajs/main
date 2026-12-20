import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { AuditConfigError, audit } from '@spinajs/audit';
import { Connection, Migration, Model, ModelBase, OrmMigration, Primary } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { Auditable, AuditTrailTableMigration, auditOf, auditSubjectId, auditSubjectType, registerAuditable } from '../src/index.js';
import type { AuditableModel, AuditableRow } from '../src/index.js';
import { TestDb } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

@Connection('sqlite')
@Model('audit_invoice')
@Auditable()
class AuditInvoice extends ModelBase<AuditInvoice> {
  declare static audit: AuditableModel['audit'];
  declare audit: AuditableRow['audit'];

  @Primary()
  public id: string;

  public status: string;
}

@Migration('sqlite')
export class AuditInvoiceTable_2026_11_16_00_00_01 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('audit_invoice', (table) => {
      table.string('id', 64).primaryKey();
      table.string('status', 32);
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('audit_invoice').ifExists();
  }
}

class NoTable extends ModelBase {}

// A model on a connection other than its trails': transactional events land beside it, confirmed ones on the trail's connection.
@Connection('books')
@Model('audit_book')
@Auditable()
class AuditBook extends ModelBase<AuditBook> {
  declare static audit: AuditableModel['audit'];
  declare audit: AuditableRow['audit'];

  @Primary()
  public id: string;
}

@Migration('books')
export class AuditBookTable_2026_11_16_00_00_02 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('audit_book', (table) => {
      table.string('id', 64).primaryKey();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('audit_book').ifExists();
  }
}

class ReadsTable extends AuditTrailTableMigration {
  protected override table(): string {
    return 'audit_reads';
  }
}

const BOOKS = { Driver: 'orm-driver-sqlite', Name: 'books', Filename: ':memory:' };
const at = (second: number): Date => new Date(Date.UTC(2026, 10, 16, 10, 0, second));

describe('Model.audit() and row.audit()', function () {
  this.timeout(60000);
  let db: TestDb;

  before(async () => {
    db = await TestDb.open({ trails: { reads: { table: 'audit_reads', onFailure: 'reject' }, acts: { table: 'audit_acts', onFailure: 'reject' }, lost: { table: 'audit_lost', connection: 'nowhere' } } }, { connections: [BOOKS] });
    await db.migrate('sqlite', 'audit_reads');
    await db.migrate('sqlite', 'audit_acts');
    const books = db.driver('books');
    await new ReadsTable().up(books);
    await AuditBook.insert({ id: 'b1' });
    const book = { type: 'audit_book', id: 'b1' };
    await audit().record(
      [
        { kind: 'read', action: 'first', subject: book, at: at(1) },
        { kind: 'read', action: 'third', subject: book, at: at(3) },
      ],
      { trail: 'reads', mode: 'confirmed' },
    );
    await books.transaction(() => audit().record({ kind: 'data', action: 'second', subject: book, at: at(2) }, { trail: 'reads', mode: 'transactional', transaction: books }));
    await audit().record({ kind: 'action', action: 'acted', subject: book }, { trail: 'acts', mode: 'confirmed' });
    await AuditInvoice.insert({ id: 'i1', status: 'draft' });
    const about = (id: string) => ({ type: 'audit_invoice', id });
    await audit().record(
      [
        { kind: 'action', action: 'invoice.export', subject: about('i1') },
        { kind: 'action', action: 'invoice.export', subject: about('i2') },
        { kind: 'custom', action: 'unrelated' },
      ],
      { mode: 'confirmed' },
    );
    await audit().record({ kind: 'read', action: 'audit_invoice.read', subject: about('i1') }, { trail: 'reads' });
  });

  after(async () => {
    await db?.close();
  });

  it('lists what happened to one row and to the rows of a model, per trail', async () => {
    expect(auditSubjectType(AuditInvoice)).to.eq('audit_invoice');
    expect((await AuditInvoice.audit().of('i1')).map((e) => e.action)).to.deep.eq(['invoice.export']);
    expect((await AuditInvoice.audit('reads').of('i1')).map((e) => e.kind)).to.deep.eq(['read']);

    const all = await AuditInvoice.audit().since(0);
    expect(all.map((e) => e.subject?.id)).to.deep.eq(['i1', 'i2']);
    expect((await AuditInvoice.audit().since(all[0].seq, { limit: 1 })).map((e) => e.subject?.id)).to.deep.eq(['i2']);
  });

  it('lists what happened to a loaded row', async () => {
    const row = await AuditInvoice.get('i1');
    expect((await row.audit().entries()).map((e) => e.action)).to.deep.eq(['invoice.export']);
    expect((await row.audit('reads').entries({ kinds: ['read'] })).map((e) => e.action)).to.deep.eq(['audit_invoice.read']);
  });

  it("reads a model on another connection there and on the trail's connection, merged by time", async () => {
    const actions = (events: readonly { readonly action: string }[]): string[] => events.map((e) => e.action);
    expect(actions(await AuditBook.audit('reads').of('b1'))).to.deep.eq(['first', 'second', 'third']);
    expect(actions(await AuditBook.audit('reads').of('b1', { limit: 2 }))).to.deep.eq(['first', 'second']);
    expect(actions(await AuditBook.audit('reads').of('b1', { order: 'desc', limit: 2 }))).to.deep.eq(['third', 'second']);
    expect(actions(await (await AuditBook.get('b1')).audit('reads').entries())).to.deep.eq(['first', 'second', 'third']);
    expect(actions(await AuditBook.audit('reads').since(0))).to.deep.eq(['first', 'second', 'third']);

    // An explicit source reads that one connection, and pages it by seq.
    expect(actions(await AuditBook.audit('reads').of('b1', { source: 'books' }))).to.deep.eq(['second']);
    expect(actions(await AuditBook.audit('reads').since(1, { source: 'sqlite' }))).to.deep.eq(['third']);
    await expect(AuditBook.audit('reads').since(1)).to.be.rejectedWith(AuditConfigError, 'audit: afterSeq is a position on one connection, and Model.audit().since reads trail "reads" on "books" and "sqlite"; pass query.source to page one of them');

    await expect(AuditBook.audit('reads').of('b1', { order: 'desc', beforeSeq: 2 })).to.be.rejectedWith(AuditConfigError, 'audit: beforeSeq is a position on one connection, and Model.audit().of reads trail "reads" on "books" and "sqlite"; pass query.source to page one of them');
    expect(actions(await AuditBook.audit('reads').of('b1', { order: 'desc', beforeSeq: 2, source: 'sqlite' }))).to.deep.eq(['first']);

    // books has no audit_acts: it contributes nothing instead of failing.
    expect(actions(await AuditBook.audit('acts').of('b1'))).to.deep.eq(['acted']);
  });

  it('cuts the merge by time, and does not hide a connection it cannot reach', async () => {
    // Written last, so last by seq on its connection, but the earliest event.
    await audit().record({ kind: 'read', action: 'zeroth', subject: { type: 'audit_book', id: 'b1' }, at: at(0) }, { trail: 'reads', mode: 'confirmed' });
    expect((await AuditBook.audit('reads').of('b1', { limit: 2 })).map((e) => e.action)).to.deep.eq(['zeroth', 'first']);
    await expect(AuditBook.audit('lost').of('b1')).to.be.rejectedWith(AuditConfigError, 'audit: no ORM connection "nowhere"');
  });

  it('writes every kind of key as one subject id', () => {
    expect(['i1', 42, 9007199254740993n].map(auditSubjectId)).to.deep.eq(['i1', '42', '9007199254740993']);
    expect(auditSubjectId(Buffer.from([0xab, 0x01]))).to.eq('ab01');
    expect(auditSubjectId(new Uint8Array([0, 255]))).to.eq('00ff');
    expect(auditSubjectId(['a:b', 7, '10%'])).to.eq('a%3Ab:7:10%25');
    expect([null, undefined, [], [1, null], [1, undefined], { id: 1 }, Number.NaN, true].map(auditSubjectId)).to.deep.eq(Array(8).fill(undefined));

    const parts = ['x:%3A', '%', '', '12'];
    const back = (auditSubjectId(parts) ?? '').split(':').map((p) => p.replace(/%3A/g, ':').replace(/%25/g, '%'));
    expect(back).to.deep.eq(parts);
  });

  it('reads a row with a composite or binary key through the same subject id', async () => {
    const keyed = (key: unknown): AuditInvoice => Object.defineProperty(new AuditInvoice(), 'PrimaryKeyValue', { value: key });
    const composite = ['o:1', 2];
    const binary = Buffer.from([0xca, 0xfe]);
    await audit().record(
      [
        { kind: 'action', action: 'line.cut', subject: { type: 'audit_invoice', id: auditSubjectId(composite) ?? '' } },
        { kind: 'action', action: 'blob.read', subject: { type: 'audit_invoice', id: auditSubjectId(binary) ?? '' } },
      ],
      { trail: 'acts', mode: 'confirmed' },
    );
    expect((await keyed(composite).audit('acts').entries()).map((e) => [e.action, e.subject?.id])).to.deep.eq([['line.cut', 'o%3A1:2']]);
    expect((await keyed(binary).audit('acts').entries()).map((e) => e.subject?.id)).to.deep.eq(['cafe']);

    expect(() => keyed([1, null]).audit()).to.throw(AuditConfigError, 'audit: this AuditInvoice has no single primary key value yet');
    expect(() => keyed({ id: 1 }).audit()).to.throw(AuditConfigError, 'audit: the primary key of this AuditInvoice cannot be written as an audit subject id; a key part must be a string, number, bigint, Buffer or typed array');
  });

  it('refuses a row that was never saved, a class without a table and an unknown trail', () => {
    expect(() => new AuditInvoice().audit()).to.throw(AuditConfigError, 'audit: this AuditInvoice has no single primary key value yet, so no event can be about it; save it first');
    expect(() => auditOf(NoTable)).to.throw(AuditConfigError, 'audit: NoTable is not an ORM model with a table');
    expect(() => AuditInvoice.audit('nope')).to.throw(AuditConfigError, 'audit: no trail named "nope"');
  });

  it('answers any model through auditOf, marked or not, with the same events', async () => {
    expect(await auditOf(AuditInvoice).of('i1')).to.deep.eq(await AuditInvoice.audit().of('i1'));
    expect(await auditOf(await AuditInvoice.get('i1'), 'reads').entries()).to.deep.eq(await AuditInvoice.audit('reads').of('i1'));
  });

  it('leaves a model without the mark without the member, in its type too', () => {
    expect('audit' in NoTable).to.eq(false);
    expect('audit' in ModelBase.prototype).to.eq(false);
    // @ts-expect-error a model that is not marked has no audit() in its type
    void NoTable.audit;
  });

  it('refuses the mark on a class that does not declare the members', () => {
    // @ts-expect-error @Auditable() needs the row interface (or a declare line) and `declare static audit`
    @Auditable()
    class Undeclared extends ModelBase<Undeclared> {}
    expect(Undeclared).to.be.a('function');
  });

  it('gives a subclass of a marked model the members, reading its own table', async () => {
    @Model('audit_credit')
    class Credit extends AuditInvoice {}
    expect(Credit.audit).to.eq(AuditInvoice.audit);
    expect('audit' in Credit.prototype).to.eq(true);
    expect((await AuditInvoice.audit().since(0)).map((e) => e.subject?.id)).to.deep.eq(['i1', 'i2']);
    expect(await Credit.audit().since(0)).to.deep.eq([]);
  });

  it('gives the concrete subclasses of a marked abstract base and their rows the members, each reading its own table', async () => {
    @Auditable()
    abstract class Shared<M> extends ModelBase<M> implements AuditableRow {
      declare static audit: AuditableModel['audit'];
      declare audit: AuditableRow['audit'];

      @Primary()
      public id: string;
    }
    @Connection('sqlite')
    @Model('audit_tenant_note')
    class Note extends Shared<Note> {}
    await audit().record({ kind: 'action', action: 'note.read', subject: { type: 'audit_tenant_note', id: 'n1' } }, { mode: 'confirmed' });

    expect(Note.audit).to.eq(Shared.audit);
    expect((await Note.audit().of('n1')).map((e) => e.action)).to.deep.eq(['note.read']);
    expect((await new Note({ id: 'n1' }).audit().entries()).map((e) => e.action)).to.deep.eq(['note.read']);
    expect(() => Shared.audit()).to.throw(AuditConfigError, 'audit: Shared is not an ORM model with a table');
  });

  it('refuses the mark on an abstract class that does not declare the members', () => {
    // @ts-expect-error @Auditable() needs the row interface (or a declare line) and `declare static audit` on an abstract class too
    @Auditable()
    abstract class Undeclared extends ModelBase<Undeclared> {}
    expect(Undeclared).to.be.a('function');
  });

  it('takes an abstract model and a model whose constructor takes parameters, and refuses a function that is not a model class', () => {
    abstract class Shared extends ModelBase<Shared> {}
    class Labelled extends ModelBase<Labelled> {
      constructor(public readonly label: string) {
        super();
      }
    }
    registerAuditable(Shared);
    registerAuditable(Labelled);
    expect(['audit' in Shared, 'audit' in Labelled]).to.deep.eq([true, true]);
    registerAuditable(Shared, false);
    registerAuditable(Labelled, false);

    function plain(): void {}
    const arrow = (): number => 1;
    // A row's constructor is typed Function.
    const typedFunction = ModelBase.prototype.constructor;
    const refused = (): void => {
      // @ts-expect-error a plain function is not a model class
      registerAuditable(plain);
      // @ts-expect-error an arrow function is not a model class
      registerAuditable(arrow);
      // @ts-expect-error nor is a value typed Function
      registerAuditable(typedFunction);
      // @ts-expect-error auditOf refuses the same
      auditOf(plain);
    };
    expect(refused).to.be.a('function');
  });

  it('takes the members back when the mark is taken back, and gives them again on a new mark', () => {
    class Later extends ModelBase<Later> {}
    const members = (): boolean[] => ['audit' in Later, 'audit' in Later.prototype];
    registerAuditable(Later);
    expect(members()).to.deep.eq([true, true]);
    registerAuditable(Later, false);
    expect(members()).to.deep.eq([false, false]);
    registerAuditable(Later);
    expect(members()).to.deep.eq([true, true]);
  });

  it('takes nothing back from a class that was never marked', () => {
    class Never extends ModelBase<Never> {}
    expect(() => registerAuditable(Never, false)).to.not.throw();
    expect(['audit' in Never, 'audit' in Never.prototype]).to.deep.eq([false, false]);
  });

  it('leaves a subclass the member it inherits from a marked base when the subclass takes the mark back', async () => {
    @Model('audit_refund')
    class Refund extends AuditInvoice {}
    expect(() => registerAuditable(Refund, false)).to.not.throw();
    expect(Refund.audit).to.eq(AuditInvoice.audit);
    expect('audit' in Refund.prototype).to.eq(true);
    expect(await Refund.audit().since(0)).to.deep.eq([]);
    expect((await AuditInvoice.audit().since(0)).map((e) => e.subject?.id)).to.deep.eq(['i1', 'i2']);
  });

  it('takes the mark back with @Auditable(false), which needs none of the declarations', () => {
    @Auditable(false)
    class Unmarked extends ModelBase<Unmarked> {}
    expect(['audit' in Unmarked, 'audit' in Unmarked.prototype]).to.deep.eq([false, false]);
  });

  it('reads a model through auditOf after its mark was taken back', async () => {
    @Connection('sqlite')
    @Model('audit_revoked')
    class Revoked extends ModelBase<Revoked> {
      @Primary()
      public id: string;
    }
    registerAuditable(Revoked);
    registerAuditable(Revoked, false);
    await audit().record({ kind: 'action', action: 'revoked.read', subject: { type: 'audit_revoked', id: 'r1' } }, { mode: 'confirmed' });
    expect((await auditOf(Revoked).of('r1')).map((e) => e.action)).to.deep.eq(['revoked.read']);
  });
});
