// Package config merges before the app's, so an app's db.Aliases.workflow wins.
const workflow = {
  db: {
    Aliases: {
      workflow: 'default',
    },
  },
  system: {
    dirs: {
      // Apps append their workflow folders; the files are imported so their @Workflow decorators run.
      workflows: [] as string[],
    },
  },
};

export default workflow;
