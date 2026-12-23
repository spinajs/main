const orm = {
  db: {
    Connections: [] as unknown[],
    Aliases: {},
    StrictTableCheck: true,
    MigrationCheck: 'fail',
    Explain: {
      Enabled: false,
      SlowQueryMs: 200,
      MaxPerMinute: 10,
      CaptureBindings: false,
    },
    Models: {
      Source: 'database',
    },
    WriteCapture: {
      MaxRows: 0,
      Required: [] as string[],
    },
    Transaction: {
      TurnWarnMs: 30000,
    },
  },
  system: {
    dirs: {
      // Empty on purpose: system.dirs arrays concatenate across config sources, so a shipped path would stay in
      // every app's scan set; FilesystemMigrationSource falls back to DEFAULT_MIGRATION_DIRS while this is empty.
      migrations: [] as string[],
    },
  },
};

export default orm;
