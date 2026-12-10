/** @jest-environment node */

import { File as NodeFile } from 'node:buffer';
import type { NextRequest } from 'next/server';

import { POST } from '../app/api/support/route';
import { ensureCurrentUser } from '../app/api/courses/lib/ensure-user';
import prisma from '../lib/prisma';
import { sendEmail } from '../lib/email/resend';
import { createSupportIssue } from '../lib/support/githubIssue';

// Jest's node environment has no global File; Node's own is the same class.
const File = NodeFile as unknown as typeof globalThis.File;

jest.mock('../app/api/courses/lib/ensure-user', () => ({ ensureCurrentUser: jest.fn() }));

jest.mock('../lib/email/resend', () => ({ sendEmail: jest.fn() }));

jest.mock('../lib/support/githubIssue', () => ({ createSupportIssue: jest.fn() }));

jest.mock('../lib/prisma', () => ({
  __esModule: true,
  default: {
    supportTicket: { count: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
    supportTicketAttachment: { create: jest.fn() },
  },
}));

const mockUser = ensureCurrentUser as jest.Mock;
const mockSendEmail = sendEmail as jest.Mock;
const mockCreateIssue = createSupportIssue as jest.Mock;
const mockPrisma = prisma as unknown as {
  supportTicket: { count: jest.Mock; create: jest.Mock; update: jest.Mock; delete: jest.Mock };
  supportTicketAttachment: { create: jest.Mock };
};

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function postTicket(fields: Record<string, string>, files: File[] = []) {
  const form = new FormData();
  Object.entries(fields).forEach(([key, value]) => form.set(key, value));
  files.forEach((file) => form.append('attachments', file));
  return POST(new Request('http://localhost/api/support', { method: 'POST', body: form }) as unknown as NextRequest);
}

const validFields = {
  category: 'FUNCTIONAL',
  description: 'The save button does nothing on the badge page.',
  page: '/badges/abc',
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.SUPPORT_EMAIL = 'support@example.edu';
  process.env.SUPPORT_EMAIL_FROM = 'Checkd Support <help@example.edu>';
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockUser.mockResolvedValue({ id: 'user-1', email: 'student@bu.edu', name: 'Sam Student' });
  mockPrisma.supportTicket.count.mockResolvedValue(0);
  mockPrisma.supportTicket.create.mockResolvedValue({ id: 'tkt_1' });
  mockPrisma.supportTicketAttachment.create.mockResolvedValue({ id: 'att_1' });
  mockPrisma.supportTicket.update.mockResolvedValue({});
  mockSendEmail.mockResolvedValue({ status: 'SENT', id: 'email-1' });
  mockCreateIssue.mockResolvedValue({
    status: 'CREATED',
    number: 7,
    nodeId: 'I_7',
    url: 'https://github.com/BU-Spark/se-chem-microcred/issues/7',
  });
});

