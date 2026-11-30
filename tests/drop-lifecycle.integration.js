const {test,after}=require('node:test'),assert=require('node:assert/strict');
if(process.env.DB_DATABASE!=='itc_crm_test'||!['127.0.0.1','localhost'].includes(process.env.DB_HOST))throw Error('Use isolated local test database');
process.env.JWT_SECRET='drop-local-test-only';
const db=require('../config/db'),D=require('../services/drop-offer'),S=require('../services/drop-redemptions');
const realNow=Date.now,base=Date.now();let now=base;Date.now=()=>now;
const offer=extra=>D.normalize({enabled:true,startsAt:new Date(base-60000).toISOString(),endsAt:new Date(base+7*86400000).toISOString(),label:'30% menos esta semana',details:'Solo entradas seleccionadas',action:'external',access:'premium',url:'https://example.invalid/promo?coupon=DROP30',privateCode:'DROP30',normalPriceCents:10000,priceCents:7000,currency:'usd',inventoryMode:'limited',total:1,perUser:1,...extra});
const save=(id,d)=>db.query('UPDATE experiences SET drop_offer=$2::jsonb WHERE id=$1',[id,JSON.stringify(d)]);
let users=[];
test('isolated Drop lifecycle preserves the regular publication and enforces all redemption boundaries',async t=>{
 await db.query('TRUNCATE users,experiences CASCADE');
 for(let i=0;i<3;i++)users.push((await db.query('INSERT INTO users(email,name,is_active,is_premium) VALUES($1,$2,true,$3) RETURNING id',[`drop${i}@example.invalid`,`Test ${i}`,i<2])).rows[0].id);
 await db.query("INSERT INTO experiences(id,title,category,is_published,access,benefit_action,benefit_url,member_benefit) VALUES('drop-test','Permanent business','FOOD',true,'premium','external','https://example.invalid/regular','Regular offer')");
 await t.test('the published Drop is visible before start but cannot be claimed',async()=>{
  const d=offer({startsAt:new Date(base+86400000).toISOString()});await save('drop-test',d);const row=await S.load('drop-test');assert.equal(D.publicOffer(row.drop_offer).phase,'scheduled');await assert.rejects(()=>S.access(row.id,users[0],'https://itc.example.invalid'),e=>e.status===409);await assert.rejects(()=>S.issue(row.id,users[0]),e=>e.status===409);
 });
 let grant;
 await t.test('only an eligible member gets a fresh signed link; secrets are not in public metadata',async()=>{
  await save('drop-test',offer());await assert.rejects(()=>S.access('drop-test',null,'https://itc.example.invalid'),e=>e.status===403);await assert.rejects(()=>S.access('drop-test',users[2],'https://itc.example.invalid'),e=>e.status===403);
  const result=await S.access('drop-test',users[0],'https://itc.example.invalid');assert.equal(result.privateCode,'DROP30');grant=new URL(result.url).searchParams.get('grant');assert.equal(await S.destination('drop-test',grant),'https://example.invalid/promo?coupon=DROP30');assert.doesNotMatch(JSON.stringify(D.publicOffer((await S.load('drop-test')).drop_offer)),/DROP30|coupon=|example.invalid/);
 });
 await t.test('logout, membership changes and offer edits invalidate old external grants',async()=>{
  await db.query('UPDATE users SET session_version=session_version+1 WHERE id=$1',[users[0]]);await assert.rejects(()=>S.destination('drop-test',grant),e=>e.status===403);
  const result=await S.access('drop-test',users[0],'https://itc.example.invalid');grant=new URL(result.url).searchParams.get('grant');await db.query('UPDATE users SET is_premium=false WHERE id=$1',[users[0]]);await assert.rejects(()=>S.destination('drop-test',grant),e=>e.status===403);await db.query('UPDATE users SET is_premium=true WHERE id=$1',[users[0]]);
  await save('drop-test',offer({priceCents:6000}));await assert.rejects(()=>S.destination('drop-test',grant),e=>e.status===403);
 });
 await t.test('one available QR is not oversold by concurrent requests; it can only be redeemed once',async()=>{
  await save('drop-test',offer({action:'qr',endsAt:new Date(base+2*3600000).toISOString()}));
  const results=await Promise.allSettled([S.issue('drop-test',users[0]),S.issue('drop-test',users[1])]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);const win=results.find(x=>x.status==='fulfilled').value;assert.ok(new Date(win.expires_at).getTime()<=base+2*3600000);assert.equal(S.state(await S.find(win.token)),'valid');const redeems=await Promise.all([S.redeem(win.token),S.redeem(win.token)]);assert.equal(redeems.filter(Boolean).length,1);assert.equal(S.state(await S.find(win.token)),'redeemed');
 });
 await t.test('free QR requires a valid account but does not require a paid membership',async()=>{
  await save('drop-test',offer({action:'qr',access:'free',privateCode:'',inventoryMode:'unlimited'}));await assert.rejects(()=>S.issue('drop-test',null),e=>e.status===401);const r=await S.issue('drop-test',users[2]);assert.equal(S.state(await S.find(r.token)),'valid');await save('drop-test',offer({action:'qr',access:'free',privateCode:'',inventoryMode:'unlimited',priceCents:6000}));assert.equal(S.state(await S.find(r.token)),'paused');assert.equal(await S.redeem(r.token),false);
 });
 await t.test('at the end promo access stops while the normal price, URL and publication remain intact',async()=>{
  await save('drop-test',offer());const r=await S.access('drop-test',users[0],'https://itc.example.invalid');const token=new URL(r.url).searchParams.get('grant');now=base+7*86400000;
  await assert.rejects(()=>S.destination('drop-test',token));const row=(await db.query("SELECT * FROM experiences WHERE id='drop-test'")).rows[0];assert.equal(D.phase(row.drop_offer),'ended');assert.equal(row.is_published,true);assert.equal(row.benefit_url,'https://example.invalid/regular');assert.equal(row.member_benefit,'Regular offer');assert.equal(row.drop_offer.normalPriceCents,10000);now=base;
 });
});
after(()=>{Date.now=realNow;return db.end();});

