import type { Diagnostic } from '@spinajs/manifest';

export type DoctorFormat = 'text' | 'json' | 'github';

/** `packageWarning`: warnings whose source is a package the app does not own, which `warning` leaves out: the app cannot fix them, so they fail no run. */
export interface DiagnosticSummary { error: number; warning: number; info: number; packageWarning: number }

const GITHUB_LEVEL: Record<Diagnostic['severity'], string> = { error: 'error', warning: 'warning', info: 'notice' };

const everyOwn = (): boolean => true;

export function summarize(diagnostics: Diagnostic[], own: (d: Diagnostic) => boolean = everyOwn): DiagnosticSummary {
  const out = { error: 0, warning: 0, info: 0, packageWarning: 0 };
  for (const d of diagnostics) {
    if (d.severity === 'warning' && !own(d)) out.packageWarning++;
    else out[d.severity]++;
  }
  return out;
}

/** The summary as `spinajs build` and `spinajs doctor` print it. */
export function summaryText(s: DiagnosticSummary): string {
  return `${s.error} error(s), ${s.warning} warning(s), ${s.info} info${s.packageWarning > 0 ? `, ${s.packageWarning} package warning(s)` : ''}`;
}

// GitHub workflow-command escaping; '%' must go first.
const escapeData = (s: string): string => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const escapeProp = (s: string): string => escapeData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

function location(d: Diagnostic): string {
  return d.source ? `${d.source.file}:${d.source.line}:${d.source.col}` : '';
}

export function formatDiagnostics(diagnostics: Diagnostic[], format: DoctorFormat, own: (d: Diagnostic) => boolean = everyOwn): string[] {
  const summary = summarize(diagnostics, own);
  const fromPackage = (d: Diagnostic): string | undefined => (own(d) ? undefined : d.source?.package);
  if (format === 'json') return [JSON.stringify({ diagnostics: diagnostics.map((d) => (fromPackage(d) ? { ...d, fromPackage: true } : d)), summary })];
  if (format === 'github') {
    return diagnostics.map((d) => {
      const pkg = fromPackage(d);
      // A package's path is relative to the package: as an annotation file it would name a file of the repository.
      const at = d.source && !pkg ? `file=${escapeProp(d.source.file)},line=${d.source.line},col=${d.source.col},` : '';
      const message = pkg && d.source ? `${d.message} (from package ${pkg} ${d.source.file}:${d.source.line})` : d.message;
      return `::${GITHUB_LEVEL[d.severity]} ${at}title=${escapeProp(d.code)}::${escapeData(message)}`;
    });
  }
  const width = Math.max(0, ...diagnostics.map((d) => location(d).length));
  const lines = diagnostics.map((d) => {
    const pkg = fromPackage(d);
    return `${d.severity.padEnd(7)} ${d.code.padEnd(8)} ${location(d).padEnd(width)}  ${d.message}${pkg ? ` (from package ${pkg})` : ''}`;
  });
  lines.push(summaryText(summary));
  return lines;
}
