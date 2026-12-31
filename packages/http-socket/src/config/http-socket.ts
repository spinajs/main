const config = {
  system: {
    dirs: {
      // Keep socket controllers out of system.dirs.controllers: the http loader scans those.
      socketControllers: [] as string[],
    },
  },
};

export default config;
