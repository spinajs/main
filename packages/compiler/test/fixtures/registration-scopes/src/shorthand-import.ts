import { one } from './forwarders.js';
import { IMPORTED as schema } from './imported-schema.js';

export function importedCaller(): void {
  one({ schema });
}
