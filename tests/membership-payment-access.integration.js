const {test,after}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
if(process.env.DB_DATABASE!=='itc_crm_test'||process.env.DB_HOST!=='127.0.0.1')throw Error('Isolated local database only');
process.env.JWT_SECRET='membership-access-local-test-only';
const db=require('../config/db'),stripe=require('../services/stripe.service'),mail=require('../services/mailer.service');
const alerts=require('../services/membership-payment-alert.service'),qr=require('../services/benefits.service');
const benefits=require('../services/private-benefit.service'),jwt=require('jsonwebtoken');
after(()=>db.end());
test('failed-payment access is suspended for existing accounts and invoice events; recovery restores access without a new login',async()=>{
 const prefix=crypto.randomUUID(),ids=[],experienceId='access-'+prefix;
 const make=async(status,premium,sub=null)=>{const u=(await db.query(`INSERT INTO users(email,is_active,is_premium,subscription_status,stripe_subscription_id,stripe_customer_id,stripe_billing_source)
 VALUES($1,TRUE,$2,$3,$4,'cus_access','normal') RETURNING *`,[prefix+ids.length+'@example.invalid',premium,status,sub])).rows[0];ids.push(u.id);return u;};
 const original={invoice:stripe.retrieveInvoice,subscription:stripe.retrieveSubscription,configured:mail.isConfigured,send:mail.sendEmail};
 try{
  const active=await make('active',true,'sub_access'),trial=await make('trialing',true,'sub_trial'),courtesy=await make(null,true),overdue=await make('past_due',true,'sub_overdue');
  const migration=fs.readFileSync('database/membership-payment-access.sql','utf8');
  await db.query(migration);await db.query(migration);
  for(const u of [active,trial,courtesy])assert.equal((await db.query('SELECT is_premium FROM users WHERE id=$1',[u.id])).rows[0].is_premium,true);
  const blocked=(await db.query('SELECT is_premium,subscription_synced_at FROM users WHERE id=$1',[overdue.id])).rows[0];assert.equal(blocked.is_premium,false);assert.equal(blocked.subscription_synced_at,null);
  let sub={id:'sub_access',status:'past_due',customer:'cus_access',metadata:{user_id:String(active.id)},items:{data:[{current_period_end:Math.floor(Date.now()/1000)+86400,price:{unit_amount:499,currency:'usd',recurring:{interval:'month'}}}]}};
  let invoice={id:'in_'+prefix,subscription:'sub_access',customer:'cus_access',status:'open',amount_remaining:499,currency:'usd',hosted_invoice_url:'https://invoice.stripe.com/i/local-access-test'};
  stripe.retrieveInvoice=async()=>invoice;stripe.retrieveSubscription=async()=>sub;
  mail.isConfigured=()=>false;let failureNotices=0;mail.sendEmail=async()=>{failureNotices++;};
  const token=jwt.sign({id:active.id,type:'user',sv:Number(active.session_version||0),is_premium:true},process.env.JWT_SECRET,{expiresIn:'1h'});
  const canReadPrivateBenefit=async()=>{const req={headers:{authorization:'Bearer '+token}};await benefits.optionalMember(req,{},error=>{if(error)throw error;});return Boolean(req.benefitMember);};
  await db.query("INSERT INTO experiences(id,title,category,access,benefit_action,is_published) VALUES($1,'Local membership access test','EVENTO','premium','qr',TRUE)",[experienceId]);
  assert.ok((await qr.issue(experienceId,active.id)).token);
  assert.equal(await canReadPrivateBenefit(),true);
  await alerts.handle({type:'invoice.payment_failed',data:{object:{id:invoice.id}}},'normal');
  assert.equal((await db.query('SELECT is_premium FROM users WHERE id=$1',[active.id])).rows[0].is_premium,false);
  assert.equal(await canReadPrivateBenefit(),false,'An existing JWT cannot bypass suspension');
  assert.equal((await qr.issue(experienceId,active.id)).status,403,'Suspended members cannot obtain QR benefits');
  assert.equal(failureNotices,1);
  sub={...sub,status:'active'};invoice={...invoice,status:'paid',paid:true,amount_remaining:0};
  await alerts.handle({type:'invoice.paid',data:{object:{id:invoice.id}}},'normal');
  assert.equal(await canReadPrivateBenefit(),true,'The same logged-in session can use recovered membership');
  assert.ok((await qr.issue(experienceId,active.id)).token,'QR benefits recover after payment');
  await alerts.handle({type:'invoice.payment_failed',data:{object:{id:invoice.id}}},'normal');
  assert.equal(await canReadPrivateBenefit(),true,'A delayed failure uses current paid state');
  assert.equal(failureNotices,1,'Replayed events do not duplicate payment notices');
  assert.equal((await db.query('SELECT is_active FROM users WHERE id=$1',[active.id])).rows[0].is_active,true,'Suspension never disables the account');
 }finally{stripe.retrieveInvoice=original.invoice;stripe.retrieveSubscription=original.subscription;mail.isConfigured=original.configured;mail.sendEmail=original.send;await db.query('DELETE FROM users WHERE id=ANY($1::int[])',[ids]);await db.query('DELETE FROM experiences WHERE id=$1',[experienceId]);}
});
