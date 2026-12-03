import { expect } from 'chai';
import 'mocha';
import { DateTime } from 'luxon';
import type { Constructor } from '@spinajs/di';
import { Connection, Primary } from '../src/decorators.js';
import { ModelBase } from '../src/model.js';
import { extractModelDescriptor } from '../src/descriptor.js';
import type { IModelDescriptor } from '../src/interfaces.js';
import { rowTagKey, tagValue } from '../src/tag-value.js';

@Connection('sqlite')
class TagSingle extends ModelBase {
  @Primary()
  public Id: number;
}

@Connection('sqlite')
class TagPair extends ModelBase {
  @Primary()
  public TenantId: number;

  @Primary()
  public Code: string;
}

@Connection('sqlite')
class TagKeyless extends ModelBase {
  public Name: string;
}

function descriptorOf(model: Constructor<ModelBase>): IModelDescriptor {
  const descriptor = extractModelDescriptor(model);
  if (!descriptor) {
    throw new Error(`${model.name} has no descriptor`);
  }

  return descriptor;
}

describe('tagValue', () => {
  it('is the decimal text of a number or a bigint', () => {
    expect([5, 5.5, -0, 10n].map(tagValue)).to.deep.equal(['5', '5.5', '0', '10']);
  });

  it('keeps a number written as its canonical text and has none for a number written another way', () => {
    expect(['abc', '5', '', '5.5'].map(tagValue)).to.deep.equal(['abc', '5', '', '5.5']);
    expect(['05', ' 5', '5 ', '5.0', '1e3'].map(tagValue)).to.deep.equal([undefined, undefined, undefined, undefined, undefined]);
  });

  // MySQL and SQL Server collations, CHAR(n), citext and uuid columns match these spellings; folding only merges tags.
  it('folds case, trailing whitespace and the form of a uuid', () => {
    expect(['Bob@X.com', 'bob@x.com  ', 'ABC\t', '   ', ' Lead'].map(tagValue)).to.deep.equal(['bob@x.com', 'bob@x.com', 'abc', '', ' lead']);
    const uuid = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
    const spellings = ['{A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11}', 'A0EEBC999C0B4EF8BB6D6BB9BD380A11', 'a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11', '{a0eebc99-9c0b4ef8-bb6d6bb9-bd380a11}', uuid];
    expect(spellings.map(tagValue)).to.deep.equal(spellings.map(() => uuid));
    expect(['İ', 'ẞ', 'SS'].map(tagValue)).to.deep.equal(['i̇', 'ß', 'ss']);
  });

  it('has no text for a value every dialect does not compare the same way', () => {
    const values: unknown[] = [Number.NaN, Number.POSITIVE_INFINITY, true, null, undefined, new Date(0), DateTime.utc(), Buffer.from('a'), {}];
    expect(values.map(tagValue).every((v) => v === undefined)).to.eq(true);
  });
});

describe('rowTagKey', () => {
  it('is the text of a one-column key', () => {
    expect(rowTagKey(descriptorOf(TagSingle), 7)).to.eq('7');
    expect(rowTagKey(descriptorOf(TagSingle), '7')).to.eq('7');
  });

  it('is a JSON array of the texts of a composite key, from a tuple or an object', () => {
    expect(rowTagKey(descriptorOf(TagPair), [1, 'a'])).to.eq('["1","a"]');
    expect(rowTagKey(descriptorOf(TagPair), { TenantId: 1, Code: 'a' })).to.eq('["1","a"]');
    expect(rowTagKey(descriptorOf(TagPair), [1, 'A '])).to.eq('["1","a"]');
  });

  it('is undefined for a model without a key or a key part without a text', () => {
    expect(rowTagKey(descriptorOf(TagKeyless), 1)).to.eq(undefined);
    expect(rowTagKey(descriptorOf(TagSingle), null)).to.eq(undefined);
    expect(rowTagKey(descriptorOf(TagPair), [1, null])).to.eq(undefined);
  });
});
