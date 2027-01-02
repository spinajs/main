import { expect } from 'chai';
import { PassThrough } from 'node:stream';
import { FrameworkConfiguration } from '@spinajs/configuration';
import type { ITabularColumn } from '@spinajs/templates';
import { useTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { Csv, CsvTabularRenderer } from '../src/index.js';

type Row = Record<string, unknown>;

async function* rowsOf(rows: Row[]) {
  yield* rows;
}

async function render(app: TestApp, columns: ITabularColumn[], rows: Row[]): Promise<string> {
  const renderer = await app.resolve(CsvTabularRenderer);
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on('data', (chunk: Buffer) => chunks.push(chunk));

  await renderer.renderRows(columns, rowsOf(rows), out);

  return Buffer.concat(chunks).toString('utf8');
}

// `config` of useTestApp goes through JSON, which drops functions
class CsvOptionsConfiguration extends FrameworkConfiguration {
  protected loadSources(): void {
    this.Sources = [];
  }

  protected onLoad(): unknown {
    return {
      templates: {
        csv: {
          withBOM: true,
          eol: '\n',
          defaultValue: 'n/a',
          transforms: [() => ({ replaced: true })],
          formatters: { string: (value: string) => `<${value}>` },
        },
      },
    };
  }
}

describe('CsvTabularRenderer', () => {
  describe('with the default format', () => {
    const app = useTestApp({ config: { templates: { csv: { eol: '\n' } } }, bootstrap: false });

    it('is the renderer for text/csv', async () => {
      const renderer = await app().resolve(CsvTabularRenderer);

      expect([renderer.MediaType, renderer.Extension]).to.deep.eq(['text/csv', '.csv']);
    });

    it('writes a header and one line per row, with keys read literally', async () => {
      const csv = await render(
        app(),
        [{ key: 'Id' }, { key: 'Note', label: 'Remark' }, { key: 'meta.color' }, { key: 'Double', value: (row) => Number(row.Id) * 2 }],
        [
          { Id: 1, Note: 'a, b', 'meta.color': 'red' },
          { Id: 2, Note: 'c', meta: { color: 'blue' } },
        ],
      );

      expect(csv).to.eq('"Id","Remark","meta.color","Double"\n1,"a, b","red",2\n2,"c",,4');
    });

    it('writes the header alone when there are no rows', async () => {
      expect(await render(app(), [{ key: 'Id' }], [])).to.eq('"Id"');
    });

    it('escapes text a spreadsheet would run as a formula, without escapeFormulas set', async () => {
      const csv = await render(app(), [{ key: 'V', label: '@V' }], [{ V: '=1+1' }, { V: '\uFF1D1' }, { V: '-1|x' }, { V: -2 }, { V: '-120.50' }]);

      expect(csv).to.eq(`"'@V"\n"'=1+1"\n"'\uFF1D1"\n"'-1|x"\n-2\n"-120.50"`);
    });

    it('writes dates as ISO text, objects as JSON and a missing value as an empty cell', async () => {
      const csv = await render(app(), [{ key: 'At' }, { key: 'Tags' }, { key: 'None' }], [{ At: new Date('2026-01-02T03:04:05.000Z'), Tags: { a: 1 }, None: null }]);

      expect(csv).to.eq('"At","Tags","None"\n"2026-01-02T03:04:05.000Z","{""a"":1}",');
    });

    it('leaves a date to the object formatter of the application, as Csv does', async () => {
      const At = new Date('2026-01-02T03:04:05.000Z');
      app().config.set('templates.csv', { eol: '\n', formatters: { object: (value: unknown) => (value instanceof Date ? `day ${value.getUTCDate()}` : 'no date') } });
      const csv = await app().resolve(Csv);

      expect(await render(app(), [{ key: 'At' }], [{ At }])).to.eq('"At"\nday 2');
      expect(await csv.render('data.csv', { fields: ['At'], data: [{ At }] })).to.eq('"At"\nday 2');
    });

    it('keeps a row whose cells are all empty', async () => {
      expect(await render(app(), [{ key: 'Id' }], [{ Id: null }, { Id: 2 }])).to.eq('"Id"\n\n2');
    });

    it('rejects and destroys the stream when reading a row fails', async () => {
      const renderer = await app().resolve(CsvTabularRenderer);
      const out = new PassThrough();
      out.resume();
      async function* failing() {
        yield { Id: 1 };
        throw new Error('row read failed');
      }

      const error: unknown = await renderer.renderRows([{ key: 'Id' }], failing(), out).catch((err: unknown) => err);

      expect(error).to.be.instanceOf(Error).with.property('message', 'row read failed');
      expect(out.destroyed).to.eq(true);
    });
  });

  describe('with templates.csv set', () => {
    const app = useTestApp({ configuration: CsvOptionsConfiguration, bootstrap: false });

    it('applies the format options and the string formatter, but not transforms', async () => {
      const csv = await render(app(), [{ key: 'Id' }, { key: 'Note' }, { key: 'None' }], [{ Id: 1, Note: '=n' }]);

      expect(csv).to.eq("\uFEFF<Id>,<Note>,<None>\n1,<'=n>,<n/a>");
    });
  });
});
