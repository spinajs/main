import { DI } from '@spinajs/di';
import { Cli } from './index.js';
import { runPendingBootstrappers } from './bootstrappers.js';
import { registerManifestSettings } from '@spinajs/configuration';
import { Configuration } from '@spinajs/configuration-common';
import { reportFatal, resolveCliLog } from './cliLog.js';
import { importCliModules } from './imports.js';
import { stripFrameworkOptions } from './argv.js';
import './args.js';

async function cli() {
  try {
    const ran = new Set<object>();

    // Bootstrappers register the configuration schemas; the Configuration applies them when it boots.
    await runPendingBootstrappers(ran);

    // `build` replaces the manifest, so a missing, edited or outdated one must not stop it.
    if (stripFrameworkOptions(process.argv)[2] === 'build') {
      registerManifestSettings(DI.RootContainer, { mode: 'off', path: 'app.manifest.json' });
    }

    await importCliModules(await DI.resolve(Configuration));

    // Config files and the system.cli.imports modules load after the first pass and register bootstrappers too.
    await runPendingBootstrappers(ran);

    const log = resolveCliLog();

    log.success('Welcome to spinajs cli...');

    await DI.resolve(Cli);

    // force process exit
    // TODO: could couse bug becouse process will be forced to exit
    // immediatelly
    //
    // Honour process.exitCode rather than hardcoding 0: a command that reports a
    // condition instead of failing ( eg. `migrate-status` setting 1 when migrations
    // are pending or failed, so CI can gate on it ) has no other way to say so.
    // process.exit() ignores an already-assigned exitCode unless it is passed in.
    process.exit(process.exitCode ?? 0);
  } catch (err) {
    await reportFatal(err);
    process.exit(-1);
  }
}

void cli();
