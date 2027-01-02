import type { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import ExcelJS from 'exceljs';
import type { CellValue } from 'exceljs';
import { Injectable } from '@spinajs/di';
import { ITabularColumn, TabularRenderer } from '@spinajs/templates';

/** A luxon DateTime, found without a dependency on luxon. */
function isDateTime(value: object): value is { toJSDate(): Date } {
  return 'toJSDate' in value && typeof value.toJSDate === 'function';
}

function hasToJSON(value: object): value is { toJSON(): unknown } {
  return 'toJSON' in value && typeof value.toJSON === 'function';
}

@Injectable(TabularRenderer)
export class XlsxTabularRenderer extends TabularRenderer {
  public get MediaType(): string {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }

  public get Extension(): string {
    return '.xlsx';
  }

  public async renderRows(columns: readonly ITabularColumn[], rows: AsyncIterable<Readonly<Record<string, unknown>>>, out: Writable): Promise<void> {
    // exceljs never settles when `out` closes early, eg. on a cancelled download
    await Promise.all([finished(out), this.writeBook(columns, rows, out)]);
  }

  private async writeBook(columns: readonly ITabularColumn[], rows: AsyncIterable<Readonly<Record<string, unknown>>>, out: Writable): Promise<void> {
    try {
      const book = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out });
      const sheet = book.addWorksheet('Export');
      sheet.addRow(columns.map((column) => column.label ?? column.key)).commit();
      for await (const row of rows) {
        if (out.destroyed) return;
        sheet.addRow(columns.map((column) => this.cellValue(this.cell(column, row)))).commit();
      }
      await book.commit();
    } catch (err) {
      out.destroy(err instanceof Error ? err : new Error(String(err)));
      throw err;
    }
  }

  private cellValue(value: unknown): CellValue {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value instanceof Date) return value;
    if (typeof value === 'object' && isDateTime(value)) return value.toJSDate();
    if (typeof value === 'object' && hasToJSON(value)) return this.cellValue(value.toJSON());
    return typeof value === 'bigint' ? value.toString() : JSON.stringify(value);
  }
}
