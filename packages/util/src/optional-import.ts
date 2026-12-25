/**
 * What `load` imports, or undefined when the package `specifier` itself is not installed. A package that is installed
 * but fails to load (one of its own dependencies missing, or an error at load) rethrows.
 */
export async function importIfInstalled<T>(specifier: string, load: () => Promise<T>): Promise<T | undefined> {
  try {
    return await load();
  } catch (e) {
    const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
    // ESM: "Cannot find package '<x>' imported from ..."; CJS: "Cannot find module '<x>'" then the require stack.
    const firstLine = typeof message === 'string' ? message.split('\n')[0] : '';
    if ((code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') && firstLine.includes(`'${specifier}'`)) return undefined;
    throw e;
  }
}
