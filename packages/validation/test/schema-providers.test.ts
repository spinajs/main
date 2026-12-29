import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { Schema, DtoSchemaProvider, schemaOfClass } from '../src/index.js';

const REF_ID = 'http://test/ref.schema.json';

// `@Schema(object)` stores the schema object in the '__schemas__' map by class name.
@Schema({
  type: 'object',
  properties: { page: { type: 'integer' }, size: { type: 'integer' } },
  required: ['page'],
})
class TestPaginationDto {}

// `@Schema(string)` stores a `{ $ref }` that is resolved through the validator.
@Schema(REF_ID)
class TestRefDto {}

describe('schemaOfClass', () => {
  it('returns the schema of a decorated class and of a class that extends it', () => {
    class Child extends TestRefDto {}

    expect(schemaOfClass(TestRefDto)).to.equal(REF_ID);
    expect(schemaOfClass(Child)).to.equal(REF_ID);
  });

  it('returns undefined for a function without a prototype and for a value that is not a class', () => {
    expect(schemaOfClass(() => TestRefDto)).to.equal(undefined);
    expect(schemaOfClass({})).to.equal(undefined);
    expect(schemaOfClass(undefined)).to.equal(undefined);
  });
});

describe('DtoSchemaProvider', function () {
  let provider: DtoSchemaProvider;

  // Stub for the autoinjected DataValidator so the $ref lookup needs no AJV bootstrap.
  // NOTE: DataValidator.getSchema() returns the unwrapped schema object directly
  // (it internally unwraps ajv's `{ schema }` wrapper), so the fake must do the same.
  const fakeValidator = {
    getSchema: (id: string) =>
      id === REF_ID ? { type: 'object', properties: { ok: { type: 'boolean' } } } : undefined,
  };

  before(() => {
    provider = new DtoSchemaProvider();
    (provider as any).Validator = fakeValidator;
  });

  it('@Schema registers the DTO under the __schemas__ map keyed by class name', () => {
    const map = DI.get<Map<string, any>>('__schemas__');
    expect(map?.get(TestPaginationDto.name)).to.be.an('object');
  });

  it('resolves an inline @Schema(object) by class name', () => {
    const schema = provider.getSchema(TestPaginationDto.name) as any;

    expect(schema.type).to.equal('object');
    expect(schema.properties.page.type).to.equal('integer');
    expect(schema.properties.size.type).to.equal('integer');
    expect(schema.required).to.include('page');
  });

  it('resolves a @Schema(string) $ref through the validator', () => {
    const schema = provider.getSchema(TestRefDto.name) as any;

    expect(schema.type).to.equal('object');
    expect(schema.properties.ok.type).to.equal('boolean');
  });

  it('returns undefined for names it does not recognise', () => {
    expect(provider.getSchema('NoSuchType')).to.equal(undefined);
  });

  // `@Schema` runs once, at import: nothing fills the map again
  describe('after DI.clearRegistry()', () => {
    let registered: ReturnType<typeof DI.snapshot>;

    before(() => {
      registered = DI.snapshot();
      DI.clearRegistry();
    });

    after(() => DI.restore(registered));

    it('still resolves an inline @Schema(object) - a decorator is not a cached service', () => {
      const schema = provider.getSchema(TestPaginationDto.name) as any;

      expect(schema, 'the DTO stopped resolving once the container registry was cleared').to.be.an('object');
      expect(schema.properties.page.type).to.equal('integer');
    });

    it('still resolves a @Schema(string) $ref', () => {
      const schema = provider.getSchema(TestRefDto.name) as any;

      expect(schema).to.be.an('object');
      expect(schema.properties.ok.type).to.equal('boolean');
    });

    it('still knows nothing about a name that was never decorated', () => {
      expect(provider.getSchema('NoSuchType')).to.equal(undefined);
    });
  });
});
