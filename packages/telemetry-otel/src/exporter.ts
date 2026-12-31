import { ExportResultCode } from '@opentelemetry/core';
import type { ExportResult } from '@opentelemetry/core';

interface Exporter<T> {
  export(items: T, done: (result: ExportResult) => void): void;
}

/**
 * Calls `report` for the first failed export, and again for the first one after an export succeeded. The SDK reports a
 * failure to the OpenTelemetry diagnostic logger only, which is silent unless an app installs one.
 */
export function onFailedExport<T>(exporter: Exporter<T>, report: (error: unknown) => void): void {
  const send = exporter.export.bind(exporter);
  let failing = false;
  exporter.export = (items, done) =>
    send(items, (result) => {
      const failed = result.code !== ExportResultCode.SUCCESS;
      if (failed && !failing) report(result.error);
      failing = failed;
      done(result);
    });
}
