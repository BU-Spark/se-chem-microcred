import { NextRequest, NextResponse } from 'next/server';

import { ensureCurrentUser } from '@/app/api/courses/lib/ensure-user';
import prisma from '@/lib/prisma';
import { sendEmail, type EmailResult } from '@/lib/email/resend';
import { supportConfirmationEmail, supportInboxEmail, type SupportTicketEmailInput } from '@/lib/email/templates';
import { getPublicOrigin } from '@/lib/requestOrigin';
import { createSupportIssue } from '@/lib/support/githubIssue';
import {
  CATEGORY_LABELS,
  MAX_REQUEST_BYTES,
  MAX_TICKETS_PER_HOUR,
  SupportValidationError,
  courseCreationRequestMessage,
  isFixedMessageCategory,
  parseAttachments,
  parseCategory,
  parseDescription,
} from '@/lib/support/ticketRules';

const HOUR_MS = 60 * 60 * 1000;

// TODO: set SUPPORT_EMAIL in .env (and in Railway) to the inbox that receives
// support tickets. Until it is set, tickets are still saved and sent to GitHub,
// but no copy goes to an inbox.
function supportInbox() {
  return process.env.SUPPORT_EMAIL?.trim() || null;
}

// TODO: set SUPPORT_EMAIL_FROM in .env (and in Railway) to the sender for
// support emails, e.g. "Checkd Support <support@your-domain>". It must be on a
// domain verified in Resend, and should differ from EMAIL_FROM so students can
// tell support replies apart from course notifications. Until it is set,
// support emails go out from EMAIL_FROM.
function supportSender() {
  return process.env.SUPPORT_EMAIL_FROM?.trim() || undefined;
}

function optionalText(raw: FormDataEntryValue | null, maxLength: number) {
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, maxLength) : null;
}

// Only an in-app path ("/badges/abc"), never a full URL or query string.
function reportedFromPath(raw: FormDataEntryValue | null) {
  const value = optionalText(raw, 300);
  return value && /^\/[\w\-/.]*$/.test(value) ? value : null;
}

function skipped(error: string): EmailResult {
  return { status: 'SKIPPED', error };
}

// multipart/form-data: category, description, optional page, and up to two
// `attachments` files. The ticket is saved first, so a failed email or GitHub
// call never loses what the student sent.
export async function POST(request: NextRequest) {
  try {
    const user = await ensureCurrentUser();
    if (!user?.email) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

    const recent = await prisma.supportTicket.count({
      where: { userId: user.id, createdAt: { gte: new Date(Date.now() - HOUR_MS) } },
    });
    if (recent >= MAX_TICKETS_PER_HOUR) {
      return NextResponse.json(
        { error: 'You have sent several tickets in the last hour. Please wait a bit before sending another.' },
        { status: 429 }
      );
    }

    if (!(request.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
      return NextResponse.json({ error: 'Send the ticket as form data.' }, { status: 415 });
    }
    // Reject oversized uploads before buffering the whole body.
    if (Number(request.headers.get('content-length') ?? 0) > MAX_REQUEST_BYTES) {
      return NextResponse.json({ error: 'Attachments can be at most 2 MB each.' }, { status: 413 });
    }

    const form = await request.formData();
    let category, description, attachments;
    try {
      category = parseCategory(form.get('category'));
      // A course creation request always names the signed-in account's own
      // email, never anything typed into the form.
      description = isFixedMessageCategory(category)
        ? courseCreationRequestMessage(user.email)
        : parseDescription(form.get('description'));
      attachments = await parseAttachments(form.getAll('attachments'));
    } catch (error) {
      if (error instanceof SupportValidationError) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      throw error;
    }
    const page = reportedFromPath(form.get('page'));
    const userAgent = request.headers.get('user-agent')?.slice(0, 300) ?? null;

    const ticket = await prisma.supportTicket.create({
      data: { userId: user.id, reporterEmail: user.email, reporterName: user.name, category, description },
      select: { id: true },
    });
    try {
      // One query per file keeps each under Accelerate's request size cap.
      for (const attachment of attachments) {
        await prisma.supportTicketAttachment.create({
          data: { ticketId: ticket.id, ...attachment },
          select: { id: true },
        });
      }
    } catch (error) {
      await prisma.supportTicket.delete({ where: { id: ticket.id } }).catch(() => {});
      throw error;
    }

    // The issue goes first so the inbox copy can link to it.
    const issue = await createSupportIssue({
      ticketId: ticket.id,
      category,
      description,
      attachmentCount: attachments.length,
      page,
      userAgent,
    });

    const emailInput: SupportTicketEmailInput = {
      ticketId: ticket.id,
      categoryLabel: CATEGORY_LABELS[category],
      description,
      reporterName: user.name,
      reporterEmail: user.email,
      attachmentNames: attachments.map((attachment) => attachment.fileName),
      page,
      userAgent,
      issueUrl: issue.status === 'CREATED' ? issue.url : null,
      origin: getPublicOrigin(request),
    };
    const inbox = supportInbox();
    const from = supportSender();
    const [inboxResult, confirmationResult] = await Promise.all([
      inbox
        ? sendEmail(
            {
              ...supportInboxEmail(inbox, emailInput),
              from,
              attachments: attachments.map((attachment) => ({
                filename: attachment.fileName,
                content: attachment.data,
              })),
            },
            `support-${ticket.id}-inbox`
          )
        : Promise.resolve(skipped('SUPPORT_EMAIL is not set.')),
      sendEmail(
        { ...supportConfirmationEmail(emailInput), from, ...(inbox ? { replyTo: inbox } : {}) },
        `support-${ticket.id}-confirmation`
      ),
    ]);

    await prisma.supportTicket.update({
      where: { id: ticket.id },
      data: {
        status: issue.status === 'CREATED' ? 'ISSUE_CREATED' : 'FAILED',
        githubIssueNumber: issue.status === 'CREATED' ? issue.number : null,
        githubIssueNodeId: issue.status === 'CREATED' ? issue.nodeId : null,
        githubIssueUrl: issue.status === 'CREATED' ? issue.url : null,
        githubError: issue.status === 'FAILED' ? issue.error : null,
        supportEmailStatus: inboxResult.status,
        confirmationEmailStatus: confirmationResult.status,
      },
    });

    return NextResponse.json(
      { ticketId: ticket.id, confirmationEmailSent: confirmationResult.status === 'SENT' },
      { status: 201 }
    );
  } catch (error) {
    console.error('POST /api/support failed:', error);
    return NextResponse.json({ error: 'Could not send your ticket. Please try again.' }, { status: 500 });
  }
}
