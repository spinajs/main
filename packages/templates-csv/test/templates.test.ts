import { Templates } from '@spinajs/templates';
import { Config, Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { join, normalize, resolve } from 'path';
import _ from 'lodash';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { DI } from '@spinajs/di';
import * as fs from 'fs';
import { Readable } from 'stream';
import { Csv, IJsonToCsvOptions } from '../src/index.js';

const expect = chai.expect;
chai.use(chaiAsPromised);

export function dir(path: string) {
  return resolve(normalize(join(process.cwd(), 'test', path)));
}

const MODEL = {
  fields: ['a', 'b'],
  data: [
    { a: 1, b: 2 },
    { a: 3, b: 4 },
  ],
};

export class ConnectionConf extends FrameworkConfiguration {
  // The tests are written against no package config; the file sources would load every installed @spinajs package's.
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad() {
    return {
      logger: {
        targets: [
          {
            name: 'Empty',
            type: 'BlackHoleTarget',
            layout: '{datetime} {level} {message} {error} duration: {duration} ({logger})',
          },
        ],

        rules: [{ name: '*', level: 'trace', target: 'Empty' }],
      },
    };
  }
}

async function tp() {
  return await DI.resolve(Templates);
}

describe('templates-csv', () => {
  beforeEach(async () => {
    DI.clearCache();
    DI.register(ConnectionConf).as(Configuration);
    await DI.resolve(Configuration);
  });

  afterEach(async () => {
    return new Promise((resolve) => {
      fs.rm(dir('./rendered.csv'), () => {
        resolve();
      });
    });
  });

  it('should render csv to string', async () => {
    const t = await tp();
    // renderer is selected by the `.csv` extension; the path is a dummy,
    // the CSV renderer reads its data from the model, not from a file
    const result = await t.render('data.csv', MODEL);

    expect(result).to.contain('"a","b"');
    expect(result).to.contain('1,2');
    expect(result).to.contain('3,4');
  });

  it('should render csv to file at the given path', async () => {
    const t = await tp();
    const outPath = dir('./rendered.csv');

    await t.renderToFile('data.csv', MODEL, outPath);

    // regression: renderToFile must write to `filePath`, not to the CSV content
    expect(fs.existsSync(outPath)).to.eq(true);

    const written = fs.readFileSync(outPath, 'utf8');
    expect(written).to.contain('"a","b"');
    expect(written).to.contain('1,2');
    expect(written).to.contain('3,4');
  });

  it('should fail fast with a clear error for a malformed model', async () => {
    const t = await tp();

    // crash-early precondition: an opaque parser TypeError becomes a clear message
    await expect(t.render('data.csv', undefined)).to.be.rejectedWith(/csv render model requires/);
    await expect(t.render('data.csv', { fields: ['a'] })).to.be.rejectedWith(/csv render model requires/);
    await expect(t.render('data.csv', { data: [] })).to.be.rejectedWith(/csv render model requires/);
  });

  it('should render columns from the model with custom labels', async () => {
    const t = await tp();
    const result = await t.render('data.csv', { fields: [{ label: 'First', value: 'a' }], data: MODEL.data });

    expect(result).to.contain('"First"');
    expect(result).to.not.contain('"b"');
  });

  describe('stream as data', () => {
    async function* failing() {
      yield { a: 1, b: 2 };
      throw new Error('query failed');
    }

    it('should render one row per object', async () => {
      const t = await tp();
      const result = await t.render('data.csv', { fields: ['a', 'b'], data: Readable.from(MODEL.data) });

      expect(result.split(/\r?\n/)).to.deep.eq(['"a","b"', '1,2', '3,4']);
    });

    it('should reject when the source fails', async () => {
      const t = await tp();

      await expect(t.render('data.csv', { fields: ['a', 'b'], data: Readable.from(failing()) })).to.be.rejectedWith('query failed');
    });

    it('should reject when the source closes before its end', async () => {
      const t = await tp();
      const data = new Readable({ objectMode: true, read: () => undefined });
      const result = t.render('data.csv', { fields: ['a', 'b'], data });
      data.push({ a: 1, b: 2 });
      data.destroy();

      await expect(result).to.be.rejectedWith('Premature close');
    });

    it('should reject when the source failed before the render', async () => {
      const t = await tp();
      const data = Readable.from(failing());
      await expect(data.toArray()).to.be.rejectedWith('query failed');

      await expect(t.render('data.csv', { fields: ['a', 'b'], data })).to.be.rejectedWith('query failed');
    });
  });

  describe('escapeFormulas', () => {
    async function lines(options: Record<string, unknown>, model: IJsonToCsvOptions) {
      const config = await DI.resolve(Configuration);
      config.set('templates.csv', { eol: '|', ...options });
      return (await (await tp()).render('data.csv', model)).split('|');
    }

    const cell = async (options: Record<string, unknown>, value: unknown) => (await lines(options, { fields: ['a'], data: [{ a: value }] }))[1];

    it('should write text as it is when the option is off', async () => {
      expect(await cell({}, '=1+1')).to.eq('"=1+1"');
      expect(await cell({ escapeFormulas: false }, '=1+1')).to.eq('"=1+1"');
    });

    for (const start of ['=', '+', '-', '@', '\t', '\r', '\n', '\uFF1D', '\uFF0B', '\uFF0D', '\uFF20']) {
      it(`should prefix text that starts with ${JSON.stringify(start)}`, async () => {
        expect(await cell({ escapeFormulas: true }, `${start}A1`)).to.eq(`"'${start}A1"`);
      });
    }

    for (const value of ['-1', '-120.50', '-9007199254740993']) {
      it(`should leave the number ${value}, as a database driver returns it in text`, async () => {
        expect(await cell({ escapeFormulas: true }, value)).to.eq(`"${value}"`);
      });
    }

    for (const value of ['-1+1', '-1e5', '- 1', '-1\n', '-1.', '-.5', '-1.2.3', '--1', '+1', '\uFF0D1']) {
      it(`should prefix ${JSON.stringify(value)}, which is no plain negative number`, async () => {
        expect(await cell({ escapeFormulas: true }, value)).to.eq(`"'${value}"`);
      });
    }

    it('should leave other text and negative numbers', async () => {
      expect(await cell({ escapeFormulas: true }, 'a=1')).to.eq('"a=1"');
      expect(await cell({ escapeFormulas: true }, '')).to.eq('""');
      expect(await cell({ escapeFormulas: true }, -15)).to.eq('-15');
    });

    it('should double inner quotes', async () => {
      expect(await cell({ escapeFormulas: true }, '=A("x")')).to.eq('"\'=A(""x"")"');
    });

    it('should escape header labels', async () => {
      expect(await lines({ escapeFormulas: true }, { fields: [{ label: '=1+1', value: 'a' }], data: [{ a: 1 }] })).to.deep.eq(['"\'=1+1"', '1']);
    });

    it('should escape objects written as text', async () => {
      expect(await cell({ escapeFormulas: true }, { toJSON: () => '=1+1' })).to.eq('"\'=1+1"');
      expect(await cell({ escapeFormulas: true }, { b: '=1' })).to.eq('"{""b"":""=1""}"');
    });

    it('should pass the escaped text to the string formatter of the application', async () => {
      const formatters = { string: (value: string) => `<${value}>`, number: (value: number) => `${value}`.replace('.', ',') };

      expect(await cell({ escapeFormulas: true, formatters }, '=1+1')).to.eq("<'=1+1>");
      expect(await cell({ escapeFormulas: true, formatters }, -1.5)).to.eq('-1,5');
    });

    it('should read the option from the section of a subclass', async () => {
      const container = DI.child();

      class SafeCsv extends Csv {
        @Config('templates.safeCsv')
        protected Options: Record<string, unknown>;
      }

      try {
        const config = await DI.resolve(Configuration);
        const renderer = await container.resolve(SafeCsv);
        const model = { fields: ['a'], data: [{ a: '=1' }] };

        expect(await renderer.render('data.csv', model)).to.contain('"=1"');
        config.set('templates.safeCsv', { escapeFormulas: true });
        expect(await renderer.render('data.csv', model)).to.contain('"\'=1"');
      } finally {
        await container.dispose();
      }
    });
  });
});
