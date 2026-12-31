import { FAIL_LEVELS, diffManifest, failsOn, readManifest, renderMarkdown } from '@spinajs/manifest';
import type { AuthzPermissionInput, FailLevel, Manifest, PermissionChangeRow } from '@spinajs/manifest';
import { CliCommand, Command, Option } from '../index.js';
import { loadVerifyModule } from '../verify-module.js';
import type { VerifyDiffRow, VerifyModule } from '../verify-module.js';
import { writeOutput } from '../write-output.js';

interface ManifestDiffOptions {
  format?: 'markdown' | 'json';
  failOn?: FailLevel;
  out?: string;
}

const parseIR = (text: string): unknown => JSON.parse(text);

function rowOf(r: VerifyDiffRow, verify: VerifyModule): PermissionChangeRow {
  return {
    holder: r.holder,
    permission: r.permission,
    before: r.before,
    after: r.after,
    widening: r.widening,
    ...(r.code === undefined ? {} : { code: r.code }),
    ...(r.engine === undefined ? {} : { engine: r.engine }),
    ...(r.bound === undefined ? {} : { bound: r.bound }),
    ...(r.widening ? { counterexample: verify.describeWidening(r) } : {}),
  };
}

@Command('manifest:diff <base> <head>', 'Compares two application manifests and classifies breaking changes')
@Option({ flags: '--format <format>', description: 'output format', defaultValue: 'markdown', choices: ['markdown', 'json'] })
@Option({ flags: '--fail-on <level>', description: 'exit with code 1 when the diff reaches this level: breaking, or widening (breaking, wider access, access that could not be compared, a loosened personal-data declaration, or an AI tool guarded less than before)', choices: [...FAIL_LEVELS] })
@Option({ flags: '-o, --out <path>', description: 'write the report to this file instead of stdout, which also carries the framework log' })
export class ManifestDiff extends CliCommand {
  protected write(text: string): void {
    process.stdout.write(text);
  }

  /** `@spinajs/authz-verify`, or `undefined` when it is not installed. */
  protected verifier(): Promise<VerifyModule | undefined> {
    return loadVerifyModule();
  }

  public async execute(base: string, head: string, options: ManifestDiffOptions): Promise<void> {
    const [b, h] = [await readManifest(base), await readManifest(head)];
    const permissions = await this.permissions(b, h);
    const diff = diffManifest(b, h, permissions === undefined ? {} : { permissions });

    const report = options.format === 'json' ? `${JSON.stringify(diff, null, 2)}\n` : renderMarkdown(diff);
    if (options.out) await writeOutput(options.out, report);
    else this.write(report);
    if (options.failOn !== undefined && failsOn(diff, options.failOn)) process.exitCode = 1;
  }

  /** The holder x permission delta of the two policy IRs, or why it was not computed. */
  protected async permissions(base: Manifest, head: Manifest): Promise<AuthzPermissionInput | undefined> {
    const [b, h] = [base.authz?.ir, head.authz?.ir];
    if (b === h) return undefined;
    if (h === undefined) return { rows: [], gap: 'head-ir-missing', note: 'the head manifest has no policy IR and the base has one (AUTHZ010): the permission matrix is not compared' };
    if (b === undefined) return { rows: [], gap: 'base-ir-missing', note: 'the base manifest has no policy IR (AUTHZ010): the permission matrix is not compared' };
    const verify = await this.verifier();
    if (verify === undefined) return { rows: [], gap: 'verifier-missing', note: 'install @spinajs/authz-verify to compare the permission matrix' };
    try {
      const diff = await verify.permissionDiff(parseIR(b), parseIR(h), {});
      const rows = diff.rows.map((r) => rowOf(r, verify));
      if (diff.note === undefined) return { rows };
      // With rows, the rows decide the fail level; without any, the change is outside what the matrix compares.
      return rows.length > 0 ? { rows, note: diff.note } : { rows, note: diff.note, gap: 'outside-matrix' };
    } finally {
      await verify.releaseSolver();
    }
  }
}
