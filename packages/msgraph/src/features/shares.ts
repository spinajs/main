import { InvalidArgument } from '@spinajs/exceptions';

import type { GraphClient } from '../client.js';
import { GraphNotFound } from '../errors.js';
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

/** Where a site URL points; `site` and `list` are percent-encoded names. */
interface SiteTarget {
  readonly host: string;
  readonly kind: string;
  readonly site: string;
  readonly list?: string;
}

const URL_MAX = 2048;
const HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
/** `/:x:/`, `/:l:/` …: the link-type marker of a SharePoint or OneDrive sharing link. */
const SHARING_LINK = /^\/:([a-z]):\//;
const SITE_PATH = /^\/(sites|teams|personal)\/([^/]+)(\/.*)?$/i;
const LIST_SEGMENT = /^\/Lists\/([^/]+)(?:\/|$)/i;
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
    const site = await this.c.json<{ id: string }>({ method: 'GET', path: `/sites/${target.host}:/${target.kind}/${target.site}`, scopes: GRAPH_SCOPES.sitesRead });
    return target.list === undefined ? { kind: 'site', siteId: site.id } : this.listAt(site.id, target, target.list);
  }

  protected async sharedItem(url: string): Promise<SharedResource> {
    const item = await this.c.json<DriveItem>({ method: 'GET', path: `/shares/${encodeSharingUrl(url)}/driveItem`, scopes: GRAPH_SCOPES.shares, headers: REDEEM });
    return { kind: 'driveItem', driveId: item.parentReference?.driveId ?? '', item };
  }

  protected async sharedList(url: string): Promise<SharedResource> {
    const list = await this.c.json<GraphList>({ method: 'GET', path: `/shares/${encodeSharingUrl(url)}/list`, scopes: [...GRAPH_SCOPES.shares, ...GRAPH_SCOPES.sitesRead], headers: REDEEM });
    return { kind: 'list', siteId: list.parentReference?.siteId ?? '', listId: list.id, name: list.name };
  }

  protected async listAt(siteId: string, target: SiteTarget, urlName: string): Promise<SharedResource> {
    const lists = `/sites/${graphSiteId(siteId)}/lists`;
    // Graph looks the name up as a title. After a rename it can be the title of another list than the one the URL names.
    const titled = await this.listOrNull(`${lists}/${urlName}`);
    if (titled?.id && (titled.webUrl === undefined || isAt(titled.webUrl, target))) return found(siteId, titled);
    let path: string | undefined = lists;
    while (path !== undefined) {
      const page: { value: GraphList[]; '@odata.nextLink'?: string } = await this.c.json({ method: 'GET', path, scopes: GRAPH_SCOPES.sitesRead, ...(path === lists ? { query: { $select: 'id,name,webUrl' } } : {}) });
      const hit = page.value.find((l) => l.webUrl !== undefined && isAt(l.webUrl, target));
      if (hit) return found(siteId, hit);
      path = page['@odata.nextLink'];
    }
    throw new GraphNotFound();
  }

  protected async listOrNull(path: string): Promise<GraphList | null> {
    try {
      return await this.c.json<GraphList>({ method: 'GET', path, scopes: GRAPH_SCOPES.sitesRead });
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
  if (url.protocol !== 'https:') throw new InvalidArgument('msgraph: only https URLs are resolved');
  if (url.username !== '' || url.password !== '' || url.port !== '' || !HOST.test(url.hostname)) throw new InvalidArgument('msgraph: the URL must name a plain host');
  return url;
}

function siteTarget(url: URL): SiteTarget | null {
  const site = SITE_PATH.exec(url.pathname);
  if (!site) return null;
  const rest = site[3] ?? '';
  const list = LIST_SEGMENT.exec(rest);
  // Such a list belongs to a subsite; answering the site above it would name another site than the URL does.
  if (!list && /\/Lists\/[^/]/i.test(rest)) throw new InvalidArgument('msgraph: lists of a subsite are not resolved by URL');
  return { host: url.hostname, kind: site[1].toLowerCase(), site: nameOf(site[2]), ...(list ? { list: nameOf(list[1]) } : {}) };
}

function nameOf(segment: string): string {
  let name: string;
  try {
    name = decodeURIComponent(segment);
  } catch {
    throw new InvalidArgument('msgraph: the URL is not percent-encoded correctly');
  }
  return encodedSegment(name);
}

/** SharePoint paths ignore case, and a list's `webUrl` can end in a view (`/AllItems.aspx`). */
function isAt(webUrl: string, target: SiteTarget): boolean {
  let own: SiteTarget | null;
  try {
    own = siteTarget(new URL(webUrl));
  } catch {
    return false;
  }
  return own?.list !== undefined && keyOf(own) === keyOf(target);
}

function keyOf(t: SiteTarget): string {
  return [t.host, t.kind, t.site, t.list].join('/').toLowerCase();
}
