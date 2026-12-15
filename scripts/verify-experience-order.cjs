// Read-only deployment check: never calls save(), changes ranks, or sends notifications.
const assert=require('node:assert/strict');
const order=require('../services/experience-order.service');
const db=require('../config/db');
(async()=>{
 const summary=[];
 for(const scope of Object.keys(order.SCOPES)){
  const state=await order.get(scope);
  assert.match(state.revision,/^[a-f0-9]{64}$/);
  assert.equal(new Set(state.items.map(item=>item.id)).size,state.items.length);
  state.items.forEach((item,index)=>{
   assert.equal(item.position,index+1);
   assert.ok(Object.keys(item).every(k=>['id','title','image','region','sortOrder','position','sections'].includes(k)));
  });
  summary.push({scope,publishedItems:state.items.length});
 }
 console.log(JSON.stringify({publicationOrderReadOnlyCheck:true,scopes:summary}));
})().catch(error=>{console.error('Publication order verification failed:',error.code||error.message);process.exitCode=1;}).finally(()=>db.end());
