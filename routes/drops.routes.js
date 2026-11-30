const router=require('express').Router(),S=require('../services/drop-redemptions'),{requireUserAuth}=require('../middleware/auth'),privateBenefits=require('../services/private-benefit.service');
const {validationPage}=require('../controllers/benefits.controller');
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res)).catch(next);
const base=()=>new URL(process.env.PUBLIC_BASE_URL||'https://itc-backend-1031252664334.us-east1.run.app').origin;
router.use((req,res,next)=>{if(/^\/(api\/drops|drop-benefit|drops\/open)(\/|$)/.test(req.path))res.set('Cache-Control','private, no-store');next();});
router.post('/api/drops/:id/code',requireUserAuth,require('../middleware/security-rate-limit').limit('drop-code',20,60,req=>req.user.id),wrap(async(req,res)=>{
 const r=await S.issue(req.params.id,req.user.id);const validationUrl=`${base()}/drop-benefit/${r.token}`;const qrDataUrl=await require('qrcode').toDataURL(validationUrl,{width:640,margin:2,errorCorrectionLevel:'M'});res.status(201).json({qrDataUrl,reference:`DROP-${r.id}`,title:r.title,benefit:r.member_benefit,instructions:r.benefit_instructions,expiresAt:r.expires_at,validForHours:Math.min(24,(new Date(r.expires_at).getTime()-Date.now())/3600000)});
}));
router.get('/api/drops/:id/reservation',requireUserAuth,wrap(async(req,res)=>res.json(await S.reservation(req.params.id,req.user.id))));
router.get('/api/drops/:id/access',privateBenefits.optionalMember,wrap(async(req,res)=>res.json(await S.access(req.params.id,req.benefitMember?.id,base()))));
router.get('/drop-benefit/:token',wrap(async(req,res)=>{const r=await S.find(req.params.token),state=S.state(r);res.set('Referrer-Policy','same-origin');res.status(r?200:404).type('html').send(validationPage(r,req.params.token,state==='redeemed'?'used':state,'/api/drops/redeem'));}));
router.post('/api/drops/redeem/:token',wrap(async(req,res)=>{const changed=await S.redeem(req.params.token),r=await S.find(req.params.token),state=S.state(r);res.type('html').send(validationPage(r,req.params.token,state==='redeemed'&&!changed?'used':state,'/api/drops/redeem'));}));
router.get('/drops/open/:id',async(req,res)=>{try{const target=await S.destination(req.params.id,req.query.grant);res.set('Referrer-Policy','no-referrer').redirect(302,target);}catch(e){res.status(e.status||500).type('html').send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="background:#050505;color:white;font:18px sans-serif;padding:32px"><h1 style="color:#FDDD56">ITC CLUB</h1><p>Promoción no disponible. Vuelve a abrir la experiencia desde la app para consultar su oferta habitual.</p></body>');}});
module.exports=router;
