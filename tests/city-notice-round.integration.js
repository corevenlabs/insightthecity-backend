const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
if (process.env.DB_DATABASE !== 'itc_crm_test' || process.env.DB_HOST !== '127.0.0.1') throw Error('Isolated database only');
const db = require('../config/db');
const push = require('../services/push-notifications.service');
const users = require('../services/users.service');
const { CITY_NOTICE_ROUND } = require('../services/city-notice-round');
after(() => db.end());

test('a new invitation round preserves consent, records a repeated refusal once and survives migrations', async () => {
  const ids = [];
  const prefs = async id => users.publicUser(await users.findById(id)).notification_preferences;
  const events = async id => (await db.query('SELECT id,preference,granted,text_version,created_at FROM push_consent_events WHERE user_id=$1 ORDER BY id', [id])).rows;
  try {
    await db.query(fs.readFileSync('database/city-notice-round.sql', 'utf8'));
    for (const language of ['es', 'en', 'pt']) {
      const id = (await db.query('INSERT INTO users(email,name,language,session_version,is_premium) VALUES($1,$2,$3,8,TRUE) RETURNING id', [`${language}-${Date.now()}@notice-round.test`, 'Invitation test', language])).rows[0].id;
      ids.push(id);
      await push.setPreferences(id, { promotions: false, textVersion: 'city-events-2026-12' });
      const legacy = await events(id);
      assert.equal(legacy.length, 1);
      assert.equal((await prefs(id)).promotionsChoiceMade, true);
      assert.equal((await prefs(id)).cityNoticeRound, CITY_NOTICE_ROUND);
      assert.equal((await prefs(id)).cityNoticeAnswered, false);
      assert.equal((await prefs(id)).promotions, false);
      await Promise.all([
        push.setPreferences(id, { promotions: false, textVersion: CITY_NOTICE_ROUND }),
        push.setPreferences(id, { promotions: false, textVersion: CITY_NOTICE_ROUND }),
      ]);
      assert.equal((await prefs(id)).cityNoticeAnswered, true);
      assert.equal((await prefs(id)).promotions, false);
      const declined = await events(id);
      assert.equal(declined.length, 2);
      assert.deepEqual(declined[0], legacy[0]);
      assert.equal(declined[1].text_version, CITY_NOTICE_ROUND);
      assert.equal(declined[1].granted, false);
      await db.query(fs.readFileSync('database/city-notice-round.sql', 'utf8'));
      await db.query(fs.readFileSync('database/city-notice-round.sql', 'utf8'));
      assert.equal((await prefs(id)).cityNoticeAnswered, true);
      assert.equal((await events(id)).length, 2);
      await push.setPreferences(id, { account: true, promotions: true, saved: false, textVersion: CITY_NOTICE_ROUND });
      assert.equal((await prefs(id)).promotions, true);
      assert.equal((await prefs(id)).cityNoticeAnswered, true);
      await push.setPreferences(id, { promotions: false, textVersion: CITY_NOTICE_ROUND });
      assert.equal((await prefs(id)).promotions, false);
      assert.equal((await prefs(id)).cityNoticeAnswered, true);
      const state = (await db.query('SELECT session_version,is_premium FROM users WHERE id=$1', [id])).rows[0];
      assert.deepEqual(state, { session_version: 8, is_premium: true });
      assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM push_messages WHERE user_id=$1', [id])).rows[0].n, 0);
    }
  } finally { await db.query('DELETE FROM users WHERE id=ANY($1::int[])', [ids]); }
});
