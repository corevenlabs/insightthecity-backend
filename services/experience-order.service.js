const crypto = require('node:crypto');
const db = require('../config/db');
const drops = require('./drop-offer');
const SCOPES = { all: 'Todas las publicaciones', benefits: 'Beneficios ITC Club', drops: 'Drops', recommended: 'ITC recomienda', top_today: 'Destacado del día' };
const fail = (status, message) => Object.assign(new Error(message), { status });
function inScope(row, scope, now = Date.now()) {
  if (scope === 'all') return true;
  if (scope === 'benefits') return row.access === 'premium';
  if (scope === 'drops') return ['scheduled', 'active'].includes(drops.phase(row.drop_offer, now));
  if (scope === 'recommended') return row.is_itc_recommended === true && Boolean(row.image?.trim());
  if (scope === 'top_today') return row.section === 'top_today' && row.is_featured === true && Boolean(row.image?.trim()) && (!row.ends_at || new Date(row.ends_at).getTime() > now);
  return false;
}
function snapshot(rows, scope, now = Date.now()) {
  if (!Object.hasOwn(SCOPES, scope)) throw fail(400, 'Sección no válida.');
  const selected = rows.filter(row => inScope(row, scope, now));
  const revision = crypto.createHash('sha256').update(JSON.stringify([scope, rows.map(r => [r.id, r.sort_order, r.updated_at]), selected.map(r => r.id)])).digest('hex');
  return { scope, revision, scopes: SCOPES, items: selected.map((r, index) => ({ id: r.id, title: r.title, image: r.image, region: r.region, sortOrder: r.sort_order, position: index + 1, sections: Object.keys(SCOPES).filter(k => k !== 'all' && inScope(r, k, now)).map(k => SCOPES[k]) })) };
}
async function rows(client) {
  await require('./drop-publication-expiry').run(client);
  const result = await client.query("SELECT id,title,image_url AS image,region,section,access,is_featured,is_itc_recommended,sort_order,updated_at,ends_at,drop_offer FROM experiences WHERE is_published=TRUE AND COALESCE(section,'') NOT IN ('guias','guides') ORDER BY sort_order ASC,id ASC LIMIT 5001");
  if (result.rows.length > 5000) throw fail(409, 'El catálogo supera el tamaño permitido para ordenar en una sola operación.');
  return result.rows;
}
async function get(scope = 'benefits') { return snapshot(await rows(db), scope); }
function rearrange(all, selected, ids) {
  if (!Array.isArray(ids) || ids.length !== selected.length || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string') || ids.some(id => !selected.some(r => r.id === id))) throw fail(400, 'Envía la lista completa de esta sección, sin publicaciones repetidas o ajenas.');
  const members = new Set(ids), byId = new Map(all.map(r => [r.id, r])); let cursor = 0;
  // Replace only this section's existing slots; other publications keep their visual positions.
  return all.map(row => members.has(row.id) ? byId.get(ids[cursor++]) : row);
}
async function save(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(SCOPES, input.scope) || typeof input.revision !== 'string' || !/^[a-f0-9]{64}$/.test(input.revision)) throw fail(400, 'Carga de nuevo la lista antes de guardar.');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Also serializes with existing editors, publication, deletion and insert endpoints.
    await client.query('LOCK TABLE experiences IN SHARE ROW EXCLUSIVE MODE');
    const current = await rows(client), state = snapshot(current, input.scope);
    if (state.revision !== input.revision) throw fail(409, 'El catálogo cambió mientras ordenabas. Recarga la lista para revisar el orden actualizado.');
    const ordered = rearrange(current, state.items, input.ids);
    if (state.items.every((r, i) => r.id === input.ids[i])) { await client.query('COMMIT'); return state; }
    await client.query(`UPDATE experiences e SET sort_order=v.position,updated_at=NOW()
      FROM unnest($1::text[]) WITH ORDINALITY AS v(id,position) WHERE e.id=v.id AND e.sort_order IS DISTINCT FROM v.position::int`, [ordered.map(r => r.id)]);
    const result = snapshot(await rows(client), input.scope);
    await client.query('COMMIT'); return result;
  } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
}
module.exports = { SCOPES, inScope, snapshot, rearrange, get, save };
