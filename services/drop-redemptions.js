const crypto=require('node:crypto'),jwt=require('jsonwebtoken'),db=require('../config/db'),offers=require('./drop-offer');
const hash=t=>crypto.createHash('sha256').update(String(t)).digest('hex');
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status});};
async function load(id,c=db,lock=false){const row=(await c.query(`SELECT * FROM experiences WHERE id=$1 ${lock?'FOR UPDATE':''}`,[id])).rows[0];if(!row?.is_published||!row.drop_offer?.enabled)fail('Drop no disponible.',404);return row;}
function active(row){if(offers.phase(row.drop_offer)!=='active')fail('La promoción todavía no comienza o ya finalizó. Revisa la oferta habitual.');}
async function eligible(row,userId,c=db){
 const user=userId?(await c.query("SELECT id,is_active,is_premium,session_version FROM users WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM account_deletions WHERE user_id=$1 AND status='pending')",[userId])).rows[0]:null;
 if(row.drop_offer.access==='premium'&&(!user?.is_active||!user.is_premium))fail('Necesitas una membresía ITC Club activa.',403);
 if(userId&&!user?.is_active)fail('Tu cuenta no está disponible.',403);
 return user;
}
async function stats(row,c=db){const v=offers.version(row.drop_offer);const r=(await c.query(`SELECT count(*) FILTER(WHERE redeemed_at IS NOT NULL)::int AS redeemed,count(*) FILTER(WHERE redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>NOW())::int AS reserved FROM drop_redemptions WHERE experience_id=$1 AND offer_version=$2`,[row.id,v])).rows[0];return {...r,available:row.drop_offer.inventoryMode==='limited'?Math.max(0,row.drop_offer.total-r.redeemed-r.reserved):null};}
async function issue(id,userId){const c=await db.connect();try{
 await c.query('BEGIN');const row=await load(id,c,true);active(row);const user=await eligible(row,userId,c);if(!user)fail('Inicia sesión para obtener el QR.',401);const d=row.drop_offer;if(d.action!=='qr')fail('Este Drop se obtiene por enlace.');
 const version=offers.version(d);
 await c.query('UPDATE drop_redemptions SET revoked_at=NOW() WHERE experience_id=$1 AND user_id=$2 AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>NOW()',[id,userId]);
 const used=(await c.query('SELECT count(*)::int AS n FROM drop_redemptions WHERE experience_id=$1 AND offer_version=$2 AND user_id=$3 AND redeemed_at IS NOT NULL',[id,version,userId])).rows[0].n;if(used>=d.perUser)fail('Ya utilizaste el máximo permitido para este Drop.');
 const inventory=await stats(row,c);if(inventory.available===0)fail('La promoción está agotada.');
 const token=crypto.randomBytes(32).toString('base64url');const expires=new Date(Math.min(Date.now()+86400000,Date.parse(d.endsAt)));
 const redemption=(await c.query('INSERT INTO drop_redemptions(experience_id,user_id,offer_version,token_hash,benefit,instructions,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,expires_at',[id,userId,version,hash(token),d.label,d.details,expires])).rows[0];
 await c.query('COMMIT');return {...redemption,token,title:row.title,member_benefit:d.label,benefit_instructions:d.details};
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
async function reservation(id,userId){const row=await load(id);if(offers.phase(row.drop_offer)!=='active')return {reserved:false};await eligible(row,userId);const r=await db.query('SELECT 1 FROM drop_redemptions WHERE experience_id=$1 AND offer_version=$2 AND user_id=$3 AND redeemed_at IS NULL AND revoked_at IS NULL AND expires_at>NOW() LIMIT 1',[id,offers.version(row.drop_offer),userId]);return {reserved:r.rowCount>0};}
async function find(token,c=db,lock=false){const record=(await c.query(`SELECT r.*,e.title,e.location,e.is_published,e.drop_offer FROM drop_redemptions r JOIN experiences e ON e.id=r.experience_id WHERE r.token_hash=$1 ${lock?'FOR UPDATE OF e,r':''}`,[hash(token)])).rows[0];if(!record)return null;return {...record,member_benefit:record.benefit,member_benefit_details:record.instructions};}
function state(r){if(!r)return 'invalid';if(r.redeemed_at)return 'redeemed';if(r.revoked_at||new Date(r.expires_at).getTime()<=Date.now())return 'expired';if(!r.is_published||r.offer_version!==offers.version(r.drop_offer)||offers.phase(r.drop_offer)!=='active')return 'paused';return 'valid';}
async function redeem(token){const c=await db.connect();try{await c.query('BEGIN');const r=await find(token,c,true);if(state(r)!=='valid'){await c.query('ROLLBACK');return false;}await eligible({drop_offer:r.drop_offer},r.user_id,c);await c.query('UPDATE drop_redemptions SET redeemed_at=NOW() WHERE id=$1',[r.id]);await c.query('COMMIT');return true;}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
async function access(id,userId,base){const row=await load(id);active(row);const d=row.drop_offer;if(d.action!=='external')fail('Este Drop se obtiene con QR.');const user=await eligible(row,userId);const grant=jwt.sign({type:'drop-link',id,version:offers.version(d),uid:user?.id||null,sv:user?.session_version||0},process.env.JWT_SECRET,{algorithm:'HS256',expiresIn:'5m'});return {url:`${base}/drops/open/${encodeURIComponent(id)}?grant=${encodeURIComponent(grant)}`,privateCode:user?.is_premium?d.privateCode||null:null};}
async function destination(id,grant){let p;try{p=jwt.verify(grant,process.env.JWT_SECRET,{algorithms:['HS256']});}catch{fail('El acceso venció. Vuelve a abrir el Drop desde la app.',403);}const row=await load(id);active(row);const d=row.drop_offer;if(p.type!=='drop-link'||p.id!==id||p.version!==offers.version(d)||d.action!=='external')fail('El Drop cambió. Ábrelo de nuevo desde la app.',403);const user=await eligible(row,p.uid);if(p.uid&&Number(user.session_version||0)!==Number(p.sv))fail('Inicia sesión de nuevo.',403);return d.url;}
module.exports={load,stats,issue,reservation,find,state,redeem,access,destination};
