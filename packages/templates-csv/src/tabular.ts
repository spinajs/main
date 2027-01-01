import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Transform } from '@json2csv/node';
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { ITabularColumn, TabularRenderer } from '@spinajs/templates';
import { parserOptions } from './parser-options.js';

@Injectable(TabularRenderer)
export class CsvTabularRenderer extends TabularRenderer {
  @Config('templates.csv')
  protected Options: Record<string, unknown> | undefined;

  public get MediaType(): string {
    return 'text/csv';
  }

  public get Extension(): string {
    return '.csv';
  }

  public async renderRows(columns: readonly ITabularColumn[], rows: AsyncIterable<Readonly<Record<string, unknown>>>, out: Writable): Promise<void> {
    const options = {
      ...parserOptions(this.Options, true),
      includeEmptyRows: true,
      // A row reaches json2csv as an array of cells, or it would read a key with a dot as a path; a transform expects the row.
      transforms: [],
      fields: columns.map((column, index) => ({ label: column.label ?? column.key, value: (cells: unknown[]) => cells[index] })),
    };

    await pipeline(Readable.from(this.cells(columns, rows)), new Transform(options, { objectMode: true }), out);
  }

  private async *cells(columns: readonly ITabularColumn[], rows: AsyncIterable<Readonly<Record<string, unknown>>>): AsyncGenerator<unknown[]> {
    for await (const row of rows) {
      yield columns.map((column) => this.cell(column, row));
    }
  }
}
