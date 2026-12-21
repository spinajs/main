import { pendingPackageConfigDirs } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import { Cli } from './index.js';
import { runPendingBootstrappers } from './bootstrappers.js';
import { Configuration } from '@spinajs/configuration-common';
import { reportFatal, resolveCliLog } from './cliLog.js';
import { importCliModules } from './imports.js';
import './args.js';

async function cli() {
  try {
    const ran = new Set<object>();

    // Bootstrappers register the configuration schemas; the Configuration applies them when it boots.
    await runPendingBootstrappers(ran);

    const configuration = await DI.resolve(Configuration);
    await importCliModules(configuration);

    // Config files and the system.cli.imports modules load after the first pass and register bootstrappers too.
    await runPendingBootstrappers(ran);
    // A package that registers its config dir only from its Bootstrapper; its config files may bring further ones.
    while (pendingPackageConfigDirs().length > 0) {
      await configuration.load();
      await runPendingBootstrappers(ran);
    }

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
