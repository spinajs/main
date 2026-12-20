import 'mocha';
import { expect } from 'chai';
import { Connection, extractModelDescriptor, Model, ModelBase, Primary } from '@spinajs/orm';
import { Translatable, Translate, registerTranslatable } from '../src/index.js';
import type { TranslatableRow } from '../src/index.js';

@Translatable()
@Connection('default')
@Model('test')
class Marked extends ModelBase<Marked> {
  declare translate: TranslatableRow['translate'];
  declare setLanguage: TranslatableRow['setLanguage'];

  @Primary()
  public Id: number;

  @Translate()
  public Text: string;
}

@Connection('default')
@Model('test')
class Child extends Marked {}

class Plain extends ModelBase<Plain> {}

describe('@Translatable()', () => {
  it('installs translate() and setLanguage() on the prototype, hidden from enumeration', () => {
    expect(Marked.prototype.translate).to.be.a('function');
    expect(Marked.prototype.setLanguage).to.be.a('function');
    expect(Object.keys(Marked.prototype)).to.deep.eq([]);
  });

  it('a @Model() subclass inherits the members and the mark', () => {
    expect(Child.prototype.setLanguage).to.eq(Marked.prototype.setLanguage);
    expect(extractModelDescriptor(Child)?.RowTranslation).to.eq(true);
  });

  it('leaves an unmarked model without the members', () => {
    expect('translate' in Plain.prototype).to.eq(false);
  });

  it('setLanguage() holds the language in TranslationLanguage, which is not a column', () => {
    const row = new Marked();
    row.setLanguage('en_GB');
    expect(Reflect.get(row, 'TranslationLanguage')).to.eq('en_GB');
    expect(extractModelDescriptor(Marked)?.Columns.map((c) => c.Name)).to.not.include('TranslationLanguage');
  });

  it('refuses the mark on a class that does not declare the members', () => {
    // @ts-expect-error @Translatable() needs `declare translate` and `declare setLanguage` on the class
    @Translatable()
    class Undeclared extends ModelBase<Undeclared> {}
    expect(Undeclared).to.be.a('function');
  });

  it('registerTranslatable() marks a class that cannot carry the decorator', () => {
    class Foreign extends ModelBase<Foreign> {}
    registerTranslatable(Foreign);
    expect(Reflect.get(Foreign.prototype, 'setLanguage')).to.be.a('function');
  });
});