describe('POST /api/support', () => {
  it('requires a signed-in user', async () => {
    mockUser.mockResolvedValue(null);
    const response = await postTicket(validFields);
    expect(response.status).toBe(401);
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled();
  });

  it('saves the ticket, creates the issue and sends both emails', async () => {
    const response = await postTicket(validFields, [new File([PNG], 'screen.png', { type: 'image/png' })]);

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ticketId: 'tkt_1', confirmationEmailSent: true });

    expect(mockPrisma.supportTicket.create).toHaveBeenCalledWith({
      data: {
        userId: 'user-1',
        reporterEmail: 'student@bu.edu',
        reporterName: 'Sam Student',
        category: 'FUNCTIONAL',
        description: validFields.description,
      },
      select: { id: true },
    });
    expect(mockPrisma.supportTicketAttachment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ ticketId: 'tkt_1', fileName: 'screen.png', mimeType: 'image/png' }),
      })
    );
    expect(mockCreateIssue).toHaveBeenCalledWith(
      expect.objectContaining({ ticketId: 'tkt_1', category: 'FUNCTIONAL', attachmentCount: 1, page: '/badges/abc' })
    );

    const inbox = mockSendEmail.mock.calls.find(([, key]) => key === 'support-tkt_1-inbox')?.[0];
    expect(inbox).toMatchObject({ to: 'support@example.edu', replyTo: 'student@bu.edu' });
    expect(inbox.attachments).toEqual([{ filename: 'screen.png', content: expect.any(Buffer) }]);
    expect(inbox.text).toContain('https://github.com/BU-Spark/se-chem-microcred/issues/7');

    const confirmation = mockSendEmail.mock.calls.find(([, key]) => key === 'support-tkt_1-confirmation')?.[0];
    expect(confirmation).toMatchObject({ to: 'student@bu.edu', replyTo: 'support@example.edu' });
    expect(confirmation.attachments).toBeUndefined();

    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith({
      where: { id: 'tkt_1' },
      data: {
        status: 'ISSUE_CREATED',
        githubIssueNumber: 7,
        githubIssueNodeId: 'I_7',
        githubIssueUrl: 'https://github.com/BU-Spark/se-chem-microcred/issues/7',
        githubError: null,
        supportEmailStatus: 'SENT',
        confirmationEmailStatus: 'SENT',
      },
    });
  });

  it('sends a course creation request with the fixed message and the account email', async () => {
    const response = await postTicket(
      { category: 'COURSE_CREATION', description: 'please let other@bu.edu create courses' },
      [new File([PNG], 'screen.png', { type: 'image/png' })]
    );

    expect(response.status).toBe(201);
    const description = mockPrisma.supportTicket.create.mock.calls[0][0].data.description;
    expect(description).toContain('Account email: student@bu.edu');
    expect(description).not.toContain('other@bu.edu');
    expect(mockPrisma.supportTicket.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ category: 'COURSE_CREATION' }) })
    );
    expect(mockCreateIssue).toHaveBeenCalledWith(expect.objectContaining({ category: 'COURSE_CREATION', description }));

    const inbox = mockSendEmail.mock.calls.find(([, key]) => key === 'support-tkt_1-inbox')?.[0];
    expect(inbox.subject).toContain('[Course creation request]');
    expect(inbox.text).toContain('Account email: student@bu.edu');
  });

  it('accepts a course creation request with no description at all', async () => {
    const response = await postTicket({ category: 'COURSE_CREATION' });
    expect(response.status).toBe(201);
  });

  it('keeps the ticket and marks it FAILED when GitHub fails', async () => {
    mockCreateIssue.mockResolvedValue({ status: 'FAILED', error: 'GitHub 401: Bad credentials' });

    const response = await postTicket(validFields);

    expect(response.status).toBe(201);
    expect(mockSendEmail).toHaveBeenCalledTimes(2);
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'FAILED',
          githubIssueNumber: null,
          githubError: 'GitHub 401: Bad credentials',
        }),
      })
    );
    expect(mockPrisma.supportTicket.delete).not.toHaveBeenCalled();
  });

  it('skips the inbox copy when SUPPORT_EMAIL is not set', async () => {
    delete process.env.SUPPORT_EMAIL;

    const response = await postTicket(validFields);

    expect(response.status).toBe(201);
    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockSendEmail.mock.calls[0][1]).toBe('support-tkt_1-confirmation');
    expect(mockPrisma.supportTicket.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ supportEmailStatus: 'SKIPPED' }) })
    );
  });

  it.each([
    [{ ...validFields, category: 'URGENT' }, 'Choose what kind of problem'],
    [{ ...validFields, description: 'broken' }, 'more detail'],
  ])('rejects invalid input %#', async (fields, message) => {
    const response = await postTicket(fields);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(message);
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled();
  });

  it('rejects unsupported and extra files before saving anything', async () => {
    const exe = new File([new Uint8Array([0x4d, 0x5a])], 'screen.png', { type: 'image/png' });
    expect((await postTicket(validFields, [exe])).status).toBe(400);

    const png = () => new File([PNG], 'a.png', { type: 'image/png' });
    expect((await postTicket(validFields, [png(), png(), png()])).status).toBe(400);
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled();
  });

  it('drops a page value that is not an in-app path', async () => {
    await postTicket({ ...validFields, page: 'https://evil.example/?email=a@b.c' });
    expect(mockCreateIssue).toHaveBeenCalledWith(expect.objectContaining({ page: null }));
  });

  it('rate-limits after five tickets in an hour', async () => {
    mockPrisma.supportTicket.count.mockResolvedValue(5);
    const response = await postTicket(validFields);
    expect(response.status).toBe(429);
    expect(mockPrisma.supportTicket.create).not.toHaveBeenCalled();
  });

  it('removes the half-saved ticket when an attachment fails to save', async () => {
    mockPrisma.supportTicketAttachment.create.mockRejectedValue(new Error('payload too large'));

    const response = await postTicket(validFields, [new File([PNG], 'a.png', { type: 'image/png' })]);

    expect(response.status).toBe(500);
    expect(mockPrisma.supportTicket.delete).toHaveBeenCalledWith({ where: { id: 'tkt_1' } });
    expect(mockCreateIssue).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it('sends both support emails from SUPPORT_EMAIL_FROM', async () => {
    await postTicket(validFields);

    expect(mockSendEmail).toHaveBeenCalledTimes(2);
    for (const [email] of mockSendEmail.mock.calls) {
      expect(email.from).toBe('Checkd Support <help@example.edu>');
    }
  });

  it('leaves the sender unset (so EMAIL_FROM applies) without SUPPORT_EMAIL_FROM', async () => {
    delete process.env.SUPPORT_EMAIL_FROM;

    await postTicket(validFields);

    for (const [email] of mockSendEmail.mock.calls) {
      expect(email.from).toBeUndefined();
    }
  });
});
