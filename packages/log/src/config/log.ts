// Config files concatenate arrays, so this provider is added to the ones the app configures.
const DEFAULT_FS_PROVIDER = "fs-log-default";

const log = {
  fs: {
    defaultProvider: DEFAULT_FS_PROVIDER,
    providers: [
      {
        name: DEFAULT_FS_PROVIDER,
        service: "fsNative",
        basePath: process.cwd(),
      },
    ],
  },
};

export default log;
