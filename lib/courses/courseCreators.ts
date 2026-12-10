import { normalizeEmail } from '@/lib/text/email';

/**
 * Who may create courses (including duplicating one), set by one server-only env var:
 *
 *   COURSE_CREATOR_EMAILS="prof@bu.edu,ta@bu.edu"
 *
 * Unset or empty → anyone signed in may create (local dev, staging).
 * Set → only the listed emails may create (production).
 *
 * Editing an existing course is not affected. We can't key this off NODE_ENV:
 * staging runs `next start` on Railway, so it is `production` too.
 */

let warnedOpenInProduction = false;

export function getCourseCreatorEmails(): string[] {
  return (process.env.COURSE_CREATOR_EMAILS ?? '')
    .split(',')
    .map((email) => normalizeEmail(email))
    .filter((email): email is string => Boolean(email));
}

export function canCreateCourse(email?: string | null): boolean {
  const allowed = getCourseCreatorEmails();

  if (allowed.length === 0) {
    if (process.env.NODE_ENV === 'production' && !warnedOpenInProduction) {
      warnedOpenInProduction = true;
      console.warn('COURSE_CREATOR_EMAILS is not set: any signed-in user can create courses.');
    }
    return true;
  }

  const normalized = normalizeEmail(email);
  return normalized !== null && allowed.includes(normalized);
}

export const COURSE_CREATION_FORBIDDEN_MESSAGE = 'Your account is not allowed to create courses.';
