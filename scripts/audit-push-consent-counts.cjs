// Aggregate-only audit. No identities, tokens, message text, sends or writes.
const db=require('../config/db');
(async()=>{
 const client=await db.connect();
 try{
  await client.query('BEGIN READ ONLY');
  const rows=await client.query(`WITH accounts AS (
   SELECT u.is_active,u.push_promotions,
    EXISTS(SELECT 1 FROM push_tokens t WHERE t.user_id=u.id) AS device_registered,
    EXISTS(SELECT 1 FROM account_deletions d WHERE d.user_id=u.id AND d.status='pending') AS deleting
   FROM users u
  ) SELECT count(*) FILTER(WHERE is_active)::int AS active_accounts,
    count(*) FILTER(WHERE is_active AND push_promotions)::int AS promotions_enabled,
    count(*) FILTER(WHERE is_active AND device_registered)::int AS accounts_with_registered_device,
    count(*) FILTER(WHERE is_active AND device_registered AND NOT push_promotions)::int AS device_registered_without_promotions,
    count(*) FILTER(WHERE is_active AND push_promotions AND NOT device_registered)::int AS promotions_without_registered_device,
    count(*) FILTER(WHERE is_active AND push_promotions AND device_registered AND NOT deleting)::int AS eligible_promotional_recipients
   FROM accounts`);
  console.log(JSON.stringify({readOnly:true,aggregateOnly:true,checkedAt:new Date().toISOString(),counts:rows.rows[0]}));
 }finally{await client.query('ROLLBACK');client.release();}
})().catch(e=>{console.error('Read-only count failed:',e.code||'query_failed');process.exitCode=1;}).finally(()=>db.end());
