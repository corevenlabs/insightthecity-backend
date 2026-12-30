const OPERATION_ID = 'city-notification-optin-2026-12-30';

async function revokeAppUserSessions(db, operationId = OPERATION_ID) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['app-session-operation:' + operationId]);
    const previous = (await client.query('SELECT performed_at,affected_accounts FROM app_session_operations WHERE operation_id=$1', [operationId])).rows[0];
    if (previous) {
      await client.query('COMMIT');
      return { operationId, applied: false, alreadyApplied: true, affectedAccounts: previous.affected_accounts, performedAt: previous.performed_at };
    }
    // Existing user middleware checks sv against this counter. Staff uses admins, a separate table.
    const result = await client.query('UPDATE users SET session_version=session_version+1 WHERE is_active=TRUE');
    const saved = (await client.query('INSERT INTO app_session_operations(operation_id,affected_accounts) VALUES($1,$2) RETURNING performed_at', [operationId, result.rowCount])).rows[0];
    await client.query('COMMIT');
    return { operationId, applied: true, alreadyApplied: false, affectedAccounts: result.rowCount, performedAt: saved.performed_at };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function main() {
  const db = require('../config/db');
  try {
    if (process.env.APPLY_APP_SESSION_RESET !== 'true') {
      const row = (await db.query('SELECT COUNT(*)::int AS active_accounts FROM users WHERE is_active=TRUE')).rows[0];
      const previous = (await db.query('SELECT performed_at,affected_accounts FROM app_session_operations WHERE operation_id=$1', [OPERATION_ID])).rows[0];
      console.log(JSON.stringify({ operationId: OPERATION_ID, dryRun: true, activeAccounts: row.active_accounts, alreadyApplied: !!previous, affectedAccounts: previous?.affected_accounts ?? 0 }));
      return;
    }
    console.log(JSON.stringify(await revokeAppUserSessions(db)));
  } finally { await db.end(); }
}
if (require.main === module) main().catch(error => { console.error('APP_SESSION_RESET_FAILED', error.code || 'UNKNOWN'); process.exitCode = 1; });
module.exports = { OPERATION_ID, revokeAppUserSessions };
