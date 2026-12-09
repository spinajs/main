export default {
  logger: {
    targets: [{ name: 'Console', type: 'ConsoleTarget' }],
    rules: [{ name: '*', level: 'info', target: 'Console' }],
  },
};
