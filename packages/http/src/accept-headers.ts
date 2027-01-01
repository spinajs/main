/**
 * Accept header enum
 */
export enum HttpAcceptHeaders {
  /**
   * Accept header for JSON
   */
  JSON = 1,

  /**
   * Accept header for HTML
   */
  HTML = 2,

  /**
   * Accept header for XML
   */
  XML = 4,

  /**
   * Plain text
   */
  TEXT = 8,

  /**
   * Image response
   */
  IMAGE = 16,

  PDF = 32,

  /**
   * Accept other request type ( let server decide )
   */
  OTHER = 64,

  /**
   * Accept all accept headers shorcut
   */
  ALL = 1 | 2 | 4,
}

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
