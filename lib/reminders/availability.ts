// Server-only: whether automated feedback reminders can actually go out.
//
// Reminders are sent by the scheduled call to /api/cron/feedback-reminders, which
// refuses every request when CRON_SECRET is unset. Without it nothing is sent
// (neither the email nor the in-app message), so the UI hides the setting rather
// than let an instructor believe reminders are running.
export function areFeedbackRemindersAvailable() {
  return Boolean(process.env.CRON_SECRET?.trim());
}
