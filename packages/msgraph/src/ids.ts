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

/**
 * `host,site collection id,site id`, the three identifiers Graph documents for a site. `graphId` would also let
 * `host:` through, and Graph reads a ':' after the host as the start of a site path.
 */
const SITE_ID = /^(?=.{1,256}$)[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+(?:,[A-Za-z0-9-]+){2}$/;

/** The site id, percent-encoded for a URL path; anything that is not the id of a site is refused. */
export function graphSiteId(value: string): string {
  if (typeof value !== 'string' || !SITE_ID.test(value)) throw new InvalidArgument('msgraph: siteId is not a Graph site id');
  return encodeURIComponent(value);
}
