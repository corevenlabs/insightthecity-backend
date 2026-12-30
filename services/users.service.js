const db = require("../config/db");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const legal = require("./legal.service");
const stripeService = require("./stripe.service");
const { CITY_NOTICE_ROUND } = require("./city-notice-round");

// Auth de usuarios de la app (distinto de los admins del panel).
// La tabla `users` guarda name, email, password_hash, is_premium, is_active.

const PUBLIC_FIELDS = `id, name, email, is_premium, is_active, language, created_at, avatar_url, home_area, interests,
  subscription_status, subscription_current_period_end, subscription_cancel_at_period_end,
  subscription_amount_cents, subscription_currency, subscription_interval,
  (password_hash IS NOT NULL) AS has_password, (stripe_customer_id IS NOT NULL) AS has_billing_account, ai_consent_version, ai_consent_at, push_account_notices, push_promotions, push_promotions_changed_at, push_city_notice_round, push_saved_reminders,
  (push_saved_reminders AND EXISTS (SELECT 1 FROM push_automations a WHERE a.kind='saved_reminders' AND a.enabled)
    AND EXISTS (SELECT 1 FROM push_tokens t WHERE t.user_id=users.id)) AS push_saved_sync`;

// Fila completa -> datos que puede ver el propio usuario (sin hashes ni ids de Stripe).
function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    has_password: row.has_password ?? Boolean(row.password_hash),
    name: row.name,
    email: row.email,
    is_premium: row.is_premium,
    is_active: row.is_active,
    language: row.language || "es",
    created_at: row.created_at,
    avatar_url: row.avatar_url ?? null,
    home_area: row.home_area ?? "",
    interests: row.interests ?? [],
    subscription_status: row.subscription_status ?? null,
    subscription_current_period_end: row.subscription_current_period_end ?? null,
    subscription_cancel_at_period_end: row.subscription_cancel_at_period_end === true,
    subscription_amount_cents: row.subscription_amount_cents ?? null,
    subscription_currency: row.subscription_currency ?? null,
    subscription_interval: row.subscription_interval ?? null,
    has_billing_account: row.has_billing_account ?? Boolean(row.stripe_customer_id),
    ai_chat_consent: require("./ai-consent.service").hasConsent(row),
    notification_preferences: { account: row.push_account_notices !== false, promotions: row.push_promotions === true, promotionsChoiceMade: row.push_promotions === true || row.push_promotions_changed_at != null, cityNoticeRound: CITY_NOTICE_ROUND, cityNoticeAnswered: row.push_city_notice_round === CITY_NOTICE_ROUND, saved: row.push_saved_reminders === true, savedSync: row.push_saved_sync === true },
  };
}

// Columnas por las que el panel puede ordenar (whitelist anti-inyección).
const SORTABLE = new Set(["id", "name", "email", "is_premium", "is_active", "created_at"]);

// appleSubject/googleSubject marcan un inicio reciente con ese proveedor (lo usa el borrado de cuenta).
function signToken(user, appleSubject, googleSubject) {
  const auth_time = Math.floor(Date.now()/1000);
  return jwt.sign(
    { id: user.id, email: user.email, type: "user", sv: Number(user.session_version || 0), ...(appleSubject ? {auth_provider:"apple",auth_time,apple_sub:appleSubject} : googleSubject ? {auth_provider:"google",auth_time,google_sub:googleSubject} : {}) },
    process.env.JWT_SECRET,
    { expiresIn: "30d" }
  );
}

async function findByEmail(email) {
  const { rows } = await db.query(`SELECT * FROM users WHERE email = $1`, [email]);
  return rows[0] || null;
}

async function findById(id) {
  const { rows } = await db.query(
    `SELECT ${PUBLIC_FIELDS} FROM users WHERE id = $1`,
    [id]
  );
  return rows[0] || null;
}

// Crea una cuenta y registra la aceptación de Términos y Privacidad vigentes.
// Devuelve { token, user } o lanza { status, message }.
async function register({ name, email, password, language = "es", acceptMarketing }) {
  const marketing = require("./marketing-consent.service");
  marketing.validate(acceptMarketing);
  const normalizedEmail = String(email).trim().toLowerCase();
  const password_hash = await bcrypt.hash(password, 10);

  const existing = await findByEmail(normalizedEmail);
  if (existing) {
    const err = new Error("Ya existe una cuenta con ese correo");
    err.status = 409;
    throw err;
  }

  const client = await db.connect();
  let user;
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `INSERT INTO users (name, email, password_hash, language)
       VALUES ($1, $2, $3, $4)
       RETURNING ${PUBLIC_FIELDS}`,
      [name ? String(name).trim() : null, normalizedEmail, password_hash, language]
    );
    user = rows[0];
    await marketing.recordRegistration(client, { userId: user.id, accepted: acceptMarketing, language, source: "email-register" });
    await legal.recordAcceptance(client, {
      userId: user.id, language, context: "register", slugs: legal.REGISTER_SLUGS,
    });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  return { token: signToken(user), user: publicUser(user) };
}

