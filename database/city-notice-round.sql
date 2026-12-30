-- Track a response to this invitation separately from the user's actual promotional preference.
-- Existing choices and consent evidence are retained; NULL allows the new one-time invitation.
ALTER TABLE users ADD COLUMN IF NOT EXISTS push_city_notice_round VARCHAR(40);
