const {test}=require('node:test'),assert=require('node:assert/strict'),offer=require('../services/drop-offer');
const start=Date.parse('2026-12-02T15:00:00Z'),end=start+7*86400000;
const config=extra=>({enabled:true,startsAt:new Date(start).toISOString(),endsAt:new Date(end).toISOString(),label:'30% menos por una semana',details:'Válido en tienda',action:'external',access:'premium',url:'https://example.com/sale?code=SECRET30',privateCode:'SECRET30',normalPriceCents:10000,priceCents:7000,currency:'usd',inventoryMode:'unlimited',total:null,perUser:1,...extra});
test('scheduled, active and ended have exact boundaries; base experience need not change',()=>{
 const d=offer.normalize(config());assert.equal(offer.phase(d,start-1),'scheduled');assert.equal(offer.phase(d,start),'active');assert.equal(offer.phase(d,end-1),'active');assert.equal(offer.phase(d,end),'ended');assert.equal(offer.phase({...d,enabled:false},start),'disabled');
});
test('public metadata never exposes the link or private discount code, including after expiry',()=>{
 const d=offer.normalize(config());for(const now of [start-1,start,end]){const view=offer.publicOffer(d,now);assert.equal(view.normalPriceCents,10000);assert.equal(view.priceCents,7000);assert.doesNotMatch(JSON.stringify(view),/SECRET30|example.com|privateCode/);}
});
test('invalid dates, prices, access and secret placement are rejected before saving',()=>{
 for(const x of [{startsAt:null},{endsAt:config().startsAt},{priceCents:10000},{priceCents:null},{url:'javascript:alert(1)'},{access:'admin'},{access:'free'},{label:'Use SECRET30 now'},{action:'crypto'},{inventoryMode:'limited',total:0},{perUser:0}])assert.throws(()=>offer.normalize(config(x)));
 assert.doesNotThrow(()=>offer.normalize(config({normalPriceCents:null,priceCents:null})));assert.doesNotThrow(()=>offer.normalize(config({access:'free',privateCode:''})));
 const qr=offer.normalize(config({action:'qr'}));assert.equal(qr.url,'');assert.equal(qr.privateCode,'');
});
test('version changes invalidate old accesses, while public localization is independent',()=>{
 const d=offer.normalize(config());assert.notEqual(offer.version(d),offer.version({...d,priceCents:6000}));assert.notEqual(offer.version(d),offer.version({...d,endsAt:new Date(end+60000).toISOString()}));assert.equal(offer.version(d),offer.version({...d}));
});

test('private Drop codes cannot be copied into any public experience field',()=>{
 const d=offer.normalize(config());
 for(const key of ['title','description','recommendation','member_benefit','card_benefit','includes','tags'])assert.throws(()=>offer.assertPublicFields(d,{[key]:['Use SECRET30']}));
 assert.doesNotThrow(()=>offer.assertPublicFields(d,{title:'Regular business',description:'See the offer with your membership'}));
});

test('existing Drops stay published by default; only explicit withdrawal retires them at the end',()=>{
 const expiry=require('../services/drop-publication-expiry');
 const legacy=offer.normalize(config());assert.equal(legacy.afterEnd,undefined);assert.equal(expiry.shouldWithdraw(legacy,end),false);
 const keep=offer.normalize(config({afterEnd:'keep'}));assert.equal(expiry.shouldWithdraw(keep,end),false);
 const retire=offer.normalize(config({afterEnd:'unpublish'}));assert.equal(expiry.shouldWithdraw(retire,end-1),false);assert.equal(expiry.shouldWithdraw(retire,end),true);assert.equal(expiry.shouldWithdraw({...retire,enabled:false},end),false);
 assert.throws(()=>offer.normalize(config({afterEnd:'delete'})),e=>e.status===400);
 assert.equal(offer.version(legacy),offer.version(retire),'editorial policy alone must not invalidate existing QR or links');
 assert.doesNotMatch(JSON.stringify(offer.publicOffer(retire,start)),/afterEnd/);
});
