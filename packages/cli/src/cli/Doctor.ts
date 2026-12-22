import { resolve } from 'node:path';
import { Autoinject } from '@spinajs/di';
import { errorMessage } from '@spinajs/exceptions';
import { Configuration } from '@spinajs/configuration-common';
import type { Diagnostic } from '@spinajs/manifest';
import { CliCommand, Command, Option } from '../index.js';

type DoctorFormat = 'text' | 'json' | 'github';

interface DoctorOptions {
  manifest: string;
  config?: boolean;
  format: DoctorFormat;
  failOn: 'warning' | 'error';
}

@Command('doctor', 'Checks app.manifest.json for registration, routing and configuration problems')
@Option('-m, --manifest <path>', false, 'manifest file written by spinajs build', 'app.manifest.json')
@Option('-c, --config', false, 'also validate system.dirs and conditional registrations against the loaded configuration')
@Option({ flags: '-f, --format <format>', description: 'output format', defaultValue: 'text', choices: ['text', 'json', 'github'] })
@Option({ flags: '--fail-on <severity>', description: 'severity that sets a non-zero exit code; a warning of an installed package does not count', defaultValue: 'error', choices: ['warning', 'error'] })
export class DoctorCommand extends CliCommand {
  @Autoinject()
  protected Config: Configuration;

  public async execute(options: DoctorOptions): Promise<void> {
    // Loaded lazily: @spinajs/compiler is an optional peer, command discovery must not need it.
    const { readManifest, appRootOf } = await import('@spinajs/manifest');
    const { runDoctor, createDoctorContext, doctorRulesFor, formatDiagnostics, ownFinding, summarize } = await import('@spinajs/compiler').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ERR_MODULE_NOT_FOUND') throw new Error('install @spinajs/compiler to use doctor', { cause: err });
      throw err;
    });

    const path = resolve(process.cwd(), options.manifest);
    const read = await readManifest(path).then(
      (manifest) => ({ manifest }),
      (err: unknown) => ({ reason: errorMessage(err) }),
    );
    let diagnostics: Diagnostic[];
    let own: (d: Diagnostic) => boolean = () => true;
    if ('manifest' in read) {
      const config = options.config ? (this.Config.RootConfig as Record<string, unknown>) : undefined;
      const ctx = createDoctorContext(read.manifest, { cwd: process.cwd(), config });
      const { rules, diagnostics: unloaded } = await doctorRulesFor(appRootOf(read.manifest, process.cwd()));
      diagnostics = [...unloaded, ...runDoctor(read.manifest, ctx, rules)];
      own = ownFinding(read.manifest, ctx.ownPackages);
    } else {
      diagnostics = [{ code: 'DOCTOR', severity: 'error', message: `Cannot read manifest ${path}: ${read.reason}; run spinajs build first` }];
    }

    for (const line of formatDiagnostics(diagnostics, options.format, own)) this.Print(line);

    const s = summarize(diagnostics, own);
    if (options.failOn === 'warning' ? s.error + s.warning > 0 : s.error > 0) process.exitCode = 1;
  }

  // Machine-readable output must not go through the logger's layout.
  protected Print(line: string): void {
    process.stdout.write(`${line}\n`);
  }
}
