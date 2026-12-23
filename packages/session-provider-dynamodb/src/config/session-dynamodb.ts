const sessionDynamoDb = {
  authn: {
    session: {
      aws: {
        readCapacityUnits: 10,
        writeCapacityUnits: 10,
      },
    },
  },
};

export default sessionDynamoDb;
