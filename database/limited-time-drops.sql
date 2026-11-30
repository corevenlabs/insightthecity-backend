BEGIN;
ALTER TABLE experiences ADD COLUMN IF NOT EXISTS drop_offer JSONB;
CREATE TABLE IF NOT EXISTS drop_redemptions (
 id BIGSERIAL PRIMARY KEY,
 experience_id VARCHAR(120) NOT NULL REFERENCES experiences(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 offer_version TEXT NOT NULL,
 token_hash VARCHAR(64) UNIQUE NOT NULL,
 benefit TEXT NOT NULL,
 instructions TEXT,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 expires_at TIMESTAMPTZ NOT NULL,
 redeemed_at TIMESTAMPTZ,
 revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS drop_redemptions_inventory ON drop_redemptions(experience_id,offer_version);
COMMIT;
