const auditOrm = {
  audit: {
    // Its schema comes with @spinajs/audit-orm/queue, not with the package root.
    queue: {
      maxMessageBytes: 200000,
    },
  },
};

export default auditOrm;
