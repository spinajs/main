import { ResourceDuplicated } from '@spinajs/exceptions';
import { TenantExportStore, currentTenant } from '@spinajs/tenancy';
import type { TenantExportTarget, TenantExportWriter } from '@spinajs/tenancy';

/** Keeps exports in memory: `files` by `<fs>:<path>/<file>`, and the tenant scope every write ran in. */
export class MemoryTenantExportStore extends TenantExportStore {
  public static readonly files = new Map<string, string[]>();

  public static readonly scopes = new Set<string>();

  public open(target: TenantExportTarget): Promise<TenantExportWriter> {
    const prefix = `${target.fs}:${target.path}/`;
    if ([...MemoryTenantExportStore.files.keys()].some((key) => key.startsWith(prefix))) return Promise.reject(new ResourceDuplicated(`an export is at ${prefix}`));
    const seen = (): void => void MemoryTenantExportStore.scopes.add(currentTenant()?.id ?? '-');
    return Promise.resolve({
      append: (file, lines) => {
        seen();
        MemoryTenantExportStore.files.set(prefix + file, [...(MemoryTenantExportStore.files.get(prefix + file) ?? []), ...lines]);
        return Promise.resolve();
      },
      write: (file, content) => {
        seen();
        MemoryTenantExportStore.files.set(prefix + file, [content]);
        return Promise.resolve();
      },
    });
  }

  public static clear(): void {
    MemoryTenantExportStore.files.clear();
    MemoryTenantExportStore.scopes.clear();
  }
}
