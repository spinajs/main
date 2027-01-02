const PROXY_HEADER = 'Literal[value=/^(x-forwarded-(for|proto|host|port)|x-real-ip)$/i]';
const EXPRESS = 'MemberExpression[object.name=/^_?req$/][property.name=/^(ip|ips|host|hostname|protocol|secure)$/]';
// `storage.realIp ?? req.socket.remoteAddress` is right where RealIp may not have run.
const FALLBACK = 'LogicalExpression[operator="??"] > .right';
const SOCKET = `MemberExpression[property.name="remoteAddress"]:not(${FALLBACK}):not(${FALLBACK} *)`;

/** Any client can send these headers, and behind a proxy the socket is the proxy: only `http.trustProxy` tells what to believe. */
export const rule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { unchecked: 'This value is not checked against http.trustProxy. The client address is @Ip() or req.storage.realIp, the origin is requestOrigin(req, requestProxyTrust(req)).' },
  },
  create: (context) => ({
    [`:matches(${PROXY_HEADER}, ${EXPRESS}, ${SOCKET})`](node) {
      context.report({ node, messageId: 'unchecked' });
    },
  }),
};

// The one place that checks them, and a client that lists the headers it never sends.
export const ignores = ['packages/http/src/middlewares/RealIp.ts', 'packages/client/src/**'];

/** How often each file broke the rule before it existed: a warning there. Lower a number or take a file out, never raise or add one. */
export const oldBreaks = {
  'packages/authn-oidc/src/args.ts': 1,
  'packages/authn-oidc/src/controllers/OidcController.ts': 10,
  'packages/authn-oidc/src/logout-extension.ts': 3,
  'packages/http/src/bot/service.ts': 1,
  'packages/http/src/middlewares/Tracing.ts': 1,
  'packages/tenancy-http/src/host.ts': 2,
};
