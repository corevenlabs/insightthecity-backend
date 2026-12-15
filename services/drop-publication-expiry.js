const db = require('../config/db');
const offers = require('./drop-offer');
function shouldWithdraw(drop, now = Date.now()) {
  return drop?.afterEnd === 'unpublish' && offers.phase(drop, now) === 'ended';
}
// Only the explicit new policy can retire a publication. Legacy Drops stay unchanged.
async function run(connection = db) {
  const result = await connection.query(`UPDATE experiences SET is_published=FALSE,updated_at=NOW()
    WHERE is_published=TRUE AND CASE
      WHEN drop_offer->>'enabled'='true' AND drop_offer->>'afterEnd'='unpublish'
      THEN NULLIF(drop_offer->>'endsAt','')::timestamptz<=NOW()
      ELSE FALSE END
    RETURNING id`);
  return { withdrawn: result.rowCount };
}
module.exports = { shouldWithdraw, run };
