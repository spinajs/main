const config = {
  aws: {
    secretsManager: {
      cacheTtl: 300000,
    },
    parameterStore: {
      cacheTtl: 300000,
    },
  },
};

export default config;
