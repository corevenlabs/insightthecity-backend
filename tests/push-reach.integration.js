const { test, after } = require('node:test');
const assert = require('node:assert/strict');
if (process.env.DB_DATABASE !== 'itc_crm_test' || process.env.DB_HOST !== '127.0.0.1') throw Error('Isolated database only');
const db = require('../config/db');
const campaigns = require('../services/push-campaigns.service');
after(() => db.end());

test('reach counts active accounts with a linked phone, per platform and switch', async () => {
  await db.query("DELETE FROM users WHERE email LIKE '%@push-reach.test'");
  const before = await campaigns.reach();
  const user = async (name, values, platforms = []) => {
    const id = (await db.query(`INSERT INTO users(email,name,is_premium,is_active,push_promotions,push_saved_reminders,push_account_notices)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [`${name}@push-reach.test`, name, !!values.premium, values.active !== false,
      !!values.promotions, !!values.saved, values.account !== false])).rows[0].id;
    for (const [i, platform] of platforms.entries()) {
      await db.query('INSERT INTO push_tokens(token,user_id,platform,last_seen_at) VALUES($1,$2,$3,$4)',
        [`ExponentPushToken[reach-${name}-${i}]`, id, platform, values.old ? new Date(Date.now() - 40 * 86400_000) : new Date()]);
    }
  };
  try {
    await user('both', { premium: true, promotions: true, saved: true }, ['ios', 'android']);
    await user('ios', { account: false }, ['ios', 'ios']);
    await user('android', { old: true }, ['android']);
    await user('nodevice', { promotions: true, premium: true });
    await user('inactive', { active: false, promotions: true }, ['ios']);
    const now = await campaigns.reach();
    const diff = Object.fromEntries(Object.keys(now).map((key) => [key, now[key] - before[key]]));
    assert.deepEqual(diff, {
      accounts: 4, withDevice: 3, ios: 2, android: 2, seen30Days: 2, members: 1, membersTotal: 2,
      accountNotices: 2, savedReminders: 1, promotions: 1, promotionsWithoutDevice: 1,
    });
  } finally {
    await db.query("DELETE FROM users WHERE email LIKE '%@push-reach.test'");
  }
});
