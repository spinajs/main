# Transactions

Run several queries as one unit of work.

## Who opens a transaction for you

The driver opens a transaction when a model method asks for one.

## Isolation levels

Pick the isolation level per transaction: read committed or serializable.
