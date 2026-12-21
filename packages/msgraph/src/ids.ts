import { InvalidArgument } from '@spinajs/exceptions';

/**
 * Site ids (`host,guid,guid`), drive ids (`b!…`), channel ids (`19:…@thread.tacv2`). Not '.' or '..': encoding
 * leaves them as they are, and URL parsing would resolve them to another resource.
 */
const GRAPH_ID = /^(?!\.{1,2}$)[A-Za-z0-9!_.,:@=+-]{1,256}$/;

/** The id, percent-encoded for a URL path; anything that is not a Graph id is refused. */
export function graphId(value: string, what: string): string {
  if (typeof value !== 'string' || !GRAPH_ID.test(value)) throw new InvalidArgument(`msgraph: ${what} is not a Graph id`);
  return encodeURIComponent(value);
}
