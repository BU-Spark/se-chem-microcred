/** @jest-environment node */

import { File as NodeFile } from 'node:buffer';
import {
  MAX_ATTACHMENT_BYTES,
  SupportValidationError,
  courseCreationRequestMessage,
  isFixedMessageCategory,
  issueSummary,
  neutralizeMentions,
  parseAttachments,
  parseCategory,
  parseDescription,
  sanitizeFileName,
  scrubPersonalDetails,
  sniffMimeType,
} from './ticketRules';

// Jest's node environment has no global File; Node's own is the same class.
const File = NodeFile as unknown as typeof globalThis.File;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const file = (bytes: number[] | Uint8Array, name: string, type = 'application/octet-stream') =>
  new File([new Uint8Array(bytes)], name, { type });

describe('parseCategory', () => {
  it('accepts the four categories, case-insensitively', () => {
    expect(parseCategory('crash')).toBe('CRASH');
    expect(parseCategory('UNSURE')).toBe('UNSURE');
    expect(parseCategory('course_creation')).toBe('COURSE_CREATION');
  });

  it('rejects anything else', () => {
    expect(() => parseCategory('urgent')).toThrow(SupportValidationError);
    expect(() => parseCategory(null)).toThrow(SupportValidationError);
  });
});

describe('course creation requests', () => {
  it('use a fixed message naming the account email', () => {
    expect(isFixedMessageCategory('COURSE_CREATION')).toBe(true);
    expect(isFixedMessageCategory('CRASH')).toBe(false);
    expect(courseCreationRequestMessage('prof@bu.edu')).toContain('Account email: prof@bu.edu');
  });
});

describe('parseDescription', () => {
  it('trims and normalizes line endings', () => {
    expect(parseDescription('  The page is blank\r\nafter login  ')).toBe('The page is blank\nafter login');
  });

  it('rejects too short and too long text', () => {
    expect(() => parseDescription('broken')).toThrow('more detail');
    expect(() => parseDescription('x'.repeat(5001))).toThrow('at most 5000');
  });
});

describe('sniffMimeType', () => {
  it('detects types from bytes, not the file name', () => {
    expect(sniffMimeType(new Uint8Array(PNG), 'shot.jpg')).toBe('image/png');
    expect(sniffMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'x')).toBe('image/jpeg');
    expect(sniffMimeType(new TextEncoder().encode('%PDF-1.7'), 'doc')).toBe('application/pdf');
    expect(sniffMimeType(new TextEncoder().encode('GIF89a...'), 'a')).toBe('image/gif');
    expect(sniffMimeType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '), 'a')).toBe('image/webp');
  });

  it('accepts plain text only with a .txt/.log name', () => {
    const text = new TextEncoder().encode('console error: boom');
    expect(sniffMimeType(text, 'console.log')).toBe('text/plain');
    expect(sniffMimeType(text, 'console.html')).toBeNull();
  });

  it('rejects binaries dressed up as images or text', () => {
    expect(sniffMimeType(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), 'setup.png')).toBeNull();
    expect(sniffMimeType(new Uint8Array([0x61, 0x00, 0x62]), 'notes.txt')).toBeNull();
  });
});

describe('parseAttachments', () => {
  it('ignores the empty entry an untouched file input submits', async () => {
    expect(await parseAttachments([file([], '')])).toEqual([]);
  });

  it('returns sniffed type, size and a clean name', async () => {
    const [attachment] = await parseAttachments([file(PNG, '../../"evil".png', 'text/html')]);
    expect(attachment).toMatchObject({ fileName: 'evil.png', mimeType: 'image/png', sizeBytes: PNG.length });
    expect(Buffer.isBuffer(attachment.data)).toBe(true);
  });

  it('rejects more than two files, oversized files and unsupported types', async () => {
    await expect(parseAttachments([file(PNG, 'a.png'), file(PNG, 'b.png'), file(PNG, 'c.png')])).rejects.toThrow(
      'at most 2'
    );
    const big = new Uint8Array(MAX_ATTACHMENT_BYTES + 1);
    big.set(PNG);
    await expect(parseAttachments([file(big, 'big.png')])).rejects.toThrow('larger than 2 MB');
    await expect(parseAttachments([file([1, 2, 3], 'thing.exe')])).rejects.toThrow('supported file type');
  });
});

describe('sanitizeFileName', () => {
  it('falls back when nothing usable is left', () => {
    expect(sanitizeFileName('...')).toBe('attachment');
    expect(sanitizeFileName(undefined)).toBe('attachment');
  });
});

describe('scrubPersonalDetails', () => {
  it('removes emails, BU IDs and phone numbers', () => {
    const scrubbed = scrubPersonalDetails('I am jane.doe@bu.edu, ID U12345678, call 617-555-0123 or (617) 555 0123.');
    expect(scrubbed).toBe('I am [email removed], ID [BU ID removed], call [phone removed] or [phone removed].');
  });

  it('leaves ordinary text alone', () => {
    expect(scrubPersonalDetails('Badge 3 of 12 failed at 10:45')).toBe('Badge 3 of 12 failed at 10:45');
  });
});

describe('neutralizeMentions', () => {
  it('breaks @mentions so GitHub does not notify anyone', () => {
    expect(neutralizeMentions('ping @octocat')).toBe('ping @​octocat');
    expect(neutralizeMentions('a @ b')).toBe('a @ b');
  });
});

describe('issueSummary', () => {
  it('uses the first non-empty line, scrubbed and shortened', () => {
    expect(issueSummary('\n\nLogin as me@bu.edu fails\nmore detail')).toBe('Login as [email removed] fails');
    const long = issueSummary('a'.repeat(100));
    expect(long).toHaveLength(60);
    expect(long.endsWith('…')).toBe(true);
  });
});
