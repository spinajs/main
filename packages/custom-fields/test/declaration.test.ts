import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';
import { Connection, HasMany, MetadataModel, MetadataRelation, Migration, Model, ModelBase, OneToManyRelationList, OrmMigration, Primary, updateModelDescriptor } from '@spinajs/orm';
import type { ModelBaseClass, OrmDriver } from '@spinajs/orm';
import { CustomFieldModels } from '../src/custom-field-models.js';
import { registerCustomFields } from '../src/declaration.js';
import type { CustomFieldsDeclaration } from '../src/declaration.js';
import { Customer, CustomerMetadata, useCustomFieldsApp } from './fixture.js';

class Unmarked extends ModelBase<Unmarked> {
  @Primary()
  public Id: number;
}

@Migration('default')
export class MisfitFixture_2026_12_31_02_00_00 extends OrmMigration {
  public async up(connection: OrmDriver): Promise<void> {
    await connection.schema().createTable('cfx_misfits', (table) => {
      table.int('Id').primaryKey().autoIncrement();
    });
    await connection.schema().createTable('cfx_meta_columns', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.text('meta');
    });
    await connection.schema().createTable('cfx_bare_metadata', (table) => {
      table.int('Id').primaryKey().autoIncrement();
      table.string('Key', 255).notNull();
      table.int('misfit_id').notNull();
    });
  }

  public async down(connection: OrmDriver): Promise<void> {
    await connection.schema().dropTable('cfx_bare_metadata');
    await connection.schema().dropTable('cfx_meta_columns');
    await connection.schema().dropTable('cfx_misfits');
  }
}

@Connection('default')
@Model('cfx_bare_metadata')
export class BareMetadata extends MetadataModel<BareMetadata> {
  public misfit_id: number;
}

@Connection('default')
@Model('cfx_misfits')
export class Misfit extends ModelBase<Misfit> {
  @Primary()
  public Id: number;

  @HasMany(Customer, { foreignKey: 'Id' })
  public Customers: OneToManyRelationList<Customer, Misfit>;

  @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
  public First: MetadataRelation<CustomerMetadata, Misfit>;

  @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
  public Second: MetadataRelation<CustomerMetadata, Misfit>;

  @HasMany(BareMetadata, { foreignKey: 'misfit_id' })
  public Bare: MetadataRelation<BareMetadata, Misfit>;
}

@Connection('default')
@Model('cfx_meta_columns')
export class MetaColumn extends ModelBase<MetaColumn> {
  @Primary()
  public Id: number;

  @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
  public Metadata: MetadataRelation<CustomerMetadata, MetaColumn>;
}

class VipCustomer extends Customer {}

class ProbedModels extends CustomFieldModels {
  /** With a relation, every model counts as marked with it. A real broken mark would fail the index of every app in the test process. */
  constructor(protected readonly relation?: string) {
    super();
  }

  protected override declared(model: unknown): CustomFieldsDeclaration | undefined {
    return this.relation !== undefined && typeof model === 'function' ? { model, relation: this.relation, entity: undefined } : super.declared(model);
  }

  public override createIndex(models: readonly object[]) {
    return super.createIndex(models);
  }
}

describe('@CustomFields()', () => {
  it('refuses a model with a relation named meta', () => {
    class WithMeta extends ModelBase<WithMeta> {
      @Primary()
      public Id: number;

      @HasMany(CustomerMetadata, { foreignKey: 'customer_id' })
      public meta: MetadataRelation<CustomerMetadata, WithMeta>;
    }
    expect(() => registerCustomFields(WithMeta, { relation: 'meta' })).to.throw(InvalidArgument, /meta/);
  });

  it('refuses a relation option that names no relation', () => {
    expect(() => registerCustomFields(Unmarked, { relation: 'Extra' })).to.throw(InvalidArgument, /Extra/);
  });

  describe('after the boot', () => {
    useCustomFieldsApp();

    it('knows the entity, the relation and the metadata model', () => {
      const models = DI.resolve(CustomFieldModels);
      const spec = { model: Customer, entity: 'cfx_customers', relation: 'Metadata', metadata: CustomerMetadata, foreignKey: 'customer_id', primaryKey: 'Id' };
      expect(models.of(Customer)).to.deep.eq(spec);
      expect(models.byEntity('cfx_customers')).to.eq(models.of(Customer));
      expect(models.all()).to.include(models.of(Customer));
    });

    it('answers a subclass with its marked base, and nothing for another model', () => {
      const models = DI.resolve(CustomFieldModels);
      expect(models.of(VipCustomer)?.model).to.eq(Customer);
      expect(models.of(Unmarked)).to.eq(undefined);
    });

    it('refuses two models with one entity', () => {
      expect(() => new ProbedModels().createIndex([Customer, Customer])).to.throw(InvalidOperation, /both use the entity cfx_customers/);
    });

    const broken: [string, ModelBaseClass, string, RegExp][] = [
      ['a belongs-to', CustomerMetadata, 'Customer', /Customer must be a @HasMany of a MetadataModel/],
      ['a has-many of an ordinary model', Misfit, 'Customers', /Customers must be a @HasMany of a MetadataModel/],
      ['a model with a meta column', MetaColumn, 'Metadata', /a column of that name/],
      ['a second relation to the metadata model', Misfit, 'First', /two relations lead to CustomerMetadata/],
      ['a metadata table without its columns', Misfit, 'Bare', /BareMetadata lacks the columns Type, Value/],
    ];
    for (const [name, model, relation, message] of broken) {
      it(`refuses ${name}`, () => {
        expect(() => new ProbedModels(relation).createIndex([model])).to.throw(InvalidOperation, message);
      });
    }

    describe('columns of the metadata table', () => {
      const setMissing = (missing: boolean | undefined) =>
        updateModelDescriptor(BareMetadata, (descriptor) => {
          descriptor.TableMissing = missing;
        });
      const index = () => new ProbedModels('Bare').createIndex([Misfit]);

      afterEach(() => setMissing(false));

      it('are not required while nobody has read the table', () => {
        setMissing(undefined);
        expect(index().byEntity.get('cfx_misfits')?.metadata).to.eq(BareMetadata);
      });

      it('are required when the table is missing', () => {
        setMissing(true);
        expect(index).to.throw(InvalidOperation, /BareMetadata lacks the columns Type, Value/);
      });
    });

    it('refuses a mark once the application booted', () => {
      expect(() => registerCustomFields(Unmarked)).to.throw(InvalidOperation, /before the application boots/);
    });
  });
});
