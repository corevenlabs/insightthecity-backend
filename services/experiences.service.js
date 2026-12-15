const { normalizeTags } = require("../utils/experienceTags");
const db = require("../config/db");
const { slugify } = require("../utils/slugify");

// Columnas permitidas para ordenar (evita inyección en ORDER BY).
const SORTABLE = new Set([
  "id",
  "title",
  "category",
  "section",
  "access",
  "region",
  "sort_order",
  "is_published",
  "is_featured",
  "created_at",
  "updated_at",
]);

const BASE_SELECT = `
  SELECT e.*,
    (SELECT CASE WHEN COUNT(DISTINCT p.offer) = 1 THEN MIN(p.offer) ELSE NULL END
       FROM partner_clients p WHERE p.experience_id = e.id AND p.activated_at IS NOT NULL) AS partner_offer,
    (SELECT COUNT(*)::int FROM benefit_redemptions r WHERE r.experience_id = e.id AND r.redeemed_at IS NOT NULL) AS coupon_redeemed,
    (SELECT COUNT(*)::int FROM benefit_redemptions r WHERE r.experience_id = e.id AND r.redeemed_at IS NULL AND r.revoked_at IS NULL AND r.expires_at > NOW()) AS coupon_reserved,
    COALESCE(
      (SELECT json_agg(i.item ORDER BY i.sort_order, i.id)
         FROM experience_includes i
        WHERE i.experience_id = e.id),
      '[]'::json
    ) AS includes
  FROM experiences e
`;

async function saveMemberBenefit(client, id, data) {
  if(data.drop_offer!==undefined){
    const offer=require('./drop-offer').normalize(data.drop_offer);
    await client.query('UPDATE experiences SET drop_offer=$2::jsonb WHERE id=$1',[id,offer===null?null:JSON.stringify(offer)]);
  }
  await require("./external-benefit-link").saveSchedule(client,id,data);
  if (data.is_itc_recommended !== undefined) {
    await client.query('UPDATE experiences SET is_itc_recommended=$2 WHERE id=$1', [id, data.is_itc_recommended]);
  }
  for (const column of ['instagram_url', 'tiktok_url', 'facebook_url']) {
    if (data[column] !== undefined) await client.query(`UPDATE experiences SET ${column}=$2 WHERE id=$1`, [id, data[column]]);
  }
  if (data.locations !== undefined) {
    await client.query('UPDATE experiences SET locations=$2::jsonb WHERE id=$1', [id, JSON.stringify(data.locations)]);
  }
  if (data.short_address !== undefined || data.maps_url !== undefined) {
    await client.query(`UPDATE experiences SET
      short_address = CASE WHEN $2::boolean THEN $3::text ELSE short_address END,
      maps_url = CASE WHEN $4::boolean THEN $5::text ELSE maps_url END
      WHERE id = $1`, [id, data.short_address !== undefined, data.short_address ?? null,
      data.maps_url !== undefined, data.maps_url ?? null]);
  }
  if (data.is_age_restricted !== undefined) {
    await client.query(`UPDATE experiences SET is_age_restricted = $2 WHERE id = $1`, [id, Boolean(data.is_age_restricted)]);
  }
  if (data.show_benefit_on_card !== undefined || data.card_benefit !== undefined) {
    await client.query(`UPDATE experiences SET
      show_benefit_on_card = COALESCE($2::boolean, show_benefit_on_card),
      card_benefit = CASE WHEN $3::boolean THEN $4::text ELSE card_benefit END
      WHERE id = $1`, [id, data.show_benefit_on_card ?? null, data.card_benefit !== undefined, data.card_benefit ?? null]);
  }
  if (data.member_benefit !== undefined || data.member_benefit_details !== undefined) {
    await client.query(`UPDATE experiences SET
      member_benefit = CASE WHEN $2::boolean THEN $3::text ELSE member_benefit END,
      member_benefit_details = CASE WHEN $4::boolean THEN $5::text ELSE member_benefit_details END
      WHERE id = $1`, [id, data.member_benefit !== undefined, data.member_benefit ?? null,
      data.member_benefit_details !== undefined, data.member_benefit_details ?? null]);
  }

  if (data.benefit_action !== undefined || data.benefit_url !== undefined || data.benefit_cta !== undefined || data.benefit_instructions !== undefined) {
    await client.query(`UPDATE experiences SET
      benefit_action = COALESCE($2, benefit_action),
      benefit_url = CASE WHEN $3::boolean THEN $4::text ELSE benefit_url END,
      benefit_cta = CASE WHEN $5::boolean THEN $6::text ELSE benefit_cta END,
      benefit_instructions = CASE WHEN $7::boolean THEN $8::text ELSE benefit_instructions END
      WHERE id = $1`, [id, data.benefit_action ?? null,
      data.benefit_url !== undefined, data.benefit_url ?? null,
      data.benefit_cta !== undefined, data.benefit_cta ?? null,
      data.benefit_instructions !== undefined, data.benefit_instructions ?? null]);
  }
  await require("./private-benefit.service").save(client,id,data);
  if (['coupon_inventory_mode', 'coupon_total', 'coupon_per_user', 'coupon_low_stock', 'coupon_starts_at', 'coupon_ends_at', 'coupon_active'].some((key) => data[key] !== undefined)) {
    await client.query(`UPDATE experiences SET
      coupon_inventory_mode = COALESCE($2, coupon_inventory_mode),
      coupon_total = CASE WHEN $3::boolean THEN $4::integer ELSE coupon_total END,
      coupon_per_user = COALESCE($5::integer, coupon_per_user),
      coupon_low_stock = COALESCE($6::integer, coupon_low_stock),
      coupon_starts_at = CASE WHEN $7::boolean THEN $8::timestamptz ELSE coupon_starts_at END,
      coupon_ends_at = CASE WHEN $9::boolean THEN $10::timestamptz ELSE coupon_ends_at END,
      coupon_active = COALESCE($11::boolean, coupon_active)
      WHERE id = $1`, [id, data.coupon_inventory_mode ?? null,
      data.coupon_total !== undefined, data.coupon_total ?? null,
      data.coupon_per_user ?? null, data.coupon_low_stock ?? null,
      data.coupon_starts_at !== undefined, data.coupon_starts_at ?? null,
      data.coupon_ends_at !== undefined, data.coupon_ends_at ?? null,
      data.coupon_active === undefined ? null : Boolean(data.coupon_active)]);
  }
  const protectedDrop = await client.query(`SELECT e.*,
    (SELECT json_agg(item) FROM experience_includes WHERE experience_id=e.id) AS includes
    FROM experiences e WHERE e.id=$1 AND (e.drop_offer->>'enabled')='true'`,[id]);
  if (protectedDrop.rows?.[0]) require('./drop-offer').assertPublicFields(protectedDrop.rows[0].drop_offer, protectedDrop.rows[0]);
}