// Verifica credenciales. Devuelve { token, user }, null si no coinciden,
// o lanza 403 si la cuenta está desactivada.
async function login(email, password) {
  const normalizedEmail = String(email).trim().toLowerCase();
  const user = await findByEmail(normalizedEmail);
  if (!user) throw Object.assign(new Error('No encontramos una cuenta con ese correo.'), {status:401,code:'ACCOUNT_NOT_FOUND'});
  if (!user.password_hash) throw Object.assign(new Error('Esta cuenta usa Apple o Google. Usa tu acceso habitual o recupera la contraseña.'), {status:401,code:'LOGIN_PROVIDER_REQUIRED'});

  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return null;

  if (user.is_active === false) {
    const err = new Error("Tu cuenta está desactivada. Contacta con soporte.");
    err.status = 403;
    throw err;
  }

  return { token: signToken(user), user: publicUser(user) };
}

// ---- Administración (panel) ----

// Lista paginada estilo react-admin (_start/_end/_sort/_order + filtros).
async function listForAdmin({ sort, order, start, end, filter = {} } = {}) {
  const where = [];
  const values = [];

  if (filter.q) {
    values.push(`%${filter.q.toLowerCase()}%`);
    where.push(`(LOWER(name) LIKE $${values.length} OR LOWER(email) LIKE $${values.length})`);
  }
  if (filter.premium === "true" || filter.premium === "false") {
    values.push(filter.premium === "true");
    where.push(`is_premium = $${values.length}`);
  }
  if (filter.active === "true" || filter.active === "false") {
    values.push(filter.active === "true");
    where.push(`is_active = $${values.length}`);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const totalRes = await db.query(`SELECT COUNT(*)::int AS total FROM users ${whereSql}`, values);
  const total = totalRes.rows[0].total;

  const sortCol = SORTABLE.has(sort) ? sort : "created_at";
  const sortDir = String(order).toUpperCase() === "ASC" ? "ASC" : "DESC";

  let limitSql = "";
  const pageValues = [...values];
  if (start !== undefined && end !== undefined) {
    pageValues.push(end - start); // LIMIT
    pageValues.push(start); // OFFSET
    limitSql = `LIMIT $${pageValues.length - 1} OFFSET $${pageValues.length}`;
  }

  const { rows } = await db.query(
    `SELECT ${PUBLIC_FIELDS} FROM users ${whereSql}
     ORDER BY ${sortCol} ${sortDir} ${limitSql}`,
    pageValues
  );

  return { rows, total };
}

// Actualiza campos administrables (premium / activo / nombre).
async function adminUpdate(id, { is_premium, is_active, name }) {
  if (is_premium !== undefined && Boolean(is_premium)) {
    const current = (await db.query('SELECT stripe_subscription_id, subscription_status FROM users WHERE id=$1', [id])).rows[0];
    if (current?.stripe_subscription_id && current.subscription_status
      && !require('./subscription.service').PREMIUM_STATUSES.has(current.subscription_status)) {
      throw Object.assign(new Error('La suscripción de Stripe no está vigente. Resuelve el pago antes de activar Premium.'), { status: 409 });
    }
  }
  const sets = [];
  const values = [];

  if (is_premium !== undefined) {
    values.push(!!is_premium);
    sets.push(`is_premium = $${values.length}`);
  }
  if (is_active !== undefined) {
    values.push(!!is_active);
    sets.push(`is_active = $${values.length}`);
    sets.push(`session_version = session_version + CASE WHEN is_active IS DISTINCT FROM $${values.length} THEN 1 ELSE 0 END`);
  }
  if (name !== undefined) {
    values.push(name === null ? null : String(name).trim());
    sets.push(`name = $${values.length}`);
  }

  if (sets.length === 0) return findById(id);

  values.push(id);
  const { rows } = await db.query(
    `UPDATE users SET ${sets.join(", ")} WHERE id = $${values.length}
     RETURNING ${PUBLIC_FIELDS}`,
    values
  );
  return rows[0] || null;
}

// Persist the request before attempting any external cleanup.
async function remove(id) {
  const deletion = require('./account-deletion.service');
  const job = await deletion.request(id);
  if (!job) return false;
  try { await deletion.processJob(job.id); }
  catch { console.error("[account deletion request queued]", job.id); }
  return true;
}

// Baja solicitada por el propio usuario: exige la contraseña actual.
async function deleteOwnAccount(id, password) {
  const { rows } = await db.query(`SELECT password_hash FROM users WHERE id = $1`, [id]);
  const hash = rows[0]?.password_hash;
  if (!hash || !(await bcrypt.compare(String(password || ""), hash))) return false;
  return remove(id);
}

module.exports = {
  signToken,
  register,
  login,
  findById,
  findByEmail,
  listForAdmin,
  adminUpdate,
  remove,
  deleteOwnAccount,
  publicUser,
};
