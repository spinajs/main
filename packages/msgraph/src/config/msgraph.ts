const msgraph = {
  msgraph: {
    provider: null,
    baseUrl: 'https://graph.microsoft.com/v1.0',
    retry: { maxAttempts: 3, maxWaitMs: 60000 },
    timeoutMs: 60000,
    files: { maxBytes: 26214400 },
  },
};

export default msgraph;
