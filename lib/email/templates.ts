import type { OutgoingEmail } from '@/lib/email/resend';
import { getConfiguredPublicOrigin } from '@/lib/requestOrigin';

function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const LOCAL_ORIGIN = 'http://localhost:3000';

// Builds an absolute link for an email. `origin` is the request's public
// origin (getPublicOrigin, the same one QR codes use) when the email is sent
// from a user request. Without a request (cron, scripts) it falls back to the
// configured public origin (NEXT_PUBLIC_APP_URL / APP_URL /
// RAILWAY_PUBLIC_DOMAIN), then to the local dev server.
export function appUrl(path: string, origin?: string | null) {
  const base = (origin || getConfiguredPublicOrigin() || LOCAL_ORIGIN).replace(/\/+$/, '');
  return `${base}${path}`;
}

function layout(options: { heading: string; paragraphs: string[]; link: string; linkLabel: string; footer: string }) {
  const body = options.paragraphs
    .map((paragraph) => `<p style="margin:0 0 16px;white-space:pre-wrap">${escapeHtml(paragraph)}</p>`)
    .join('');
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.5;max-width:560px;margin:0 auto;padding:24px">
<h2 style="margin:0 0 16px;font-size:18px">${escapeHtml(options.heading)}</h2>
${body}
<p style="margin:24px 0"><a href="${escapeHtml(options.link)}" style="background:#cc0000;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">${escapeHtml(options.linkLabel)}</a></p>
<p style="margin:0;color:#6b7280;font-size:12px">${escapeHtml(options.footer)}</p>
</body></html>`;
}

export function instructorMessageEmail(options: {
  to: string;
  courseId: string;
  courseTitle: string;
  senderName: string | null;
  subject: string;
  body: string;
  origin?: string | null;
}): OutgoingEmail {
  const from = options.senderName ? `${options.senderName}` : options.courseTitle;
  const link = appUrl(`/course_dashboard?courseId=${encodeURIComponent(options.courseId)}`, options.origin);
  const footer = `Sent from Checkd by ${from}.`;
  return {
    to: options.to,
    subject: `${options.subject} - ${options.courseTitle}`,
    html: layout({ heading: options.subject, paragraphs: [options.body], link, linkLabel: 'Open Checkd', footer }),
    text: `${options.subject}\n\n${options.body}\n\nOpen Checkd: ${link}\n\n${footer}`,
  };
}

export const FEEDBACK_REMINDER_SUBJECT = 'Review your feedback to finish your badge';

export function feedbackReminderBody(badgeTitle: string) {
  return `You passed the assessment for "${badgeTitle}". Review your feedback and submit your rating to finalize the badge.`;
}

export function feedbackReminderEmail(options: {
  to: string;
  courseTitle: string;
  badgeTitle: string;
  badgeSlug: string;
}): OutgoingEmail {
  const link = appUrl(`/badges/${encodeURIComponent(options.badgeSlug)}/feedback`);
  const body = feedbackReminderBody(options.badgeTitle);
  const footer = `Automated reminder from ${options.courseTitle}. Reminders stop once the badge is finalized.`;
  return {
    to: options.to,
    subject: `${FEEDBACK_REMINDER_SUBJECT} - ${options.courseTitle}`,
    html: layout({
      heading: FEEDBACK_REMINDER_SUBJECT,
      paragraphs: [body],
      link,
      linkLabel: 'Review feedback',
      footer,
    }),
    text: `${body}\n\nReview feedback: ${link}\n\n${footer}`,
  };
}

export type SupportTicketEmailInput = {
  ticketId: string;
  categoryLabel: string;
  description: string;
  reporterName: string | null;
  reporterEmail: string;
  attachmentNames: string[];
  page: string | null;
  userAgent: string | null;
  issueUrl: string | null;
  origin?: string | null;
};

// The full ticket for the support inbox. Reply-To is the student, so a reply
// from the inbox goes straight to them.
export function supportInboxEmail(to: string, ticket: SupportTicketEmailInput): OutgoingEmail & { replyTo: string } {
  const reporter = ticket.reporterName ? `${ticket.reporterName} <${ticket.reporterEmail}>` : ticket.reporterEmail;
  const details = [
    `Ticket: ${ticket.ticketId}`,
    `Category: ${ticket.categoryLabel}`,
    `From: ${reporter}`,
    ticket.page ? `Reported from: ${ticket.page}` : null,
    ticket.userAgent ? `Browser: ${ticket.userAgent}` : null,
    `Attachments: ${ticket.attachmentNames.length ? ticket.attachmentNames.join(', ') : 'none'}`,
    `GitHub issue: ${ticket.issueUrl ?? 'not created (see the ticket row in the database)'}`,
  ]
    .filter(Boolean)
    .join('\n');
  const heading = `Support ticket: ${ticket.categoryLabel}`;
  const link = ticket.issueUrl ?? appUrl('/support', ticket.origin);
  const footer = 'Sent by the Checkd support form. Reply to this email to answer the student.';
  return {
    to,
    replyTo: ticket.reporterEmail,
    subject: `[Support][${ticket.categoryLabel}] Ticket ${ticket.ticketId}`,
    html: layout({
      heading,
      paragraphs: [details, ticket.description],
      link,
      linkLabel: ticket.issueUrl ? 'Open GitHub issue' : 'Open Checkd',
      footer,
    }),
    text: `${heading}\n\n${details}\n\n${ticket.description}\n\n${footer}`,
  };
}

export const SUPPORT_CONFIRMATION_SUBJECT = 'We received your support request';

// The automatic reply to the student: confirms receipt and sets expectations.
export function supportConfirmationEmail(ticket: SupportTicketEmailInput): OutgoingEmail {
  const link = appUrl('/', ticket.origin);
  const paragraphs = [
    `Thanks for reporting a problem with Checkd. Your ticket number is ${ticket.ticketId}.`,
    'Support is monitored part-time, so it may take a few business days to hear back. Reply to this email if you have anything to add, and include your ticket number.',
    `What you sent:\n\n${ticket.description}`,
  ];
  const footer = 'Automated reply from Checkd support.';
  return {
    to: ticket.reporterEmail,
    subject: `${SUPPORT_CONFIRMATION_SUBJECT} (${ticket.ticketId})`,
    html: layout({ heading: SUPPORT_CONFIRMATION_SUBJECT, paragraphs, link, linkLabel: 'Back to Checkd', footer }),
    text: `${paragraphs.join('\n\n')}\n\n${footer}`,
  };
}
