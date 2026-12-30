require("dotenv").config();
const fs = require("fs");
const path = require("path");
const db = require("../config/db");

(async () => {
  try {
    for (const file of ["schema.sql", "experience-gallery.sql", "experience-location.sql", "experience-branches.sql", "partner-crm.sql", "partner-checkout.sql", "account-deletion.sql", "legal-evidence.sql", "private-avatars.sql", "web-account-deletion.sql", "security-hardening.sql", "app-session-operations.sql", "membership-launch.sql", "membership-payment-alerts.sql", "ai-consent.sql", "apple-auth.sql", "google-auth.sql", "experience-drafts.sql", "experience-draft-activity.sql", "partner-publications.sql", "experience-social-links.sql", "password-change-notifications.sql", "chat-catalog-context.sql", "content-translations.sql", "retire-downloadable-guides.sql", "marketing-consent.sql", "experience-itc-recommended.sql", "external-benefit-schedule.sql", "private-benefit-code.sql", "push-notifications.sql", "push-campaigns.sql", "city-notice-round.sql", "push-automations.sql", "push-retention.sql", "push-privacy.sql", "news-posts.sql", "partner-campaigns.sql", "partner-campaign-sandbox.sql", "limited-time-drops.sql", "featured-news-push.sql", "membership-payment-access.sql", "remove-retired-sample-experiences.sql"]) {
      const sql = fs.readFileSync(path.join(__dirname, file), "utf8");
      await db.query(sql);
      console.log(`✅ Migración aplicada (${file})`);
    }
  } catch (err) {
    console.error("❌ Error en migración:", err.message);
    process.exitCode = 1;
  } finally {
    await db.end();
  }
})();
