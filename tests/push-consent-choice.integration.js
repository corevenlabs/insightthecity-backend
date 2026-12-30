const { test, after } = require('node:test');
const assert = require('node:assert/strict');
if (process.env.DB_DATABASE !== 'itc_crm_test' || process.env.DB_HOST !== '127.0.0.1') throw Error('Isolated database only');
const db = require('../config/db');
const push = require('../services/push-notifications.service');
const users = require('../services/users.service');
after(() => db.end());

test('promotional invitation remembers explicit yes and not now, independently of phone registration', async () => {
  const ids = [];
  const preferences = async id => users.publicUser(await users.findById(id)).notification_preferences;
  const events = async id => (await db.query('SELECT preference, granted, text_version FROM push_consent_events WHERE user_id=$1 ORDER BY id', [id])).rows;
  try {
    for (const language of ['es', 'en', 'pt']) {
      const id = (await db.query('INSERT INTO users(email,name,language) VALUES($1,$2,$3) RETURNING id', [`${language}-${Date.now()}@notice-choice.test`, 'Consent test', language])).rows[0].id;
      ids.push(id);
      assert.deepEqual(await preferences(id), { account: true, promotions: false, promotionsChoiceMade: false, cityNoticeRound: 'city-events-2026-12-r2', cityNoticeAnswered: false, saved: false, savedSync: false });
      await push.setPreferences(id, { promotions: false, textVersion: 'city-events-2026-12' });
      assert.equal((await preferences(id)).promotionsChoiceMade, true);
      assert.equal((await preferences(id)).promotions, false);
      const firstDate = (await db.query('SELECT push_promotions_changed_at FROM users WHERE id=$1', [id])).rows[0].push_promotions_changed_at;
      await push.setPreferences(id, { promotions: false, textVersion: 'city-events-2026-12' });
      assert.equal((await db.query('SELECT push_promotions_changed_at FROM users WHERE id=$1', [id])).rows[0].push_promotions_changed_at.getTime(), firstDate.getTime());
      assert.equal((await events(id)).length, 1);
      await push.setPreferences(id, { promotions: true, textVersion: 'city-events-2026-12' });
      assert.equal((await preferences(id)).promotions, true);
      await push.setPreferences(id, { promotions: false, textVersion: 'city-events-2026-12' });
      assert.deepEqual(await events(id), [
        { preference: 'promotions', granted: false, text_version: 'city-events-2026-12' },
        { preference: 'promotions', granted: true, text_version: 'city-events-2026-12' },
        { preference: 'promotions', granted: false, text_version: 'city-events-2026-12' },
      ]);
      assert.equal((await preferences(id)).saved, false);
      assert.equal((await preferences(id)).account, true);
      assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM push_messages WHERE user_id=$1', [id])).rows[0].n, 0);
    }
    // Previously opted-in accounts without a timestamp still count as having chosen.
    await db.query('UPDATE users SET push_promotions=TRUE,push_promotions_changed_at=NULL WHERE id=$1', [ids[0]]);
    assert.equal((await preferences(ids[0])).promotionsChoiceMade, true);
  } finally {
    await db.query('DELETE FROM users WHERE id=ANY($1::int[])', [ids]);
  }
});
