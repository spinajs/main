import { InvalidArgument } from '@spinajs/exceptions';

import type { GraphClient } from '../client.js';
import { GraphError, GraphNotFound } from '../errors.js';
import { graphSiteId } from '../ids.js';
import { encodedSegment } from '../paths.js';
import { GRAPH_SCOPES } from '../scopes.js';
import type { DriveItem } from './files.js';

export type SharedResource = { readonly kind: 'driveItem'; readonly driveId: string; readonly item: DriveItem } | { readonly kind: 'list'; readonly siteId: string; readonly listId: string; readonly name: string; readonly webUrl?: string } | { readonly kind: 'site'; readonly siteId: string };

interface GraphList {
  readonly id: string;
  readonly name: string;
  readonly webUrl?: string;
  readonly parentReference?: { readonly siteId?: string };
}

/** Where a site URL points. */
interface SiteTarget {
  /** `host:/sites/name`, percent-encoded, as Graph addresses a site by path. */
  readonly site: string;
  /** The percent-encoded list name of a list URL. */
  readonly list?: string;
  /** The decoded names in lower case: SharePoint paths ignore case. */
  readonly key: string;
}

const URL_MAX = 2048;
const HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
/** `/:x:/`, `/:l:/` …: the link-type marker of a SharePoint or OneDrive sharing link. */
const SHARING_LINK = /^\/:([a-z]):\//;
const SITE_KINDS: ReadonlySet<string> = new Set(['sites', 'teams', 'personal']);
const LIST_PAGES = 50;
const LIST_MEMBERS = { $select: 'id,name,webUrl' };
const REDEEM = { prefer: 'redeemSharingLinkIfNecessary' };

export function encodeSharingUrl(url: string): string {
  return `u!${Buffer.from(url, 'utf8').toString('base64url')}`;
}

/** Turns a URL a user pasted into the Graph ids behind it. */
export class GraphShares {
  constructor(protected readonly c: GraphClient) {}

  /** A sharing link through the shares API; a site, team or personal-site URL by host and path. */
  public async resolve(raw: string): Promise<SharedResource> {
    const url = checkedUrl(raw);
    const link = SHARING_LINK.exec(url.pathname);
    if (link) return link[1] === 'l' ? this.sharedList(url.href) : this.sharedItem(url.href);
    const target = siteTarget(url);
    if (!target) throw new InvalidArgument('msgraph: not a SharePoint sharing link or site URL');
    const siteId = await this.siteId(target);
    return target.list === undefined ? { kind: 'site', siteId } : this.listAt(siteId, target, target.list);
  }

  protected async sharedItem(url: string): Promise<SharedResource> {
    const item = await this.c.json<DriveItem>({ method: 'GET', path: `/shares/${encodeSharingUrl(url)}/driveItem`, scopes: GRAPH_SCOPES.shares, headers: REDEEM });
    return { kind: 'driveItem', driveId: item.parentReference?.driveId ?? '', item };
  }

  protected async sharedList(url: string): Promise<SharedResource> {
    const list = await this.c.json<GraphList>({ method: 'GET', path: `/shares/${encodeSharingUrl(url)}/list`, scopes: [...GRAPH_SCOPES.shares, ...GRAPH_SCOPES.sitesRead], headers: REDEEM });
    return { kind: 'list', siteId: list.parentReference?.siteId ?? '', listId: list.id, name: list.name };
  }

  protected async siteId(target: SiteTarget): Promise<string> {
    try {
      return (await this.c.json<{ id: string }>({ method: 'GET', path: `/sites/${target.site}`, scopes: GRAPH_SCOPES.sitesRead })).id;
    } catch (err) {
      // The only input of this request is the address the caller gave.
      if (err instanceof GraphError && err.details?.graph_status === 400) throw new InvalidArgument('msgraph: Microsoft Graph does not accept this site address');
      throw err;
    }
  }

