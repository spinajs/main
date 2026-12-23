const auditOrm = {
  audit: {
    seal: {
      settleSeconds: 30,
      batchSize: 1000,
      maxSeals: 100,
      keys: [],
      keylessUpTo: {},
    },
    ship: {
      batchSize: 200,
      maxBatches: 50,
      deliverTimeoutMs: 30000,
      runBudgetMs: 300000,
    },
    queue: {
      maxMessageBytes: 200000,
    },
  },
};

export default auditOrm;
