import 'mocha';
import { expect } from 'chai';

import { CsvFile, Form, FormField, JsonFile } from '../src/index.js';

const ROW = { type: 'object', required: ['email'] };

// ts-node type-checks this file, so a wrong option type fails the load.
describe('the option types of the form decorators', () => {
  it('accept the options that work, in a literal', () => {
    const decorators = [
      Form({ maxFields: 50 }),
      FormField(undefined, { maxFieldsSize: 1024 }),
      CsvFile({ delimiter: ';', Schema: ROW, DeleteFile: true }),
      JsonFile({ required: true, DeleteFile: true, uploader: 'MyUploader' }),
    ];

    for (const decorator of decorators) expect(decorator).to.be.a('function');
  });

  it('refuse the options that never worked', () => {
    // @ts-expect-error formidable always accepts several values
    Form({ multiples: true });
    // @ts-expect-error the file must stay local to be read
    JsonFile({ fs: 'documents' });
    // @ts-expect-error not a csv-parse option
    CsvFile({ delimeter: ';' });
  });
});
