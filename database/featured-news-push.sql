BEGIN;
ALTER TABLE push_automations DROP CONSTRAINT IF EXISTS push_automations_kind_check;
ALTER TABLE push_automations ADD CONSTRAINT push_automations_kind_check CHECK (kind IN ('saved_reminders','new_experiences','featured_ny_news','featured_ny_plans'));
ALTER TABLE push_automations ADD COLUMN IF NOT EXISTS enabled_since TIMESTAMPTZ;
ALTER TABLE push_automations ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ;
ALTER TABLE push_automations ADD COLUMN IF NOT EXISTS last_error VARCHAR(80);
-- Only new publications after this activation; never notify the historic archive.
INSERT INTO push_automations(kind,enabled,enabled_since) VALUES
 ('featured_ny_news',TRUE,NOW()),('featured_ny_plans',TRUE,NOW()) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS push_news_slots (
 kind VARCHAR(30) NOT NULL REFERENCES push_automations(kind),
 slot_date DATE NOT NULL,
 status VARCHAR(12) NOT NULL CHECK(status IN ('empty','queued')),
 post_id INTEGER,
 campaign_id INTEGER REFERENCES push_campaigns(id) ON DELETE SET NULL,
 checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 PRIMARY KEY(kind,slot_date)
);
-- Public article identifiers only: no account, device, or consent data here.
CREATE TABLE IF NOT EXISTS push_news_announced_posts (
 post_id INTEGER PRIMARY KEY,
 kind VARCHAR(30) NOT NULL,
 campaign_id INTEGER REFERENCES push_campaigns(id) ON DELETE SET NULL,
 announced_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE push_campaigns ADD COLUMN IF NOT EXISTS news_post_id INTEGER;
ALTER TABLE push_campaigns ADD COLUMN IF NOT EXISTS news_expires_at TIMESTAMPTZ;
COMMIT;
