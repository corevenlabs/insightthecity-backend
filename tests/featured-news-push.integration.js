const {test,after}=require('node:test'),assert=require('node:assert/strict');
if(process.env.DB_DATABASE!=='itc_crm_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Isolated local database only');
const db=require('../config/db'),news=require('../services/featured-news-push.service'),campaigns=require('../services/push-campaigns.service'),push=require('../services/push-notifications.service'),store=require('../services/news-store.service');
const start=new Date('2026-11-21T16:00:00Z'),later=new Date('2026-11-21T21:00:00Z'),since='2026-11-20T00:00:00Z';
const post=(id,categories,date='2026-11-21T15:00:00Z')=>({article:{id,title:`Noticia ${id}`,excerpt:'Detalles comprobados de la publicación.',date:date.slice(0,-1),contentHtml:'<p>Contenido original</p>',link:`https://example.invalid/${id}`},categories:[2819,...categories],publishedAt:date,status:'publish'});
const translate=async(record,language)=>({...record,title:(language==='es'?'':language+' ')+record.title});
const sent=[];let time=start;
const previousTransport=push.setTransport(async(_url,messages)=>{sent.push(...messages);return{status:200,data:{data:messages.map((_m,i)=>({status:'ok',id:`news-ticket-${sent.length}-${i}`}))}}});
const originalValidation=news.validateDelivery;
after(async()=>{push.setTransport(previousTransport);news.validateDelivery=originalValidation;await db.end();});
async function reset(){
 await db.query('TRUNCATE push_news_slots,push_news_announced_posts,push_campaigns CASCADE');
 await db.query("INSERT INTO push_automations(kind,enabled) VALUES('featured_ny_news',FALSE),('featured_ny_plans',FALSE) ON CONFLICT DO NOTHING");
 await db.query('UPDATE push_automations SET enabled=FALSE');
 await db.query("UPDATE push_automations SET enabled=TRUE,enabled_since=$1,last_error=NULL WHERE kind IN ('featured_ny_news','featured_ny_plans')",[since]);
 sent.length=0;time=start;
}
function service(posts){return news.createService({fetchPosts:async()=>posts,translator:translate});}
async function deliver(row,svc,at=start){
 time=at;news.validateDelivery=c=>svc.validateDelivery(c,time);
 await db.query("UPDATE push_campaigns SET scheduled_at=NOW()-INTERVAL '1 second' WHERE id=$1",[row.campaign]);
 await campaigns.runDue({campaignId:row.campaign});return campaigns.get(row.campaign);
}
test('featured web stories use exactly two section slots with durable deduplication and existing push consent',async t=>{
 await db.query('TRUNCATE users CASCADE');
 for(const [name,language,optin] of [['member','es',true],['reader','en',true],['quiet','pt',false]]){
  const user=(await db.query('INSERT INTO users(name,email,language,is_active,is_premium,push_promotions) VALUES($1,$2,$3,true,$4,$5) RETURNING id',[name,name+'@featured-news.test',language,name==='member',optin])).rows[0];
  await db.query("INSERT INTO push_tokens(user_id,token,platform) VALUES($1,$2,'ios')",[user.id,`ExponentPushToken[${name.padEnd(22,'x')}]`]);
 }
 await t.test('activation excludes the archive and empty slots send nothing',async()=>{
  await reset();const svc=service([post(100,[58],'2026-10-27T10:00:00Z')]);assert.equal(await svc.queue('featured_ny_news',start),null);assert.equal((await db.query('SELECT status FROM push_news_slots')).rows[0].status,'empty');assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM push_campaigns')).rows[0].n,0);assert.equal(sent.length,0);
 });
 await t.test('upstream failure does not consume a slot and can recover without using stale copies',async()=>{
  await reset();const broken=news.createService({fetchPosts:async()=>{throw Error('wordpress unavailable')},translator:translate});await assert.rejects(()=>broken.queue('featured_ny_news',start));assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM push_news_slots')).rows[0].n,0);assert.equal((await db.query("SELECT last_error FROM push_automations WHERE kind='featured_ny_news'")).rows[0].last_error,'source_or_processing_unavailable');
  assert.ok(await service([post(101,[58])]).queue('featured_ny_news',start));
 });
 await t.test('overlapping workers create one campaign and preserve the article for the existing detail',async()=>{
  await reset();let reads=0;const svc=news.createService({fetchPosts:async()=>{reads++;return[post(102,[58]),post(103,[84])]},translator:translate});
  const results=await Promise.all([svc.queue('featured_ny_news',start),svc.queue('featured_ny_news',start),svc.queue('featured_ny_news',start)]);assert.equal(results.filter(Boolean).length,1);assert.equal(reads,1);assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM push_campaigns')).rows[0].n,1);assert.equal((await store.post(102)).contentHtml,'<p>Contenido original</p>');assert.equal(await svc.queue('featured_ny_news',start),null);
 });
 await t.test('11:00 and 16:00 both deliver despite the manual 12-hour interval, each to its exact article',async()=>{
  await reset();const svc=service([post(104,[58,84]),post(105,[84],'2026-11-21T20:00:00Z')]);
  const first=await svc.queue('featured_ny_news',start);assert.equal((await deliver(first,svc,start)).stats.sent,2);
  const second=await svc.queue('featured_ny_plans',later);assert.equal(second.post,105,'article 104 cannot repeat across sections');assert.equal((await deliver(second,svc,later)).stats.sent,2);assert.equal(sent.length,4);
  assert.ok(sent.every(m=>!m.to.includes('quiet')));assert.equal(sent.filter(m=>m.title.startsWith('en ')).length,2);
  assert.ok(sent.slice(0,2).every(m=>m.data.url.startsWith('/news-detail?id=104&source=ny-al-dia')));assert.ok(sent.slice(2).every(m=>m.data.url.startsWith('/news-detail?id=105&source=que-hacer')));
  await assert.rejects(()=>campaigns.update(first.campaign,{name:'Unsafe edit'},{}),e=>e.status===409);
 });
 await t.test('daily cap reserves pending recipients under concurrent campaigns',async()=>{
  await reset();const svc=service([post(106,[58]),post(107,[84],'2026-11-21T20:00:00Z')]);
  const a=await svc.queue('featured_ny_news',start),b=await svc.queue('featured_ny_plans',later);
  await db.query('UPDATE push_campaigns SET scheduled_at=NOW()');
  const c=(await db.query("INSERT INTO push_campaigns(name,copy,url,status,scheduled_at) VALUES('Manual',$1,'/home','scheduled',NOW()) RETURNING id",[{es:{title:'Manual',body:'Noticia manual'}}])).rows[0];
  const rows=await Promise.all([campaigns.start(a.campaign),campaigns.start(b.campaign),campaigns.start(c.id)]);assert.equal(rows.reduce((n,r)=>n+r.recipients,0),4,'two recipient slots each for two opted-in accounts');
  assert.ok((await db.query("SELECT user_id,COUNT(*)::int AS n FROM push_messages WHERE campaign_id IS NOT NULL GROUP BY user_id")).rows.every(r=>r.n<=2));
 });
 await t.test('retries never send outside the original hour, and removed or disabled content is canceled',async()=>{
  for(const reason of ['expired','removed','disabled']){
   await reset();const svc=service([post(108,[58])]),row=await svc.queue('featured_ny_news',start);
   let validation=svc,at=start;
   if(reason==='expired')at=new Date('2026-11-21T17:00:00Z');
   if(reason==='removed')validation=service([]);
   if(reason==='disabled')await db.query("UPDATE push_automations SET enabled=FALSE WHERE kind='featured_ny_news'");
   const result=await deliver(row,validation,at);assert.equal(result.status,'canceled');assert.equal(sent.length,0);
  }
 });
 await t.test('a late opt-out is respected and edited posts never generate a second notification',async()=>{
  await reset();const svc=service([post(109,[58])]),row=await svc.queue('featured_ny_news',start);await db.query('UPDATE push_campaigns SET scheduled_at=NOW()');await campaigns.start(row.campaign);await db.query("UPDATE users SET push_promotions=FALSE WHERE email LIKE '%@featured-news.test'");await deliver(row,svc,start);assert.equal(sent.length,0);
  await db.query("UPDATE users SET push_promotions=TRUE WHERE email NOT LIKE 'quiet@%'");
  const edited=post(109,[58]);edited.article.title='Edited title';const tomorrow=new Date('2026-11-22T16:00:00Z');assert.equal(await service([edited]).queue('featured_ny_news',tomorrow),null);assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM push_campaigns')).rows[0].n,1);
 });
 await t.test('the existing worker runs the section slot, while source delivery failures expire instead of sending late',async()=>{
  await reset();const svc=service([post(110,[58])]);const automations=require('../services/push-automations.service');
  const previousQueue=news.queue,previousRunDue=campaigns.runDue;
  try{news.queue=(kind,at)=>svc.queue(kind,at);campaigns.runDue=async()=>({sent:0});const result=await automations.run(start);assert.equal(result.featured_ny_news.post,110);assert.equal(result.featured_ny_plans,null);}finally{news.queue=previousQueue;campaigns.runDue=previousRunDue;}
  const id=(await db.query("SELECT id FROM push_campaigns WHERE automation='featured_ny_news'")).rows[0].id;
  const broken=news.createService({fetchPosts:async()=>{throw Error('WP outage')},translator:translate});
  const retry=await deliver({campaign:id},broken,start);assert.equal(retry.status,'sending');assert.equal(Number(retry.stats.pending),2);assert.equal(sent.length,0);
  const expired=await deliver({campaign:id},broken,new Date('2026-11-21T17:00:00Z'));assert.equal(expired.status,'canceled');assert.equal(sent.length,0);
 });

});
