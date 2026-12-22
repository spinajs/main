const servers = [
  {
    name: 'test',
    service: 'EmailSenderSmtp',
    host: 'smtp.mailtrap.io',
    port: 2525,
    user: process.env.SPINE_TEST_EMAIL_USER || '9dd1310b3e28cf',
    password: process.env.SPINE_TEST_EMAIL_PASSWORD || '2535b401d2ae2b',
    // DI.resolve(EmailSenderSmtp, servers) skips the schema that fills it.
    resilience: { retries: 2, delay: 500, timeout: 30_000 },
  },
];

export default servers;
