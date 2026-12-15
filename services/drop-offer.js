const crypto=require('node:crypto');
const links=require('./external-benefit-link');
const fields=['enabled','startsAt','endsAt','label','details','action','access','url','privateCode','normalPriceCents','priceCents','currency','inventoryMode','total','perUser'];
const fail=message=>{throw Object.assign(Error(message),{status:400});};
function normalize(value){
 if(value===null)return null;
 if(!value||typeof value!=='object'||Array.isArray(value))fail('La configuración del Drop no es válida.');
 if(fields.some(k=>!Object.hasOwn(value,k)&&k==='enabled')||typeof value.enabled!=='boolean')fail('Indica si el Drop está habilitado.');
 const d=Object.fromEntries(fields.filter(k=>Object.hasOwn(value,k)).map(k=>[k,value[k]]));
 // Editorial expiry policy does not change redemption versions or invalidate existing QR codes.
 if(Object.hasOwn(value,'afterEnd')){if(!['keep','unpublish'].includes(value.afterEnd))fail('Elige si la publicación se mantiene o se retira al finalizar el Drop.');d.afterEnd=value.afterEnd;}
 for(const [k,max] of [['label',120],['details',2000],['url',3000],['privateCode',120]]){if(d[k]!=null&&typeof d[k]!=='string')fail(`Revisa el campo ${k} del Drop.`);d[k]=d[k]?.trim()||'';if(d[k].length>max)fail(`El campo ${k} del Drop es demasiado largo.`);}
 if(!d.enabled)return d;
 if(!links.validDate(d.startsAt)||!links.validDate(d.endsAt)||!d.startsAt||!d.endsAt||Date.parse(d.endsAt)<=Date.parse(d.startsAt))fail('El Drop necesita inicio y fin válidos, con zona horaria, y fin posterior al inicio.');
 d.startsAt=new Date(d.startsAt).toISOString();d.endsAt=new Date(d.endsAt).toISOString();
 if(!d.label)fail('Describe la promoción del Drop.');
 if(!['qr','external'].includes(d.action))fail('Elige QR o enlace para el Drop.');
 if(!['free','premium'].includes(d.access))fail('Elige para quién está disponible el Drop.');
 if(d.action==='external'&&!links.destination(d.url))fail('Agrega el enlace HTTPS original del negocio para el Drop.');
 if(d.action==='qr'){d.url='';d.privateCode='';}
 if(d.privateCode&&(d.action!=='external'||d.access!=='premium'))fail('Los códigos privados de Drops requieren membresía y enlace externo.');
 if(d.privateCode&&[d.label,d.details].some(s=>s.toLowerCase().includes(d.privateCode.toLowerCase())))fail('El código debe estar únicamente en el campo privado del Drop.');
 if(require('./private-benefit.service').legacy(d.label)||/\b(?:cod(?:igo|e)?|coupon|cup[oó]n)\s*:/i.test(d.label+' '+d.details))fail('Guarda el código únicamente en el campo privado del Drop.');
 d.currency=d.currency||'usd';if(!['usd','eur','brl'].includes(d.currency))fail('Moneda del Drop no válida.');
 for(const k of ['normalPriceCents','priceCents']){d[k]=d[k]??null;if(d[k]!==null&&(!Number.isSafeInteger(d[k])||d[k]<1||d[k]>100000000))fail('Los precios del Drop deben ser importes positivos.');}
 if((d.normalPriceCents===null)!==(d.priceCents===null)||(d.priceCents!==null&&d.priceCents>=d.normalPriceCents))fail('Indica ambos precios y usa un precio promocional menor al habitual.');
 d.inventoryMode=d.inventoryMode||'unlimited';d.perUser=d.perUser??1;d.total=d.total??null;
 if(!['limited','unlimited'].includes(d.inventoryMode)||!Number.isSafeInteger(d.perUser)||d.perUser<1||d.perUser>1000||(d.inventoryMode==='limited'&&(!Number.isSafeInteger(d.total)||d.total<1)))fail('Revisa las cantidades y el máximo por usuario del Drop.');
 return d;
}
function version(d){return crypto.createHash('sha256').update(JSON.stringify(fields.map(k=>d?.[k]??null))).digest('hex');}
function phase(d,now=Date.now()){
 if(!d?.enabled)return 'disabled';
 try{normalize(d);}catch{return 'unavailable';}
 return now>=Date.parse(d.endsAt)?'ended':now<Date.parse(d.startsAt)?'scheduled':'active';
}
function publicOffer(d,now=Date.now()){
 if(!d?.enabled)return null;
 const state=phase(d,now);if(state==='unavailable')return null;
 return {version:version(d),phase:state,startsAt:d.startsAt,endsAt:d.endsAt,label:d.label,details:d.details,action:d.action,access:d.access,normalPriceCents:d.normalPriceCents??null,priceCents:d.priceCents??null,currency:d.currency,serverTime:new Date(now).toISOString()};
}
function assertPublicFields(d, record) {
 if (!d?.privateCode) return;
 const code = d.privateCode.toLowerCase();
 const publicFields = ['title','category','description','recommendation','member_benefit','member_benefit_details','card_benefit','benefit_instructions','benefit_cta','ticket_cta','date_label','location','short_address','tags','includes'];
 if (publicFields.some(key => JSON.stringify(record[key] ?? '').toLowerCase().includes(code))) {
  fail('El código del Drop debe estar únicamente en su campo privado, no en los textos públicos de la experiencia.');
 }
}
module.exports={normalize,version,phase,publicOffer,assertPublicFields};
