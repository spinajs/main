import { HttpAcceptHeaders } from './interfaces.js';

/**
 * The types `http.AcceptHeaders` lets `httpResponse` answer, for `req.accepts()`. JSON comes first, so a wildcard or
 * absent `Accept` gets JSON; `req.accepts()` still honours the client's order and q-values.
 */
export function offeredReplyTypes(acceptHeaders: HttpAcceptHeaders): string[] {
  const offered: string[] = [];
  if ((acceptHeaders & HttpAcceptHeaders.JSON) !== 0) offered.push('json');
  if ((acceptHeaders & HttpAcceptHeaders.HTML) !== 0) offered.push('html');
  if ((acceptHeaders & HttpAcceptHeaders.XML) !== 0) offered.push('xml');
  return offered;
}
