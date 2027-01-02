import { expect } from 'chai';
import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import ExcelJS from 'exceljs';
import { DateTime } from 'luxon';
import type { ITabularColumn } from '@spinajs/templates';
import { useTestApp } from '@spinajs/testing';
import { XlsxTabularRenderer } from '../src/index.js';

type Row = Record<string, unknown>;

async function* rowsOf(rows: Row[]) {
  yield* rows;
}

describe('XlsxTabularRenderer', () => {
  const app = useTestApp({ config: {}, bootstrap: false });

  async function render(columns: ITabularColumn[], rows: Row[]): Promise<ExcelJS.Worksheet[]> {
    const renderer = await app().resolve(XlsxTabularRenderer);
    const out = new PassThrough();
    const book = new ExcelJS.Workbook();

    await Promise.all([book.xlsx.read(out), renderer.renderRows(columns, rowsOf(rows), out)]);

    return book.worksheets;
  }

  it('is the renderer for the xlsx media type', async () => {
    const renderer = await app().resolve(XlsxTabularRenderer);

    expect([renderer.MediaType, renderer.Extension]).to.deep.eq(['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx']);
  });

  it('writes one sheet with a header row and typed cells', async () => {
    const at = new Date('2026-01-02T10:30:00.000Z');
    const row = { Id: 7, Note: '=1+1', At: at, Changed: DateTime.fromJSDate(at), Paid: true, Size: 9007199254740993n, Tags: { a: 1 }, Took: { toJSON: () => '00:01:30' }, None: null };

    const sheets = await render([{ key: 'Id' }, { key: 'Note', label: 'Remark' }, { key: 'At' }, { key: 'Changed' }, { key: 'Paid' }, { key: 'Size' }, { key: 'Tags' }, { key: 'Took' }, { key: 'None' }], [row]);

    expect(sheets).to.have.length(1);
    const values = (index: number) => Array.from({ length: 9 }, (_, column) => sheets[0].getRow(index).getCell(column + 1).value);
    expect(values(1)).to.deep.eq(['Id', 'Remark', 'At', 'Changed', 'Paid', 'Size', 'Tags', 'Took', 'None']);
    expect(values(2)).to.deep.eq([7, '=1+1', at, at, true, '9007199254740993', '{"a":1}', '00:01:30', null]);
  });

  it('writes the header alone when there are no rows', async () => {
    const [sheet] = await render([{ key: 'Id' }], []);

    expect(sheet.actualRowCount).to.eq(1);
    expect(sheet.getRow(1).getCell(1).value).to.eq('Id');
  });

  it('rejects and destroys the stream when reading a row fails', async () => {
    const renderer = await app().resolve(XlsxTabularRenderer);
    const out = new PassThrough();
    out.resume();
    async function* rows() {
      yield { Id: 1 };
      throw new Error('row read failed');
    }

    const error: unknown = await renderer.renderRows([{ key: 'Id' }], rows(), out).catch((err: unknown) => err);

    expect(error).to.be.instanceOf(Error).with.property('message', 'row read failed');
    expect(out.destroyed).to.eq(true);
  });

  it('rejects and stops reading rows when the reader closes the stream before the end', async () => {
    const renderer = await app().resolve(XlsxTabularRenderer);
    const out = new PassThrough();
    let read = 0;
    let closed = false;
    async function* rows() {
      try {
        for (read = 1; read <= 10; read++) {
          if (read === 2) {
            out.destroy();
            await once(out, 'close');
          }
          yield { Id: read };
        }
      } finally {
        closed = true;
      }
    }

    const error: unknown = await renderer.renderRows([{ key: 'Id' }], rows(), out).catch((err: unknown) => err);

    expect(error).to.have.property('code', 'ERR_STREAM_PREMATURE_CLOSE');
    await setImmediate();
    expect({ read, closed }).to.deep.eq({ read: 2, closed: true });
  });
});
