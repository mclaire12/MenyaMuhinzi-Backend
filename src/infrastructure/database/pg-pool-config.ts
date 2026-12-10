import type { PoolConfig } from 'pg';

/**
 * Aiven (and some managed Postgres hosts) use TLS chains that Node's default
 * trust store rejects unless `ssl` is set on the `pg` pool. `sslmode=require` in
 * the URL alone is not enough for @prisma/adapter-pg.
 */
export function pgPoolConfig(connectionString: string): PoolConfig {
  const url = connectionString.trim();
  const managedTls =
    /sslmode=require/i.test(url) ||
    /aivencloud\.com/i.test(url) ||
    process.env.DATABASE_SSL === 'true';

  if (!managedTls) {
    return { connectionString: url };
  }

  // Aiven uses a chain Node may not trust without their CA file; this unblocks managed TLS.
  // Set DATABASE_SSL_REJECT_UNAUTHORIZED=true only after configuring Aiven's CA on the host.
  const strict = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true';

  return {
    connectionString: url,
    ssl: strict ? { rejectUnauthorized: true } : { rejectUnauthorized: false },
  };
}