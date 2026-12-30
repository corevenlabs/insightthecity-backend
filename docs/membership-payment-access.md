# Membership access after a failed payment

Stripe statuses `active` and `trialing` grant consumer Premium. `past_due` does not grant access while collection is retried. Other non-current statuses also do not grant access. Valid scheduled cancellations stay active until Stripe changes the status; courtesy accounts without a Stripe subscription keep their manual grant.

Verified invoice events synchronize the current subscription before sending payment notices. A recovered payment can restore access through `invoice.paid`, the subscription webhook or profile refresh. Delayed failure events retrieve current Stripe state rather than applying an old payload. Consent, payment retries, subscription cancellations and payment methods are unchanged.

The existing subscription remains linked while overdue. Checkout rejects a second subscription, and the administrator cannot use the Premium switch to bypass a non-current Stripe subscription. QR and private-link endpoints continue to check the current database flag, so an existing user session cannot bypass suspension.

`membership-payment-access.sql` applies the policy to existing Stripe-linked accounts with non-current cached states and clears the synchronization timestamp. The next profile refresh checks Stripe immediately. It neither disables accounts nor deletes subscriptions. It preserves active subscriptions, valid trials and courtesy accounts with no Stripe subscription.

Validation uses fake Stripe and mail transports and a guarded local PostgreSQL database (`itc_crm_test`). No real charge, cancellation, notification or customer email is part of the tests. This is a backend-only change; it does not require a mobile build or OTA publication.
