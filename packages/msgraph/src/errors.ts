import { CodedHttpException } from '@spinajs/exceptions';

/** The codes of a transport, not of Graph: nobody answered, so nobody refused. */
const TRANSPORT_FAILURES: ReadonlyMap<string, string> = new Map([
  ['timeout', 'Microsoft 365 did not answer in time'],
  ['connectionFailed', 'the connection to Microsoft 365 failed'],
]);

/** Graph's own error text is never copied into an answer: it can name paths and people. */
export class GraphError extends CodedHttpException<'graph_error', { graph_code: string; graph_status: number }> {
  constructor(graphStatus: number, graphCode: string, cause?: unknown) {
    super(502, 'graph_error', TRANSPORT_FAILURES.get(graphCode) ?? 'Microsoft Graph refused the request', { graph_code: graphCode, graph_status: graphStatus }, cause);
  }
}

export class GraphNotFound extends CodedHttpException<'graph_not_found'> {
  constructor() {
    super(404, 'graph_not_found', 'the Microsoft 365 item does not exist or is not visible to the user');
  }
}

export class GraphForbidden extends CodedHttpException<'graph_forbidden', { graph_code: string }> {
  constructor(graphCode: string) {
    super(403, 'graph_forbidden', 'the user may not do this in Microsoft 365', { graph_code: graphCode });
  }
}

export class GraphThrottled extends CodedHttpException<'graph_throttled', { retry_after_seconds: number }> {
  constructor(public readonly retryAfterSeconds: number) {
    super(503, 'graph_throttled', 'Microsoft Graph is throttling requests; try again later', { retry_after_seconds: retryAfterSeconds });
  }
}

export class GraphTooLarge extends CodedHttpException<'graph_too_large', { max_bytes: number }> {
  constructor(public readonly maxBytes: number) {
    super(413, 'graph_too_large', 'the content is larger than msgraph.files.maxBytes allows', { max_bytes: maxBytes });
  }
}
