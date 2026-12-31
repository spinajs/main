import type { Root, TableRow } from 'mdast';
import { toString } from 'mdast-util-to-string';
import { visit } from 'unist-util-visit';
import { span } from './elements.ts';

const COLUMNS = 'Code | Severity | Reported by | What it finds';
const REPORTER = 2;

/** In a table of diagnostic codes, the command that reports a code goes below the code, and each severity becomes a chip. */
export function remarkDiagnosticCodes() {
  return (tree: Root): void => {
    visit(tree, 'table', (table) => {
      const [header, ...rows] = table.children;
      if (header?.children.map((cell) => toString(cell)).join(' | ') !== COLUMNS) return;
      table.data = { hProperties: { className: ['dp-codes'] } };
      table.align?.splice(REPORTER, 1);
      header.children.splice(REPORTER, 1);
      for (const row of rows) shape(row);
    });
  };
}

function shape(row: TableRow): void {
  const [reporter] = row.children.splice(REPORTER, 1);
  const [code, severity] = row.children;
  if (reporter === undefined || code === undefined || severity === undefined) return;
  const severities = toString(severity).split(' / ');
  row.data = { hProperties: { dataFilter: severities.join(',') } };
  code.children.push({ type: 'text', value: ' ' }, span(['dp-codes__by'], [{ type: 'text', value: toString(reporter).replaceAll('spinajs ', '') }]));
  severity.children = [span(['dp-chips'], severities.map((name) => span(['dp-chip', `dp-chip--${name}`], [{ type: 'text', value: name }])))];
}
