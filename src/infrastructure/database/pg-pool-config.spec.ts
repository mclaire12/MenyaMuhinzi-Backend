import { pgPoolConfig } from './pg-pool-config';

describe('pgPoolConfig', () => {
  it('enables relaxed TLS for Aiven URLs', () => {
    const config = pgPoolConfig(
      'postgres://u:p@proj.a.aivencloud.com:14717/defaultdb?sslmode=require',
    );
    expect(config.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('leaves local URLs without ssl', () => {
    const config = pgPoolConfig('postgresql://u:p@localhost:5432/db');
    expect(config.ssl).toBeUndefined();
  });
});