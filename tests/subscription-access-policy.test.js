const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../config/db');
const subscriptions = require('../services/subscription.service');
const users = require('../services/users.service');
const payment = require('../controllers/payment.controller');

const item = { current_period_end: Math.floor(Date.now()/1000)+86400, price: { unit_amount: 499, currency: 'usd', recurring: { interval: 'month' } } };
test('only active and trialing subscriptions grant access; failed recovery attempts stay blocked until Stripe is active', async () => {
  const original=db.query;
  db.query=async(_sql,values)=>({rows:[{id:values[0],subscription_status:values[3],is_premium:values[9]}]});
  try {
    for(const status of ['active','trialing','past_due','unpaid','incomplete','incomplete_expired','paused','canceled','past_due','active']) {
      const user=await subscriptions.applySubscription(7,{id:'sub_current',customer:'cus_test',status,items:{data:[item]}});
      assert.equal(user.is_premium,['active','trialing'].includes(status),status);
    }
  } finally {db.query=original;}
});
test('an overdue subscription cannot create a second Checkout subscription', async () => {
  const original=db.query;let response;
  db.query=async sql=>{assert.match(sql,/SELECT \* FROM users/);return {rows:[{id:7,is_active:true,is_premium:false,stripe_subscription_id:'sub_current',subscription_status:'past_due'}]};};
  try {
    await payment.createSubscription({user:{id:7},body:{autorenewConsent:true,returnUrl:'itcclub://profile'}},{status(code){assert.equal(code,409);return this;},json(body){response=body;}},error=>{throw error;});
    assert.match(response.message,/pago pendiente/);
  } finally {db.query=original;}
});
test('the admin cannot restore a Stripe-linked overdue membership, while courtesy grants remain available', async () => {
  const original=db.query;let account={stripe_subscription_id:'sub_current',subscription_status:'past_due'},writes=0;
  db.query=async(sql)=>{if(sql.startsWith('SELECT stripe_subscription_id'))return {rows:[account]};assert.match(sql,/UPDATE users SET/);writes++;return {rows:[{id:7,is_premium:true}]};};
  try {
    await assert.rejects(()=>users.adminUpdate(7,{is_premium:true}),error=>error.status===409);
    assert.equal(writes,0);
    account={stripe_subscription_id:null,subscription_status:null};
    assert.equal((await users.adminUpdate(7,{is_premium:true})).is_premium,true);
    assert.equal(writes,1);
  } finally {db.query=original;}
});
