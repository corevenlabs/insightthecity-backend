const {test}=require('node:test');
const assert=require('node:assert/strict');
const news=require('../services/featured-news-push.service');
const since='2026-11-20T00:00:00Z',now=new Date('2026-11-21T16:00:00Z');
const post=extra=>({article:{id:100,title:'Metro: cambios en 2 líneas',excerpt:'Consulta las rutas.'},status:'publish',publishedAt:'2026-11-21T15:00:00Z',categories:[2819,58],...extra});
test('NY slots respect summer/winter time and never send early or outside their hour',()=>{
 for(const [winter,summer,kind] of [['2026-11-21T16:00:00Z','2026-07-01T15:00:00Z','featured_ny_news'],['2026-11-21T21:00:00Z','2026-07-01T20:00:00Z','featured_ny_plans']]){
  for(const instant of [winter,summer]){const at=new Date(instant);assert.ok(news.slot(kind,at));assert.equal(news.slot(kind,new Date(+at-1)),null);assert.equal(news.slot(kind,new Date(+at+3600000)),null);assert.equal(+news.slot(kind,new Date(+at+15*60000)).expiresAt,+at+3600000);}
 }
 assert.equal(news.slot('unknown',now),null);
});
test('featured AND section are required; future, historic, stale and private articles are never candidates',()=>{
 assert.equal(news.eligiblePost(post(), 'featured_ny_news',since,now),true);
 for(const p of [{categories:[58]},{categories:[2819,84]},{status:'draft'},{publishedAt:'2026-11-22T00:00:00Z'},{publishedAt:since},{publishedAt:'2026-11-01T00:00:00Z'},{publishedAt:null},{article:{id:1,title:''}}])assert.equal(news.eligiblePost(post(p),'featured_ny_news',since,now),false);
 assert.equal(news.eligiblePost(post({categories:[2819,84]}),'featured_ny_plans',since,now),true);
});
test('news links open the existing detail with the correct section and no external destination',()=>{
 for(const kind of Object.keys(news.SPECS)){const route=news.route(123,kind);assert.match(route,/^\/news-detail\?id=123&source=/);const p=new URL('https://app.test'+route).searchParams;assert.equal(p.get('source'),news.SPECS[kind].section);assert.equal(p.get('section'),news.SPECS[kind].label);assert.match(route,/^\/(club|profile|home|experience-detail|news-detail)(\?[A-Za-z0-9_=&%.-]*)?$/);}
});
test('three-language copy rewrites long excerpts without changing the article',async()=>{
 const article={title:'Título '.repeat(25),excerpt:'Texto '.repeat(100)};
 const original={...article};
 const copy=await news.copyFor(article,async(record,language)=>({...record,title:language+' '+record.title}),async()=>Object.fromEntries(['es','en','pt'].map(lang=>[lang,{title:lang+' Noticia breve',body:'Resumen completo.'}])));
 for(const lang of ['es','en','pt']){assert.ok(copy[lang].title.startsWith(lang));assert.ok([...copy[lang].title].length<=50);assert.ok([...copy[lang].body].length<=140);assert.doesNotMatch(copy[lang].title+copy[lang].body,/…/);}
 assert.deepEqual(article,original);
});
