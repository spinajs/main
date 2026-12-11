import { LiveDocs, loadPackedDocs } from '@docs-platform/core/store';
import { isPlaceholderOrigin } from '@docs-platform/model/site-origin';

import { CliUsageError } from '../args.ts';
import { createLocalContext } from '../context.ts';
import { executeEnabled, localExecute } from '../execute/index.ts';
import { createLogger, type Logger } from '../log.ts';
import { packedDirSource } from '../packed-dir.ts';
import { serveDocs } from '../serve.ts';
import { PACKAGE_USAGE, parsePackageArgs, type PackageOptions } from './args.ts';
import { SPINAJS_REPO_URL, packageCitations } from './citations.ts';
import { packageInstructions } from './instructions.ts';
import { packageConfigText } from './print-config.ts';
import { compareDocsVersion, docsRange, findProjectSpinajs, projectCandidates } from './project-version.ts';

export interface PackageHost {
  /** Folder with the packed index built at release time. */
  readonly indexDir: string;
  /** The installed package folder; its node_modules parent is the first project candidate. */
  readonly packageRoot: string;
  /** Package version = the SpinaJS version the docs describe. */
  readonly packageVersion: string;
}

export async function packageMain(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  host: PackageHost,
  log: Logger = createLogger(),
): Promise<number> {
  let options: PackageOptions;
  try {
    options = parsePackageArgs(argv);
  } catch (error) {
    if (!(error instanceof CliUsageError)) throw error;
    log.error(`${error.message}\n${PACKAGE_USAGE}`);
    return 2;
  }
  if (options.help) {
    process.stderr.write(`${PACKAGE_USAGE}\n`);
    return 0;
  }
  if (options.version) {
    process.stdout.write(`${host.packageVersion}\n`);
    return 0;
  }
  if (options.printConfig) {
    process.stdout.write(`${packageConfigText(host.packageVersion)}\n`);
    return 0;
  }

  const docs = await loadPackedDocs(packedDirSource(host.indexDir));
  const { commit, siteOrigin } = docs.info;
  const live = new LiveDocs({ commit, siteOrigin, message: 'The SpinaJS docs index is loading. Retry in a moment.' });
  live.replace(docs);

  const project = await findProjectSpinajs(projectCandidates({ flag: options.project, packageRoot: host.packageRoot, env, cwd: process.cwd() }));
  const match = compareDocsVersion(host.packageVersion, project);
  if (match.kind === 'mismatch') {
    log.warn(`these docs describe SpinaJS ${match.docs}, but ${match.projectDir} uses @spinajs ${match.installed}; install @spinajs/docs-mcp@${docsRange(match.installed)}`);
  }

  const citations = packageCitations({ webUrl: SPINAJS_REPO_URL, commit, siteOrigin: isPlaceholderOrigin(siteOrigin) ? undefined : siteOrigin });
  const execute = localExecute(executeEnabled(options.execute, env));
  const context = createLocalContext(live, citations, log, host.packageRoot, execute);
  await serveDocs({
    context,
    live,
    http: options.http,
    port: options.port,
    identity: { instructions: packageInstructions(host.packageVersion, match), version: `${host.packageVersion}+${commit.slice(0, 12)}` },
    closers: [
      () => {
        void execute.close();
      },
    ],
    log,
    label: `SpinaJS ${host.packageVersion} docs (${String(live.info.pageCount)} pages)`,
  });
  return 0;
}