async function replaceIncludes(client, experienceId, includes) {
  await client.query(`DELETE FROM experience_includes WHERE experience_id = $1`, [
    experienceId,
  ]);
  const items = Array.isArray(includes) ? includes.filter((x) => String(x).trim()) : [];
  for (let i = 0; i < items.length; i++) {
    await client.query(
      `INSERT INTO experience_includes (experience_id, item, sort_order) VALUES ($1, $2, $3)`,
      [experienceId, String(items[i]).trim(), i]
    );
  }
}

async function list({ section, publishedOnly, sort, order, start, end, filter } = {}) {
  await require('./drop-publication-expiry').run();
  const where = ["COALESCE(e.section,'') NOT IN ('guias','guides')"]; // Retired catalog content is never exposed.
  const params = [];

  if (publishedOnly) where.push(`e.is_published = TRUE`);
  if (section) {
    params.push(section);
    where.push(section==='drops'
      ? `(e.section = $${params.length} OR (e.drop_offer->>'enabled')='true')`
      : `e.section = $${params.length}`);
  }
  if (filter?.category) {
    params.push(filter.category);
    where.push(`(e.category = $${params.length} OR EXISTS (SELECT 1 FROM unnest(e.tags) tag WHERE lower(tag) = lower($${params.length})))`);
  }
  if (filter?.access) {
    params.push(filter.access);
    where.push(`e.access = $${params.length}`);
  }
  if (filter?.region) {
    params.push(filter.region);
    where.push(`e.region = $${params.length}`);
  }
  if (filter?.q) {
    params.push(`%${filter.q}%`);
    where.push(`(e.title ILIKE $${params.length} OR e.description ILIKE $${params.length})`);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const totalRes = await db.query(
    `SELECT COUNT(*)::int AS total FROM experiences e ${whereSql}`,
    params
  );
  const total = totalRes.rows[0].total;

  const sortCol = SORTABLE.has(sort) ? sort : "sort_order";
  const sortDir = String(order).toUpperCase() === "DESC" ? "DESC" : "ASC";

  let sql = `${BASE_SELECT} ${whereSql} ORDER BY e.${sortCol} ${sortDir}, e.id ASC`;
  const pageParams = [...params];

  if (Number.isInteger(start) && Number.isInteger(end) && end > start) {
    pageParams.push(end - start);
    sql += ` LIMIT $${pageParams.length}`;
    pageParams.push(start);
    sql += ` OFFSET $${pageParams.length}`;
  }

  const { rows } = await db.query(sql, pageParams);
  return { rows, total };
}

async function getById(id, connection = db) {
  await require('./drop-publication-expiry').run(connection);
  const { rows } = await connection.query(`${BASE_SELECT} WHERE e.id = $1 AND COALESCE(e.section,'') NOT IN ('guias','guides')`, [id]);
  return rows[0] || null;
}

async function create(data, connection = null) {
  const id = (data.id && slugify(data.id)) || slugify(data.title);
  const client = connection || await db.connect();
  try {
    if (!connection) await client.query("BEGIN");
    await client.query(
      `INSERT INTO experiences
        (id, title, category, image_url, date_label, location, region, access,
        description, recommendation, section, is_featured, sort_order, is_published, ends_at,
        is_paid_event, ticket_url, ticket_cta)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [
        id,
        data.title,
        data.category,
        data.image_url ?? null,
        data.date_label ?? null,
        data.location ?? null,
        data.region === "NJ" ? "NJ" : "NY",
        data.access === "premium" ? "premium" : "free",
        data.description ?? null,
        data.recommendation ?? null,
        data.section ?? null,
        Boolean(data.is_featured),
        Number.isFinite(data.sort_order) ? data.sort_order : 0,
        data.is_published === undefined ? true : Boolean(data.is_published),
        data.ends_at ?? null,
        Boolean(data.is_paid_event),
        data.is_paid_event ? data.ticket_url ?? null : null,
        data.is_paid_event ? data.ticket_cta || "COMPRAR ENTRADAS" : null,
      ]
    );
    await client.query(`UPDATE experiences SET tags = $2 WHERE id = $1`, [id, normalizeTags(data.tags ?? [data.category].filter(Boolean))]);
    await replaceIncludes(client, id, data.includes);
    if (data.gallery_urls !== undefined) {
      await client.query(`UPDATE experiences SET gallery_urls = $2::jsonb WHERE id = $1`, [id, JSON.stringify(data.gallery_urls)]);
    }
    await saveMemberBenefit(client, id, data);
    if (!connection) await client.query("COMMIT");
  } catch (err) {
    if (!connection) await client.query("ROLLBACK");
    throw err;
  } finally {
    if (!connection) client.release();
  }
  return getById(id, connection || db);
}

async function update(id, data, connection = null) {
  const client = connection || await db.connect();
  try {
    if (!connection) await client.query("BEGIN");
    const { rowCount } = await client.query(
      `UPDATE experiences SET
         title = COALESCE($2, title),
         category = COALESCE($3, category),
         image_url = $4,
         date_label = $5,
         location = $6,
         region = COALESCE($7, region),
         access = COALESCE($8, access),
         description = $9,
         recommendation = $10,
         section = $11,
         is_featured = COALESCE($12, is_featured),
         sort_order = COALESCE($13, sort_order),
         is_published = COALESCE($14, is_published),
         ends_at = $15,
         is_paid_event = COALESCE($16, is_paid_event),
         ticket_url = $17,
         ticket_cta = $18
       WHERE id = $1`,
      [
        id,
        data.title ?? null,
        data.category ?? null,
        data.image_url ?? null,
        data.date_label ?? null,
        data.location ?? null,
        data.region === undefined ? null : data.region === "NJ" ? "NJ" : "NY",
        data.access === undefined ? null : data.access === "premium" ? "premium" : "free",
        data.description ?? null,
        data.recommendation ?? null,
        data.section ?? null,
        data.is_featured === undefined ? null : Boolean(data.is_featured),
        Number.isFinite(data.sort_order) ? data.sort_order : null,
        data.is_published === undefined ? null : Boolean(data.is_published),
        data.ends_at ?? null,
        data.is_paid_event === undefined ? null : Boolean(data.is_paid_event),
        data.is_paid_event ? data.ticket_url ?? null : null,
        data.is_paid_event ? data.ticket_cta || "COMPRAR ENTRADAS" : null,
      ]
    );
    if (rowCount === 0) {
      if (!connection) await client.query("ROLLBACK");
      return null;
    }
    if (data.tags !== undefined) {
      await client.query(`UPDATE experiences SET tags = $2 WHERE id = $1`, [id, normalizeTags(data.tags)]);
    }
    if (data.includes !== undefined) {
      await replaceIncludes(client, id, data.includes);
    }
    if (data.gallery_urls !== undefined) {
      await client.query(`UPDATE experiences SET gallery_urls = $2::jsonb WHERE id = $1`, [id, JSON.stringify(data.gallery_urls)]);
    }
    await saveMemberBenefit(client, id, data);
    if (!connection) await client.query("COMMIT");
  } catch (err) {
    if (!connection) await client.query("ROLLBACK");
    throw err;
  } finally {
    if (!connection) client.release();
  }
  return getById(id, connection || db);
}

async function remove(id) {
  const { rowCount } = await db.query(`DELETE FROM experiences WHERE id = $1`, [id]);
  return rowCount > 0;
}

async function listTags() {
  const { rows } = await db.query(`SELECT DISTINCT tag FROM experiences e
    CROSS JOIN LATERAL unnest(e.tags || ARRAY[e.category]) AS tag
    WHERE tag <> '' ORDER BY tag`);
  return rows.map((row) => row.tag);
}
module.exports = { list, getById, create, update, remove, listTags };
