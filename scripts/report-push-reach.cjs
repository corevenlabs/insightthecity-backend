// Read-only production report: how many people can receive push notifications.
// Counts only; no emails, names, tokens or ids are read or printed.
const {Client}=require('pg');
(async()=>{
 const connection=new Client({host:process.env.DB_HOST,port:Number(process.env.DB_PORT),user:process.env.DB_USER,database:process.env.DB_DATABASE,password:process.env.DB_PASSWORD,ssl:false});
 await connection.connect();
 try{
  await connection.query('BEGIN READ ONLY');
  const people=(await connection.query(`WITH d AS (
     SELECT user_id, bool_or(platform='ios') AS ios, bool_or(platform='android') AS android, MAX(last_seen_at) AS seen
     FROM push_tokens GROUP BY user_id)
   SELECT COUNT(*)::int AS active_accounts,
     COUNT(d.user_id)::int AS with_device,
     COUNT(*) FILTER (WHERE d.ios)::int AS with_ios_device,
     COUNT(*) FILTER (WHERE d.android)::int AS with_android_device,
     COUNT(*) FILTER (WHERE d.seen > NOW()-INTERVAL '30 days')::int AS device_seen_last_30_days,
     COUNT(*) FILTER (WHERE d.user_id IS NOT NULL AND u.push_account_notices)::int AS account_notices_on,
     COUNT(*) FILTER (WHERE d.user_id IS NOT NULL AND u.push_saved_reminders)::int AS saved_reminders_on,
     COUNT(*) FILTER (WHERE d.user_id IS NOT NULL AND u.push_promotions)::int AS promotions_on,
     COUNT(*) FILTER (WHERE u.push_promotions)::int AS promotions_on_any_device_state,
     COUNT(*) FILTER (WHERE d.user_id IS NOT NULL AND u.is_premium)::int AS members_with_device,
     COUNT(*) FILTER (WHERE u.is_premium)::int AS members_total,
     (SELECT COUNT(*)::int FROM users WHERE is_premium) AS members_including_inactive
   FROM users u LEFT JOIN d ON d.user_id=u.id WHERE u.is_active`)).rows[0];
  const devices=(await connection.query(`SELECT platform, COUNT(*)::int AS devices FROM push_tokens GROUP BY platform ORDER BY platform`)).rows;
  console.log(JSON.stringify({readOnly:true,checkedAt:new Date().toISOString(),people,devices},null,2));
  await connection.query('ROLLBACK');
 }finally{await connection.end();}
})().catch(error=>{console.error('Push reach report failed:',error.code||error.message);process.exitCode=1;});
