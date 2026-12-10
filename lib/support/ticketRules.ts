import type { SupportCategory } from '@prisma/client';

// Prisma Accelerate (prod) caps a query at ~5 MB and Bytes travel base64-encoded
// (~1.33x), so each attachment is saved in its own query and kept at 2 MB.
export const MAX_ATTACHMENTS = 2;
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
export const MAX_DESCRIPTION_LENGTH = 5000;
export const MIN_DESCRIPTION_LENGTH = 10;
// Multipart overhead (boundary, headers, text fields) on top of the files.
export const MAX_REQUEST_BYTES = MAX_ATTACHMENTS * MAX_ATTACHMENT_BYTES + 256 * 1024;
// Tickets one user can submit per hour before getting a 429.
export const MAX_TICKETS_PER_HOUR = 5;

const MAX_FILE_NAME_LENGTH = 120;

export const SUPPORT_CATEGORIES: { value: SupportCategory; label: string; hint: string }[] = [
  { value: 'VISUAL', label: 'Visual', hint: 'Something looks wrong: layout, text, images, colors.' },
  { value: 'FUNCTIONAL', label: 'Functional', hint: "Something doesn't work: a button, a save, a page." },
  { value: 'CRASH', label: 'Crash', hint: 'An error page, a blank screen, or the app stops responding.' },
  { value: 'UNSURE', label: 'Unsure', hint: 'Not sure what kind of problem it is.' },
  {
    value: 'COURSE_CREATION',
    label: 'Request course creation',
    hint: 'Ask for permission to create courses with this account.',
  },
];

export const CATEGORY_LABELS: Record<SupportCategory, string> = {
  VISUAL: 'Visual',
  FUNCTIONAL: 'Functional',
  CRASH: 'Crash',
  UNSURE: 'Unsure',
  COURSE_CREATION: 'Course creation request',
};

// A course creation request has no free-text description: the message is fixed
// and names the email of the account that sent it, which is the one to allow.
export function isFixedMessageCategory(category: SupportCategory) {
  return category === 'COURSE_CREATION';
}

export function courseCreationRequestMessage(email: string) {
  return [
    'Course creation access request',
    '',
    'I would like permission to create courses in Checkd.',
    `Account email: ${email}`,
  ].join('\n');
}

// The accepted types, in the format the form's <input accept> takes.
export const ATTACHMENT_ACCEPT = '.png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.log';

export class SupportValidationError extends Error {}

export function parseCategory(raw: unknown): SupportCategory {
  const value = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (value in CATEGORY_LABELS) return value as SupportCategory;
  throw new SupportValidationError('Choose what kind of problem this is.');
}

export function parseDescription(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').trim() : '';
  if (value.length < MIN_DESCRIPTION_LENGTH) {
    throw new SupportValidationError('Describe the problem in a little more detail.');
  }
  if (value.length > MAX_DESCRIPTION_LENGTH) {
    throw new SupportValidationError(`Descriptions can be at most ${MAX_DESCRIPTION_LENGTH} characters.`);
  }
  return value;
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0) {
  return signature.every((byte, index) => bytes[offset + index] === byte);
}

const ascii = (text: string) => Array.from(text, (char) => char.charCodeAt(0));

// The type comes from the file's own bytes, never the browser's claim, so a
// renamed executable cannot ride along as "screenshot.png".
export function sniffMimeType(bytes: Uint8Array, fileName: string): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp';
  if (startsWith(bytes, ascii('%PDF-'))) return 'application/pdf';
  if (/\.(txt|log)$/i.test(fileName) && isPlainText(bytes)) return 'text/plain';
  return null;
}

function isPlainText(bytes: Uint8Array) {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export function sanitizeFileName(raw: unknown): string {
  const base = (typeof raw === 'string' ? raw : '').split(/[\\/]/).pop() ?? '';
  const cleaned = base
    // Multipart encoders (browsers, undici) send a quote in a filename as %22.
    .replace(/%22/gi, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f"'`<>|*?:]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  return (cleaned || 'attachment').slice(-MAX_FILE_NAME_LENGTH);
}

export type ValidAttachment = { fileName: string; mimeType: string; sizeBytes: number; data: Buffer<ArrayBuffer> };

export async function parseAttachments(entries: FormDataEntryValue[]): Promise<ValidAttachment[]> {
  // An empty <input type="file"> still submits one zero-byte entry.
  const files = entries.filter((entry): entry is File => entry instanceof Blob && entry.size > 0);
  if (files.length > MAX_ATTACHMENTS) {
    throw new SupportValidationError(`Attach at most ${MAX_ATTACHMENTS} files.`);
  }
  const attachments: ValidAttachment[] = [];
  for (const file of files) {
    const fileName = sanitizeFileName('name' in file ? file.name : '');
    if (file.size > MAX_ATTACHMENT_BYTES) {
      throw new SupportValidationError(`"${fileName}" is larger than 2 MB.`);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mimeType = sniffMimeType(bytes, fileName);
    if (!mimeType) {
      throw new SupportValidationError(`"${fileName}" isn't a supported file type (PNG, JPG, GIF, WEBP, PDF, TXT).`);
    }
    attachments.push({ fileName, mimeType, sizeBytes: bytes.byteLength, data: Buffer.from(bytes) });
  }
  return attachments;
}

// The issue tracker is public, so anything that identifies a student is
// removed before text leaves the database: email addresses, BU IDs
// (U + 8 digits) and phone numbers.
export function scrubPersonalDetails(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email removed]')
    .replace(/\bU\d{8}\b/gi, '[BU ID removed]')
    .replace(/(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/g, '[phone removed]');
}

// GitHub notifies anyone @-mentioned in an issue; a zero-width space after the
// @ keeps a pasted "@someone" from pinging a real account.
export function neutralizeMentions(text: string): string {
  return text.replace(/@(?=[A-Za-z0-9-])/g, '@​');
}

export function issueSummary(description: string, maxLength = 60): string {
  const firstLine =
    scrubPersonalDetails(description)
      .split('\n')
      .find((line) => line.trim()) ?? '';
  const collapsed = neutralizeMentions(firstLine.replace(/\s+/g, ' ').trim());
  return collapsed.length > maxLength ? `${collapsed.slice(0, maxLength - 1).trimEnd()}…` : collapsed;
}
