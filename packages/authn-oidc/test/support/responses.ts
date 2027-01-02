import { BufferResponse, Redirect } from '@spinajs/http';
import type { Response } from '@spinajs/http';

/** Where a redirect sends the browser; undefined for any other response. */
export const locationOf = (r: Response): string | undefined => (r instanceof Redirect ? r['url'] : undefined);

/** The page a response carries; empty for any other response. */
export const pageOf = (r: Response): string => (r instanceof BufferResponse ? r['Bytes'].toString('utf8') : '');

export const headerOf = (r: Response, name: string): unknown => r.headers.find((h) => h.Name.toLowerCase() === name.toLowerCase())?.Value;
