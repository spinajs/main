# Sharing links and SharePoint lists

`client.shares` (`GraphShares`) turns a URL that a user pasted into the Graph ids behind it: a drive item, a list or a site. `client.lists` (`GraphLists`) reads the items of a SharePoint list and adds new ones. Both send through [`GraphClient`](01-client-and-throttling.md), so its retries, its 401 rule, `consent_required` and its [error classes](README.md#errors) apply to every call.

```ts sample
import type { Principal } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import { MsGraph } from '@spinajs/msgraph';
import type { ListItem } from '@spinajs/msgraph';

export async function copyLead(principal: Principal, listUrl: string, title: string): Promise<readonly ListItem[]> {
  const { shares, lists } = (await DI.resolve(MsGraph)).forPrincipal(principal, { action: 'leads.add' });

  const target = await shares.resolve(listUrl);
  if (target.kind !== 'list') throw new InvalidArgument('the URL is not a SharePoint list');

  await lists.addItem(target.siteId, target.listId, { Title: title });
  return (await lists.items(target.siteId, target.listId, { top: 50 })).items;
}
```

## URLs that resolve

| URL | Example | Answer |
| --- | --- | --- |
| sharing link to a file or folder | `https://contoso.sharepoint.com/:x:/s/Finance/EbXyz123?e=abc` | `{ kind: 'driveItem', driveId, item }` |
| sharing link to a list | `https://contoso.sharepoint.com/:l:/s/Sales/FkAbc?e=1` | `{ kind: 'list', siteId, listId, name }` |
| list of a site or team | `https://contoso.sharepoint.com/sites/Sales/Lists/Leads/AllItems.aspx` (also `/teams/…`) | `{ kind: 'list', siteId, listId, name, webUrl }` |
| list of a personal site | `https://contoso-my.sharepoint.com/personal/jan_contoso_com/Lists/Tasks/AllItems.aspx` | the same |
| a site, its home page or a page of it | `https://contoso.sharepoint.com/sites/Sales` (also `/`, `/default.aspx` and `/SitePages/…` after it) | `{ kind: 'site', siteId }` |

- A sharing link goes to Graph whole, encoded with `encodeSharingUrl(url)`. `driveId` or `siteId` is `''` when Graph does not name it.
- A list URL is looked up by the name in the URL. Graph reads that name as a title, which after a rename can belong to another list, so the answer counts only when Graph names its `webUrl` and that is the pasted one. Otherwise the lists of the site are searched for the URL. No match is `GraphNotFound` (404). The search reads 50 pages at most; a site with more ends in `GraphError` with `graph_code: 'listSearchIncomplete'`. Should Graph name a next page that is not one of the lists of this site, it is not read, and the search ends in `GraphError` with `graph_code: 'listSearchLinkRefused'`.
- The URL of a subsite, a document library or a file is refused. Its path does not tell a subsite from a library, so answering the site above it could name another site than the user meant. The message asks for the address of the site itself or a sharing link. To reach a file or folder, share it and resolve the sharing link.

These are refused with `InvalidArgument` (400) before anything is sent: a URL that is not `https`, is over 2048 characters once percent-encoded, carries a user name, a password or a port; a site or list name with a character SharePoint does not allow in one (`\ / * < > ? : |`); any other path below a site than those in the table; the tenant's root site and its lists. A site address that Graph itself answers with 400 is `InvalidArgument` too. No error quotes the URL.

Links of a personal OneDrive are not supported. `1drv.ms` links are refused. Some `onedrive.live.com` links have the form of a SharePoint link and are sent to Graph; what it answers for them is not tested.

> [!WARNING]
> **Resolving a sharing link redeems it.** The request carries `Prefer: redeemSharingLinkIfNecessary`: Graph grants the signed-in user access to the shared item when they have none yet. Microsoft guarantees that access only for this one request and does not say that it ends with it. So do not resolve a link that the user did not hand over for that purpose, tell them first when your application only wants to look at a link's target, and do not rely on the access later: a call with the answered ids can be a 404.

## Scopes

| Call | Delegated scopes |
| --- | --- |
| `shares.resolve()` with a sharing link to a file or folder | `Files.ReadWrite` |
| `shares.resolve()` with a sharing link to a list | `Files.ReadWrite`, `Sites.Read.All` |
| `shares.resolve()` with a site or list URL | `Sites.Read.All` |
| `lists.items()` | `Sites.Read.All` |
| `lists.addItem()` | `Sites.ReadWrite.All` |

Graph offers these calls on sites and lists to work and school accounts only. Many tenants do not let users consent to `Sites.*` themselves. The consent page then asks for an administrator, who grants the scopes for the whole organisation: in the Entra portal, or through `GET /auth/oidc/:provider/admin-consent` of `@spinajs/authn-oidc` for a provider of work accounts of any directory ([Directory admin consent](../authn-oidc/10-programmatic-api.md#directory-admin-consent)).

## Reading items

`items(siteId, listId, { top?, next? })` answers one page: `{ items, next }`. Each item has its `id` and its column values in `fields`, by internal column name (`Title`, `Due_x0020_Date`), not by the name shown in SharePoint. `top` is 1 to 999.

`next` is the link of the previous page, `null` after the last one. Pass it back unchanged, with the same ids: it is accepted only for the same site and list. A link to another list, another site or any other Graph collection is `InvalidArgument` (400), because the user's token could read that too. `top` is ignored with `next`.

## Adding an item

`addItem(siteId, listId, fields)` creates one item and answers it. `fields` holds the column values by internal name. A `POST` that Graph answers 503 or 504 is not sent again, because the item may exist already ([retries](01-client-and-throttling.md)).

## Ids

`siteId` must have the form Graph documents, `host,site collection id,site id` (`contoso.sharepoint.com,2C71…,2D22…`). Aliases such as `root` or a host alone are refused, and so is `host:`, which Graph would read as the start of a site path. `listId` must be a Graph id, as `driveId` in [Files](02-files.md#drives-and-scopes). Anything else is `InvalidArgument` (400) before anything is sent. `graphSiteId(value)` is the site check for your own Graph paths.
