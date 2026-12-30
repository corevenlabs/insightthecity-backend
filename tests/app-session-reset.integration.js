const { test, after } = require('node:test');
const assert = require('node:assert/strict');
if (process.env.DB_DATABASE !== 'itc_crm_test' || process.env.DB_HOST !== '127.0.0.1') throw Error('Isolated database only');
process.env.JWT_SECRET = 'isolated-session-revocation-test-only';
const db = require('../config/db');
const bcrypt = require('bcryptjs');
const fs = require('node:fs');
const users = require('../services/users.service');
const { requireUserAuth } = require('../middleware/auth');
const { revokeAppUserSessions } = require('../scripts/revoke-city-notice-sessions.cjs');
after(() => db.end());
const OP = 'test-city-notification-session-reset';
async function accepted(token) {
  const res = { status(code) { this.code = code; return this; }, json() {} };
  let passed = false;
  await requireUserAuth({ headers: { authorization: `Bearer ${token}` } }, res, () => { passed = true; });
  return { passed, code: res.code };
}
test('app session reset rejects old sessions once, preserves accounts and lets email, Apple and Google sign in again', async () => {
  const ids = [];
  try {
    await db.query(fs.readFileSync('database/app-session-operations.sql', 'utf8'));
    await db.query('DELETE FROM app_session_operations WHERE operation_id=$1', [OP]);
    const passwordHash = await bcrypt.hash('Isolated-test-password', 4);
    for (const [name, active, premium] of [['paid', true, true], ['free', true, false], ['inactive', false, true]]) {
      const row = (await db.query('INSERT INTO users(email,name,password_hash,is_active,is_premium,session_version,push_promotions) VALUES($1,$2,$3,$4,$5,7,FALSE) RETURNING *', [`${name}@session-reset.test`, name, passwordHash, active, premium])).rows[0];
      ids.push(row.id);
    }
    const adminBefore = (await db.query('SELECT id,session_version FROM admins ORDER BY id')).rows;
    const old = await users.findByEmail('paid@session-reset.test');
    const oldToken = users.signToken(old);
    assert.equal((await accepted(oldToken)).passed, true);
    const first = await revokeAppUserSessions(db, OP);
    assert.equal(first.applied, true);
    assert.equal(first.alreadyApplied, false);
    assert.ok(first.affectedAccounts >= 2);
    assert.deepEqual(await accepted(oldToken), { passed: false, code: 401 });
    const after = (await db.query('SELECT name,is_active,is_premium,password_hash,push_promotions,session_version FROM users WHERE id=ANY($1::int[]) ORDER BY id', [ids])).rows;
    assert.deepEqual(after.map(x => [x.name,x.is_active,x.is_premium,x.push_promotions,x.session_version]), [
      ['paid', true, true, false, 8], ['free', true, false, false, 8], ['inactive', false, true, false, 7],
    ]);
    assert.ok(after.every(x => x.password_hash === passwordHash));
    assert.deepEqual((await db.query('SELECT id,session_version FROM admins ORDER BY id')).rows, adminBefore);
    const fresh = await users.login('paid@session-reset.test', 'Isolated-test-password');
    assert.equal((await accepted(fresh.token)).passed, true);
    const current = await users.findByEmail('paid@session-reset.test');
    for (const [apple, google] of [['test-apple', null], [null, 'test-google']]) assert.equal((await accepted(users.signToken(current, apple, google))).passed, true);
    const repeated = await revokeAppUserSessions(db, OP);
    assert.equal(repeated.applied, false);
    assert.equal(repeated.alreadyApplied, true);
    assert.equal((await accepted(fresh.token)).passed, true);
    assert.equal((await users.findByEmail('paid@session-reset.test')).session_version, 8);
  } finally {
    await db.query('DELETE FROM app_session_operations WHERE operation_id=$1', [OP]);
    await db.query('DELETE FROM users WHERE id=ANY($1::int[])', [ids]);
  }
});
test('a failed write rolls back the operation instead of leaving partially revoked sessions', async () => {
  const calls = [];
  const connection = { query: async sql => { calls.push(sql); if (sql.startsWith('SELECT performed_at')) return { rows: [] }; if (sql.startsWith('UPDATE users')) throw Error('local write failure'); return { rows: [] }; }, release() { calls.push('release'); } };
  await assert.rejects(revokeAppUserSessions({ connect: async () => connection }, OP));
  assert.ok(calls.includes('ROLLBACK'));
  assert.ok(!calls.includes('COMMIT'));
  assert.equal(calls.at(-1), 'release');
});
