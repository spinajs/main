// Values equal the schema defaults (test/config-defaults.test.ts). A provider listed under providers records
// ['read', 'share'] unless it sets access.
const auditFs = {
  audit: {
    fs: {
      trail: 'default',
      providers: {},
    },
  },
};

export default auditFs;
