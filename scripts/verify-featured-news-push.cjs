// Read-only production verification. Never invokes a queue, worker, push transport or payment API.
const db=require('../config/db'),news=require('../services/featured-news-push.service'),source=require('../services/news.service');
(async()=>{
 const now=new Date();
 const rows=(await db.query("SELECT kind,enabled,enabled_since,last_checked_at,last_error FROM push_automations WHERE kind IN ('featured_ny_news','featured_ny_plans') ORDER BY kind")).rows;
 if(rows.length!==2||rows.some(x=>!x.enabled_since))throw Error('Featured article automation settings are missing');
 const posts=await source.featuredNewsPosts();
 const announced=new Set((await db.query('SELECT post_id FROM push_news_announced_posts')).rows.map(x=>x.post_id));
 console.log(JSON.stringify({readOnly:true,checkedAt:now.toISOString(),timezone:news.ZONE,sourceCategory:2819,freshWordPressPosts:posts.length,settings:rows.map(row=>({...row,sendHour:news.SPECS[row.kind].hour,section:news.SPECS[row.kind].section,unannouncedNewPosts:posts.filter(p=>news.eligiblePost(p,row.kind,row.enabled_since,now)&&!announced.has(p.article.id)).length})),slots:(await db.query('SELECT kind,slot_date,status,post_id,campaign_id FROM push_news_slots ORDER BY slot_date DESC LIMIT 6')).rows},null,2));
})().catch(error=>{console.error('Featured article verification failed:',error.code||'source_or_configuration_unavailable');process.exitCode=1;}).finally(()=>db.end());