test('HTTP endpoints keep the private config staff-only and require authentication for QR',async()=>{
 const express=require('express'),jwt=require('jsonwebtoken');
 const app=express();app.use(express.json());app.use(require('../routes/drops.routes'));app.use('/api/experiences',require('../routes/experiences.routes'));app.use(require('../middleware/manejadorErrores'));
 const admin=(await db.query("INSERT INTO admins(name,email,password_hash,role) VALUES('Drop admin','drops-admin@example.invalid','local-only','admin') RETURNING id")).rows[0];
 const token=jwt.sign({id:admin.id,type:'staff'},process.env.JWT_SECRET);
 const user=jwt.sign({id:users[0],type:'user',sv:1},process.env.JWT_SECRET);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try {
 const base='http://127.0.0.1:'+server.address().port;
 const api=async(path,auth,method='GET',body)=>{const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,body:await r.json()};};
 const body={title:'Drop route fixture',tags:['FOOD'],region:'NY',access:'premium',description:'Regular restaurant description',images:[1,2,3,4].map(n=>'https://example.invalid/'+n+'.jpg'),isPublished:true,memberBenefit:'Regular offer',benefitAction:'external',benefitUrl:'https://example.invalid/regular',dropOffer:offer()};
 const created=await api('/api/experiences',token,'POST',body);assert.equal(created.status,201,JSON.stringify(created.body));assert.equal(created.body.dropOffer.privateCode,'DROP30');const id=created.body.id;
 const publicView=await api('/api/experiences/'+id+'?lang=es');assert.equal(publicView.status,200);assert.equal(publicView.body.drop.phase,'active');assert.doesNotMatch(JSON.stringify(publicView.body),/DROP30|dropOffer|\/promo/);
 const staff=await api('/api/experiences/'+id+'?view=admin',token);assert.equal(staff.status,200);assert.equal(staff.body.dropOffer.privateCode,'DROP30');assert.equal(staff.body.dropStats.redeemed,0);
 const unsafe=await api('/api/experiences/'+id,token,'PUT',{...body,description:'Use DROP30'});assert.equal(unsafe.status,400);assert.equal((await api('/api/experiences/'+id)).body.description,body.description,'failed save rolls back public text');
 const claim=await api('/api/drops/'+id+'/access',user);assert.equal(claim.status,200);assert.equal(claim.body.privateCode,'DROP30');assert.equal((await api('/api/drops/'+id+'/access')).status,403);
 assert.equal((await api('/api/drops/'+id+'/code',null,'POST')).status,401);
 } finally {await new Promise(r=>server.close(r));}
});
