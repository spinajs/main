import { fileURLToPath } from 'node:url';
import { DI } from '@spinajs/di';
import { Cli } from './index.js';
import { runPendingBootstrappers } from './bootstrappers.js';
import { CONFIGURATION_SCHEMA, JsFileSource, JsonFileSource, registerConfigurationSchema, registerManifestSettings, type IConfigurationSchema } from '@spinajs/configuration';
import { Configuration, ConfigurationSource, StaticConfigurationSource } from '@spinajs/configuration-common';
import { flushLogs, reportFatal, resolveCliLog } from './cliLog.js';
import { importCliModules } from './imports.js';
import { stripFrameworkOptions } from './argv.js';
import './args.js';

async function cli() {
  try {
    const command = stripFrameworkOptions(process.argv)[2];

    // `upgrade` runs on an app of the previous major, whose compiled config may not load here. It needs no config of the app,
    // and sends no usage data because it cannot read the app's opt-out.
    if (command === 'upgrade') {
      DI.unregister(JsFileSource);
      DI.unregister(JsonFileSource);
      DI.register(StaticConfigurationSource({ system: { dirs: { cli: [fileURLToPath(new URL('./cli', import.meta.url))] }, usage: { enabled: false } } })).as(ConfigurationSource);
    }

    const ran = new Set<object>();

    await runPendingBootstrappers(ran);

    // `build` replaces the manifest, so a missing, edited or outdated one must not stop it. For `upgrade` a decided mode also
    // keeps the manifest source from importing the app's config files to look for one.
    if (command === 'build' || command === 'upgrade') {
      registerManifestSettings(DI.RootContainer, { mode: 'off', path: 'app.manifest.json' });
    }

    await importCliModules(await DI.resolve(Configuration));

    // Config files and the system.cli.imports modules load after the first pass and register bootstrappers too.
    await runPendingBootstrappers(ran);

    // A schema those modules register at import only logs a refused value; registering it again throws, which stops the bin.
    for (const schema of DI.get(Array.ofType<IConfigurationSchema>(CONFIGURATION_SCHEMA.key)) ?? []) registerConfigurationSchema(schema);

    const log = resolveCliLog();

    log.success('Welcome to spinajs cli...');

    // Command files register bootstrappers as well. The listing is cached for the class, so Cli does not load them again.
    await Cli.prototype.Commands;
    await runPendingBootstrappers(ran);

    await DI.resolve(Cli);

    await flushLogs();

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
