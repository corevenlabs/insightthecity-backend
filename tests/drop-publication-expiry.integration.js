const {test,after}=require('node:test'),assert=require('node:assert/strict');
if(process.env.DB_HOST!=='127.0.0.1'||!['itc_order_test','itc_crm_test'].includes(process.env.DB_DATABASE))throw Error('Isolated local database required');
const db=require('../config/db'),offers=require('../services/drop-offer'),expiry=require('../services/drop-publication-expiry'),experiences=require('../services/experiences.service');
after(()=>db.end());
const now=Date.now(),config=(extra={})=>offers.normalize({enabled:true,label:'2x1',details:'En tienda',access:'premium',action:'qr',startsAt:new Date(now-3600000).toISOString(),endsAt:new Date(now-10000).toISOString(),url:'',privateCode:'',normalPriceCents:null,priceCents:null,currency:'usd',inventoryMode:'unlimited',total:null,perUser:1,...extra});
test('Drop publication expiry only withdraws explicit expired offers, preserves history and blocks stale public access',async t=>{
 await db.query('TRUNCATE experiences CASCADE');
 const configs={legacy:config(),keep:config({afterEnd:'keep'}),retire:config({afterEnd:'unpublish'}),active:config({afterEnd:'unpublish',endsAt:new Date(now+3600000).toISOString()}),disabled:config({enabled:false,afterEnd:'unpublish'}),draft:config({afterEnd:'unpublish'})};
 for(const [id,drop] of Object.entries(configs))await db.query("INSERT INTO experiences(id,title,category,access,is_published,member_benefit,benefit_action,benefit_url,drop_offer) VALUES($1::text,$1::text,'FOOD','premium',$2,'Oferta habitual','external','https://example.invalid/regular',$3::jsonb)",[id,id!=='draft',JSON.stringify(drop)]);
 const before=(await db.query('SELECT id,drop_offer,benefit_url,member_benefit,published_at FROM experiences ORDER BY id')).rows;
 await t.test('catalog immediately excludes only the explicit retired offer; panel can still edit its intact record',async()=>{
  const rows=(await experiences.list({publishedOnly:true})).rows;assert.deepEqual(rows.map(x=>x.id).sort(),['active','disabled','keep','legacy']);
  const retired=await experiences.getById('retire');assert.equal(retired.is_published,false);assert.equal(retired.member_benefit,'Oferta habitual');assert.equal(retired.benefit_url,'https://example.invalid/regular');assert.ok((await experiences.list({publishedOnly:false})).rows.some(x=>x.id==='retire'));
  const after=(await db.query('SELECT id,drop_offer,benefit_url,member_benefit,published_at FROM experiences ORDER BY id')).rows;assert.deepEqual(after,before);
 });
 await t.test('repeat expiry is idempotent and never republishes or deletes records',async()=>{assert.equal((await expiry.run()).withdrawn,0);assert.equal((await db.query('SELECT count(*)::int AS n FROM experiences')).rows[0].n,6);assert.equal((await experiences.getById('draft')).is_published,false);});
 await t.test('stale ordinary QR and external destinations cannot be used after withdrawal',async()=>{
  process.env.JWT_SECRET='isolated-expiry-test';const express=require('express'),app=express();app.get('/benefits/link/:id',require('../controllers/external-benefit-link.controller').show);app.use((e,req,res,next)=>res.status(500).json({message:e.message}));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));try{const r=await fetch('http://127.0.0.1:'+server.address().port+'/benefits/link/retire',{redirect:'manual'});assert.equal(r.status,404);assert.equal(r.headers.get('location'),null);}finally{await new Promise(r=>server.close(r));}
  const qr=await require('../services/benefits.service').issue('retire',-1);assert.equal(qr.status,404);
  await assert.rejects(()=>require('../services/drop-redemptions').load('retire'),e=>e.status===404);
 });
 await t.test('an admin can change dates and deliberately republish the preserved record',async()=>{
  const future=config({afterEnd:'unpublish',endsAt:new Date(now+86400000).toISOString()});await db.query('UPDATE experiences SET drop_offer=$2::jsonb,is_published=TRUE WHERE id=$1',['retire',JSON.stringify(future)]);assert.ok((await experiences.list({publishedOnly:true})).rows.some(x=>x.id==='retire'));
 });
});
