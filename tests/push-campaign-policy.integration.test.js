const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const db = require('../config/db');
const campaigns = require('../services/push-campaigns.service');

// Runs only against an explicitly supplied local disposable database. No push transport is used.
const url = process.env.PUSH_POLICY_TEST_DATABASE_URL;
test('campaign history never blocks manual or automatic sends; consent, segments and deduplication remain enforced', { skip: !url }, async () => {
  assert.ok(['localhost', '127.0.0.1'].includes(new URL(url).hostname), 'Use a disposable local PostgreSQL database');
  const client = new Client({ connectionString: url });
  await client.connect();
  const originalQuery = db.query, originalConnect = db.connect;
  db.query = (...args) => client.query(...args);
  db.connect = async () => ({ query: (...args) => client.query(...args), release() {} });
  try {
    await client.query(`
      CREATE TEMP TABLE users(id int PRIMARY KEY, is_active boolean, push_promotions boolean, is_premium boolean, language text);
      CREATE TEMP TABLE push_tokens(user_id int);
      CREATE TEMP TABLE account_deletions(user_id int, status text);
      CREATE TEMP TABLE push_campaigns(id int PRIMARY KEY, audience text DEFAULT 'all', language text DEFAULT 'all', automation text,
        status text DEFAULT 'scheduled', scheduled_at timestamptz DEFAULT NOW(), started_at timestamptz, updated_at timestamptz, recipients int);
      CREATE TEMP TABLE push_messages(user_id int, kind text, dedupe_key text UNIQUE, campaign_id int, status text DEFAULT 'pending', sent_at timestamptz);
      INSERT INTO users VALUES (1,true,true,true,'es'),(2,true,true,false,'en'),(3,true,false,true,'es'),
        (4,false,true,true,'es'),(5,true,true,true,'es'),(6,true,true,true,'es');
      INSERT INTO push_tokens VALUES (1),(1),(2),(3),(4),(6);
      INSERT INTO account_deletions VALUES (6,'pending');
      INSERT INTO push_messages(user_id,kind,dedupe_key,campaign_id,status,sent_at)
        SELECT u.id,'campaign','old:'||u.id||':'||n,90+n,'sent',NOW() FROM users u CROSS JOIN generate_series(1,3) n;
      INSERT INTO push_messages(user_id,kind,dedupe_key,campaign_id) VALUES (1,'campaign','pending:1',99);
      INSERT INTO push_campaigns(id,automation) VALUES (1,NULL),(2,NULL),(3,'featured_ny_news'),(4,'featured_ny_plans'),(5,'new_experiences');
      INSERT INTO push_campaigns(id,audience,language) VALUES (6,'members','es'),(7,'free','en');
    `);
    const estimate = await campaigns.audience();
    assert.equal(estimate.eligible, 2);
    assert.equal(estimate.available, 2, 'Three previous campaigns and a pending message do not consume availability');
    assert.equal(estimate.frequencyHours, 0);
    assert.equal(estimate.dailyLimit, 0);
    for (const id of [1,2,3,4,5]) {
      assert.equal((await campaigns.start(id)).recipients, 2, `Campaign ${id} reaches all opted-in recipients`);
      assert.equal(await campaigns.start(id), null, 'Starting the same campaign twice does not enqueue it again');
    }
    for (const [id,userId] of [[6,1],[7,2]]) {
      assert.equal((await campaigns.start(id)).recipients, 1);
      assert.deepEqual((await client.query('SELECT user_id FROM push_messages WHERE campaign_id=$1',[id])).rows, [{user_id:userId}]);
    }
    assert.equal((await client.query('SELECT count(*)::int AS n FROM push_messages WHERE campaign_id BETWEEN 1 AND 7')).rows[0].n,12);
    assert.equal((await campaigns.audience()).available,2);
  } finally {
    db.query = originalQuery; db.connect = originalConnect;
    await client.end();
    await db.end();
  }
});
