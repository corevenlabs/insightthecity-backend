const db = require('../config/db');
const source = require('./news.service');
const store = require('./news-store.service');
const contentLanguage = require('./content-language.service');
const ZONE = 'America/New_York';
const SPECS = {
  featured_ny_news: { section: 'ny-al-dia', category: 58, hour: 11, label: 'NY al día' },
  featured_ny_plans: { section: 'que-hacer', category: 84, hour: 16, label: 'QUÉ HACER EN NEW YORK' },
};
const isNews = campaign => Boolean(SPECS[campaign?.automation]);
const trim = (text, max) => [...String(text || '').replace(/\s+/g, ' ').trim()].length > max
  ? [...String(text).replace(/\s+/g, ' ').trim()].slice(0, max - 1).join('').trimEnd() + '…'
  : String(text || '').replace(/\s+/g, ' ').trim();
function localTime(now) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(now).map(x => [x.type, x.value]));
}
function slot(kind, now = new Date()) {
  const spec = SPECS[kind], p = localTime(now);
  if (!spec || Number(p.hour) !== spec.hour) return null;
  return { date: `${p.year}-${p.month}-${p.day}`, expiresAt: new Date(now.getTime() + (3600 - Number(p.minute) * 60 - Number(p.second)) * 1000 - now.getMilliseconds()) };
}
function route(id, kind) {
  const spec = SPECS[kind];
  return `/news-detail?id=${id}&source=${spec.section}&section=${encodeURIComponent(spec.label)}`;
}
function eligiblePost(post, kind, since, now = new Date()) {
  const time = Date.parse(post.publishedAt), spec = SPECS[kind];
  return Boolean(spec && post.status === 'publish' && Number.isSafeInteger(post.article?.id) && post.article.id > 0
    && typeof post.article.title === 'string' && post.article.title.trim()
    && Array.isArray(post.categories) && post.categories.includes(2819) && post.categories.includes(spec.category)
    && Number.isFinite(time) && time > new Date(since).getTime() && time <= now.getTime()
    && time >= now.getTime() - 48 * 3600_000);
}
async function copyFor(article, translator = contentLanguage.article) {
  const copy = {};
  const fallback = { es: 'Toca para leer la noticia en la app.', en: 'Tap to read the article in the app.', pt: 'Toque para ler a notícia no app.' };
  for (const language of ['es', 'en', 'pt']) {
    const text = await translator({ title: article.title, excerpt: article.excerpt || '' }, language);
    if (typeof text?.title !== 'string' || !text.title.trim()) throw Object.assign(new Error('Article translation unavailable'), {code:'news_translation_unavailable'});
    copy[language] = { title: trim(text.title, 60), body: trim(text.excerpt, 180) || fallback[language] };
  }
  return copy;
}
// One shared fresh response; never use the stale WordPress fallback for outbound alerts.
function createService({ fetchPosts = () => source.featuredNewsPosts(), translator = contentLanguage.article } = {}) {
  let snapshot = null;
  async function posts() {
    if (snapshot && Date.now() - snapshot.at < 60000) return snapshot.promise;
    const current = { at: Date.now(), promise: Promise.resolve().then(fetchPosts) };
    snapshot = current;
    try { return await current.promise; } catch (error) { if (snapshot === current) snapshot = null; throw error; }
  }
  async function queue(kind, now = new Date()) {
    const window = slot(kind, now);
    if (!window) return null;
    const setting = (await db.query('SELECT * FROM push_automations WHERE kind=$1', [kind])).rows[0];
    if (!setting?.enabled || !setting.enabled_since) return null;
    if ((await db.query('SELECT 1 FROM push_news_slots WHERE kind=$1 AND slot_date=$2', [kind, window.date])).rowCount) return null;
    try {
      const candidates = (await posts()).filter(post => eligiblePost(post, kind, setting.enabled_since, now))
        .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || b.article.id - a.article.id);
      const announced = new Set((await db.query('SELECT post_id FROM push_news_announced_posts WHERE post_id=ANY($1::int[])', [candidates.map(x => x.article.id)])).rows.map(x => x.post_id));
      const selected = candidates.find(x => !announced.has(x.article.id));
      const copy = selected ? await copyFor(selected.article, translator) : null;
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT pg_advisory_xact_lock(hashtext('featured-news-push'))");
        const current = (await client.query('SELECT * FROM push_automations WHERE kind=$1 FOR UPDATE', [kind])).rows[0];
        if (!current?.enabled || String(current.enabled_since) !== String(setting.enabled_since)
          || (await client.query('SELECT 1 FROM push_news_slots WHERE kind=$1 AND slot_date=$2', [kind, window.date])).rowCount) {
          await client.query('ROLLBACK'); return null;
        }
        // A competing section may have already announced an article assigned to both categories.
        if (selected && (await client.query('SELECT 1 FROM push_news_announced_posts WHERE post_id=$1', [selected.article.id])).rowCount) {
          await client.query('ROLLBACK'); return null;
        }
        let campaign = null;
        if (selected) {
          await store.savePost(selected.article, client);
          campaign = (await client.query(`INSERT INTO push_campaigns(name,copy,url,audience,language,status,scheduled_at,automation,news_post_id,news_expires_at,created_at,updated_at)
            VALUES($1,$2,$3,'all','all','scheduled',$4,$5,$6,$7,$4,$4) RETURNING id`,
          [`Automática · ${SPECS[kind].label} · ${window.date}`, copy, route(selected.article.id, kind), now, kind, selected.article.id, window.expiresAt])).rows[0];
          await client.query('INSERT INTO push_news_announced_posts(post_id,kind,campaign_id) VALUES($1,$2,$3)', [selected.article.id, kind, campaign.id]);
        }
        await client.query('INSERT INTO push_news_slots(kind,slot_date,status,post_id,campaign_id) VALUES($1,$2,$3,$4,$5)',
          [kind, window.date, campaign ? 'queued' : 'empty', selected?.article.id || null, campaign?.id || null]);
        await client.query('UPDATE push_automations SET last_checked_at=$2,last_error=NULL WHERE kind=$1', [kind, now]);
        await client.query('COMMIT');
        return campaign ? { campaign: campaign.id, post: selected.article.id } : null;
      } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    } catch (error) {
      await db.query("UPDATE push_automations SET last_checked_at=$2,last_error='source_or_processing_unavailable' WHERE kind=$1", [kind, now]);
      throw error;
    }
  }
  async function validateDelivery(campaign, now = new Date()) {
    if (!isNews(campaign)) return null;
    if (!campaign.news_expires_at || new Date(campaign.news_expires_at) <= now || !slot(campaign.automation, now)) return 'news_window_expired';
    const setting = (await db.query('SELECT * FROM push_automations WHERE kind=$1', [campaign.automation])).rows[0];
    if (!setting?.enabled) return 'news_automation_disabled';
    const post = (await posts()).find(x => x.article.id === campaign.news_post_id);
    return post && eligiblePost(post, campaign.automation, setting.enabled_since, now) ? null : 'news_no_longer_available';
  }
  return { queue, validateDelivery };
}
const service = createService();
module.exports = { SPECS, ZONE, isNews, slot, eligiblePost, copyFor, route, createService, ...service };
