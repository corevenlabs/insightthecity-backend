-- Apply the access rule to existing Stripe-linked memberships too.
-- Preserve valid trials, active subscriptions and manual courtesy accounts without Stripe.
-- Invalidate the local Stripe cache so the next profile refresh verifies recovery immediately.
UPDATE users SET is_premium=FALSE, subscription_synced_at=NULL
WHERE stripe_subscription_id IS NOT NULL AND is_premium=TRUE
  AND subscription_status IN ('past_due','unpaid','incomplete','incomplete_expired','paused','canceled');
