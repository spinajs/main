import 'mocha';
import { expect } from 'chai';
import { DataValidator, DtoSchemaProvider, Schema, SchemaProvider } from '@spinajs/validation';
import { IOpenApiSchema, ISwaggerConfig, OpenApiBuilder } from '../src/index.js';

const FILE_SCHEMAS: Record<string, Record<string, unknown>> = {
  'files.Address': { $id: 'files.Address', type: 'object', properties: { city: { type: 'string' } } },
  'urn:files/Street#v1': { $id: 'urn:files/Street#v1', type: 'string', description: 'street' },
  'files/Zip': { $id: 'files/Zip', type: 'integer' },
  files_Zip: { $id: 'files_Zip', type: 'string', pattern: '^[0-9]{5}$' },
};

/** What DataValidator.getSchema answers for schemas loaded from files. */
class FileSchemas extends DataValidator {
  public override getSchema(id: string): Record<string, unknown> | undefined {
    return Object.hasOwn(FILE_SCHEMAS, id) ? structuredClone(FILE_SCHEMAS[id]) : undefined;
  }
}

/** Built without the DI container, which injects the schema providers and the validator. */
class KeywordsBuilder extends OpenApiBuilder {
  protected override SchemaProviders: SchemaProvider[] = [new DtoSchemaProvider()];
  protected override Validator: DataValidator = new FileSchemas();

  public expand(schema: IOpenApiSchema, kind?: 'request' | 'response'): IOpenApiSchema {
    return this.expandNamedSchemas(schema, kind);
  }

  public convert(schema: object): IOpenApiSchema {
    return this.convertJsonSchema(schema);
  }
}

/**
 * Keywords of an ajv schema that OpenAPI 3.0 spells differently or not at all: `$data`, a `$ref`
 * to another schema's `$id`, and `default`, as a `@Schema` DTO carries them.
 */
describe('Swagger schema keywords of @Schema DTOs', function () {
  let builder: KeywordsBuilder;

  const schemas = (): Record<string, IOpenApiSchema> => builder.build().components?.schemas ?? {};
  const propertiesOf = (name: string): Record<string, IOpenApiSchema> => schemas()[name]?.properties ?? {};
  const response = (name: string) => builder.expand({ type: 'object', description: name }, 'response');

  // Declared here, not at import: another suite's DI.clearCache() empties the '__schemas__' map the decorator fills.
  before(() => {
    Schema({
      type: 'object',
      properties: {
        from: { type: 'integer' },
        to: { type: 'integer', minimum: { $data: '1/from' }, maximum: 100 },
        tags: { type: 'array', items: { type: 'string', enum: { $data: '/allowed' } } },
      },
    })(class KeywordsRangeDto {});

    Schema({
      $id: 'keywords.LogEntry',
      type: 'object',
      required: ['at'],
      properties: { at: { type: 'string', format: 'date-time' }, text: { type: 'string' } },
    })(class KeywordsLogEntryDto {});

    Schema({
      type: 'object',
      properties: {
        items: { type: 'array', items: { $ref: 'keywords.LogEntry' } },
        latest: { $ref: 'keywords.LogEntry' },
      },
    })(class KeywordsLogResponseDto {});

    Schema({
      type: 'object',
      properties: {
        page: { type: 'integer', minimum: 1, default: 1 },
        order: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
        live: { type: 'boolean', default: false },
      },
    })(class KeywordsLogQueryDto {});
  });

  beforeEach(() => {
    const config: ISwaggerConfig = { enabled: true, title: 'Test', version: '1.0.0' };
    builder = new KeywordsBuilder(config);
  });

  const convert = (schema: object) => builder.expand(builder.convert(schema));
  const KEY = /^[a-zA-Z0-9.\-_]+$/;

  it('does not emit $data', () => {
    response('KeywordsRangeDto');

    const range = schemas().KeywordsRangeDto;
    expect(JSON.stringify(range)).to.not.contain('$data');
    expect(propertiesOf('KeywordsRangeDto').to).to.deep.equal({ type: 'integer', maximum: 100 });
    expect(propertiesOf('KeywordsRangeDto').tags?.items).to.deep.equal({ type: 'string' });
  });

  it('resolves a $ref by $id to the component of the class that declares that $id', () => {
    response('KeywordsLogResponseDto');

    const list = propertiesOf('KeywordsLogResponseDto');
    expect(list.items).to.deep.equal({ type: 'array', items: { $ref: '#/components/schemas/KeywordsLogEntryDto' } });
    expect(list.latest).to.deep.equal({ $ref: '#/components/schemas/KeywordsLogEntryDto' });
    expect(schemas().KeywordsLogEntryDto).to.deep.equal({
      type: 'object',
      required: ['at'],
      properties: { at: { type: 'string', format: 'date-time' }, text: { type: 'string' } },
    });
  });

  it('resolves a $ref by $id that only the validator knows, under a component named by the $id', () => {
    const out = convert({ type: 'object', properties: { home: { $ref: 'files.Address' } } });

    expect(out.properties?.home).to.deep.equal({ $ref: '#/components/schemas/files.Address' });
    expect(schemas()['files.Address']).to.deep.equal({ type: 'object', properties: { city: { type: 'string' } } });
  });

  it('names the component of an $id with /, : and # by a valid key the $ref points to', () => {
    const out = convert({ $ref: 'urn:files/Street#v1' });

    const key = Object.keys(schemas()).find((k) => k.startsWith('urn_files_Street_v1'));
    expect(key).to.be.a('string');
    if (typeof key !== 'string') return;
    expect(key).to.match(KEY);
    expect(key).to.not.equal('urn_files_Street_v1');
    expect(key).to.match(/^urn_files_Street_v1-[0-9a-f]{8}$/);
    expect(out).to.deep.equal({ $ref: `#/components/schemas/${key}` });
    expect(schemas()[key]).to.deep.equal({ type: 'string', description: 'street' });
  });

  it('gives two $ids that differ only in characters a key cannot hold a component each', () => {
    const slash = convert({ $ref: 'files/Zip' });
    const underscore = convert({ $ref: 'files_Zip' });

    expect(slash.$ref).to.not.equal(underscore.$ref);
    expect(underscore).to.deep.equal({ $ref: '#/components/schemas/files_Zip' });
    expect(schemas().files_Zip).to.deep.equal({ type: 'string', pattern: '^[0-9]{5}$' });
    const slashKey = slash.$ref?.split('/').pop();
    expect(slashKey).to.be.a('string');
    if (typeof slashKey !== 'string') return;
    expect(schemas()[slashKey]).to.deep.equal({ type: 'integer' });
  });

  it('keeps the sibling keywords of a $ref nothing knows', () => {
    expect(convert({ $ref: 'nobody.Knows', type: 'object', description: 'opaque' })).to.deep.equal({ type: 'object', description: 'opaque' });
  });

  it('keeps a default or example that only looks like a $data reference', () => {
    const out = convert({ type: 'object', default: { $data: 'not/a/pointer' }, example: { $data: 'literal' }, minLength: { $data: '1/min' } });

    expect(out).to.deep.equal({ type: 'object', default: { $data: 'not/a/pointer' }, example: { $data: 'literal' } });
  });

  it('keeps default in a component', () => {
    response('KeywordsLogQueryDto');

    const query = propertiesOf('KeywordsLogQueryDto');
    expect(query.page).to.deep.equal({ type: 'integer', minimum: 1, default: 1 });
    expect(query.order?.default).to.equal('desc');
    expect(query.live?.default).to.equal(false);
  });
});
