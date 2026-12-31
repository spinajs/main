const orm = {
  system: {
    dirs: {
      // Empty, and shipped although the schema has the same default: `--app` adds the app's folder only to lists that are
      // there before the defaults. A path here would stay in every app's scan set, because lists of config files are joined.
      migrations: [] as string[],
    },
  },
};

export default orm;
