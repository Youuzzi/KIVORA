# Platform bootstrap persistence verification

**Status:** Database invariant tests implemented. This remains a persistence verification layer, not an executable bootstrap ceremony.

The integration suite `apps/api/test/platform-bootstrap-persistence.test.cjs` verifies the PostgreSQL migration against a real migrated database:

- exactly one singleton row is provisioned with `UNINITIALIZED` state;
- singleton key values other than `1` are rejected;
- challenge records contain a SHA-256 digest and are bound to the exact verified global user and active staff identity;
- unverified users, mismatched staff identities, and challenge expiries beyond five minutes are rejected;
- a valid challenge can be consumed once only;
- challenge claims cannot be rewritten and challenge history cannot be deleted.

The suite deliberately does not transition the singleton to `COMPLETED`, create a credential, create a platform role assignment, or create a session. Those operations belong to the future operator-controlled coordinator and require their own atomicity, rollback, concurrency, verifier, and audit tests.

Tests use unique candidate fixtures in the ephemeral CI database. Bootstrap challenge history is intentionally append-only, so test records are not deleted.