  protected async listAt(siteId: string, target: SiteTarget, urlName: string): Promise<SharedResource> {
    const lists = `/sites/${graphSiteId(siteId)}/lists`;
    // Graph looks the name up as a title. After a rename it can be the title of another list than the one the URL names.
    const titled = await this.listOrNull(`${lists}/${urlName}`);
    if (titled && isAt(titled, target)) return found(siteId, titled);
    let path = lists;
    for (let i = 0; i < LIST_PAGES; i++) {
      const page = await this.c.json<{ value: GraphList[]; '@odata.nextLink'?: string }>({ method: 'GET', path, scopes: GRAPH_SCOPES.sitesRead, ...(i === 0 ? { query: LIST_MEMBERS } : {}) });
      const hit = page.value.find((l) => isAt(l, target));
      if (hit) return found(siteId, hit);
      const next = page['@odata.nextLink'];
      if (!next) throw new GraphNotFound();
      path = this.nextLists(next, lists);
    }
    throw new GraphError(500, 'listSearchIncomplete');
  }

  /** The link comes from Graph here, so one that nextLink() refuses is not a mistake of the caller. */
  protected nextLists(next: string, lists: string): string {
    try {
      return this.c.nextLink(next, lists);
    } catch (err) {
      throw new GraphError(500, 'listSearchLinkRefused', err);
    }
  }

  protected async listOrNull(path: string): Promise<GraphList | null> {
    try {
      return await this.c.json<GraphList>({ method: 'GET', path, scopes: GRAPH_SCOPES.sitesRead, query: LIST_MEMBERS });
    } catch (err) {
      if (err instanceof GraphNotFound) return null;
      throw err;
    }
  }
}

function found(siteId: string, list: GraphList): SharedResource {
  return { kind: 'list', siteId, listId: list.id, name: list.name, ...(list.webUrl !== undefined ? { webUrl: list.webUrl } : {}) };
}

/** No message quotes the URL: whoever holds a sharing link can open it. */
function checkedUrl(raw: string): URL {
  if (typeof raw !== 'string' || raw.length > URL_MAX) throw new InvalidArgument('msgraph: the URL is missing or too long');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new InvalidArgument('msgraph: not a URL');
  }
  // Parsing percent-encodes, which makes a URL longer.
  if (url.href.length > URL_MAX) throw new InvalidArgument('msgraph: the URL is missing or too long');
  if (url.protocol !== 'https:') throw new InvalidArgument('msgraph: only https URLs are resolved');
  if (url.username !== '' || url.password !== '' || url.port !== '' || !HOST.test(url.hostname)) throw new InvalidArgument('msgraph: the URL must name a plain host');
  return url;
}

function siteTarget(url: URL): SiteTarget | null {
  const [kind, site, ...rest] = url.pathname.slice(1).split('/').map(decoded);
  const root = kind.toLowerCase();
  if (!SITE_KINDS.has(root) || !site) return null;
  const at = `${url.hostname}:/${root}/${encodedSegment(site)}`;
  const key = `${url.hostname}/${root}/${site.toLowerCase()}`;
  if (isSitePage(rest)) return { site: at, key };
  // A subsite looks like a library here; answering the site above it would name another site than the URL does.
  if (rest[0].toLowerCase() !== 'lists' || !rest[1]) throw new InvalidArgument('msgraph: only a site or one of its lists is resolved by URL; paste the address of the site itself or a sharing link');
  return { site: at, list: encodedSegment(rest[1]), key: `${key}/${rest[1].toLowerCase()}` };
}

/** What may follow the name of the site meant: nothing, its classic home page, or a page of its Site Pages library. */
function isSitePage(rest: readonly string[]): boolean {
  if (rest.length === 0) return true;
  const first = rest[0].toLowerCase();
  return rest.length === 1 ? first === '' || first === 'default.aspx' : first === 'sitepages' && rest[1] !== '';
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new InvalidArgument('msgraph: the URL is not percent-encoded correctly');
  }
}

/** A list's `webUrl` can end in a view (`/AllItems.aspx`). A list without one is not confirmed. */
function isAt(list: GraphList, target: SiteTarget): boolean {
  if (list.webUrl === undefined) return false;
  try {
    const own = siteTarget(new URL(list.webUrl));
    return own?.list !== undefined && own.key === target.key;
  } catch {
    return false;
  }
}
