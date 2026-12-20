import type { GraphClient, GraphPage } from '../client.js';
import { graphId, graphSiteId } from '../ids.js';
import { pageSize } from '../paging.js';
import { GRAPH_SCOPES } from '../scopes.js';

/** The members of a Graph listItem this package reads; Graph answers more. */
export interface ListItem {
  readonly id: string;
  /** The column values, by internal column name. */
  readonly fields: Readonly<Record<string, unknown>>;
  readonly createdDateTime?: string;
  readonly lastModifiedDateTime?: string;
  readonly webUrl?: string;
}

/** The items of a SharePoint list. */
export class GraphLists {
  constructor(protected readonly c: GraphClient) {}

  public async items(siteId: string, listId: string, page: { top?: number; next?: string } = {}): Promise<GraphPage<ListItem>> {
    const collection = itemsPath(siteId, listId);
    const res = await this.c.json<{ value: ListItem[]; '@odata.nextLink'?: string }>({
      method: 'GET',
      scopes: GRAPH_SCOPES.sitesRead,
      ...(page.next ? { path: this.c.nextLink(page.next, collection) } : { path: collection, query: { $expand: 'fields', ...(page.top ? { $top: pageSize(page.top) } : {}) } }),
    });
    return { items: res.value, next: res['@odata.nextLink'] ?? null };
  }

  public async addItem(siteId: string, listId: string, fields: Readonly<Record<string, unknown>>): Promise<ListItem> {
    return this.c.json<ListItem>({ method: 'POST', path: itemsPath(siteId, listId), scopes: GRAPH_SCOPES.sitesWrite, json: { fields } });
  }
}

function itemsPath(siteId: string, listId: string): string {
  return `/sites/${graphSiteId(siteId)}/lists/${graphId(listId, 'listId')}/items`;
}
