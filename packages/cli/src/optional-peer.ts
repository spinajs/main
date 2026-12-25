import { InvalidOperation } from '@spinajs/exceptions';
import { importIfInstalled } from '@spinajs/util';

/** What `load` imports. When the optional peer `name` itself is not installed, throws `install <name> <purpose>`. */
export async function optionalPeer<T>(name: string, purpose: string, load: () => Promise<T>): Promise<T> {
  const loaded = await importIfInstalled(name, load);
  if (loaded === undefined) throw new InvalidOperation(`install ${name} ${purpose}`);
  return loaded;
}
