import { NextResponse } from 'next/server';
import { currentUser } from '@clerk/nextjs/server';
import { BadgeStatus, SurveyContext } from '@prisma/client';
import prisma from '../../../../../lib/prisma';
import { reconcileStudentBadgeCourse } from '../../../../../lib/badges/badge-satisfaction.service';
import { normalizeEmail } from '@/lib/text/email';

type RouteContext = {
  params: Promise<{
    badgeId: string;
  }>;
};

export async function POST(request: Request, context: RouteContext) {
  const { badgeId } = await context.params;

  if (!badgeId) {
    return NextResponse.json({ error: 'Missing badge id.' }, { status: 400 });
  }

  let payload: { email?: string; rating?: number; comment?: string | null };

  try {
    payload = (await request.json()) as { email?: string; rating?: number; comment?: string | null };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload.' }, { status: 400 });
  }

  // Identify the student from the Clerk session, never from the request body:
  // trusting a body email would let anyone finalize (and rate) another
  // student's badge. Clients may still send `email`; it is ignored.
  const clerkUser = await currentUser();
  const email = normalizeEmail(clerkUser?.emailAddresses?.[0]?.emailAddress);

  if (!email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // user.findUnique and studentBadge.findUnique are independent reads; the badge
  // lookup keys off email->id, but Clerk emails are the same identity, so we can
  // resolve the badge by email-derived studentId via a relation filter in
  // parallel instead of serializing the two round-trips.
  const [user, studentBadge, surveyPrompt] = await Promise.all([
    prisma.user.findUnique({
      where: { email },
      select: { id: true },
    }),
    prisma.studentBadge.findFirst({
      where: {
        badgeId,
        student: { email },
      },
    }),
    prisma.surveyPrompt.findFirst({
      where: {
        badgeId,
        context: SurveyContext.BADGE,
      },
      select: { id: true },
    }),
  ]);

  if (!user) {
    return NextResponse.json({ error: 'Student not found.' }, { status: 404 });
  }

  if (!studentBadge) {
    return NextResponse.json({ error: 'Badge enrollment not found.' }, { status: 404 });
  }

  if (studentBadge.status === BadgeStatus.COMPLETED) {
    return NextResponse.json({ status: studentBadge.status }, { status: 200 });
  }

  // Finalization is the pass-path acknowledge+rate: it applies only while the badge
  // sits in IN_REVIEW on a passing attempt. A failed IN_REVIEW attempt acknowledges
  // through the feedback route instead, so guard against finalizing a fail.
  if (studentBadge.status !== BadgeStatus.IN_REVIEW) {
    return NextResponse.json({ error: 'Badge is not ready for finalization.' }, { status: 409 });
  }

  const latestAttempt = await prisma.assessmentAttempt.findFirst({
    where: { studentId: user.id, badgeId },
    orderBy: [{ completedAt: 'desc' }, { createdAt: 'desc' }],
    select: { passed: true },
  });

  if (latestAttempt?.passed !== true) {
    return NextResponse.json({ error: 'Badge is not ready for finalization.' }, { status: 409 });
  }

  // Record the survey response (if any) and finalize the badge atomically so a
  // double-submit can't apply one without the other. NOTE: SurveyResponse has
  // no unique key on (promptId, studentId), so this tx guarantees atomicity of
  // the two writes but not de-duplication of concurrent first-time creates —
  // that requires a unique-constraint migration (tracked separately).
  const updated = await prisma.$transaction(async (tx) => {
    if (surveyPrompt) {
      const existingResponse = await tx.surveyResponse.findFirst({
        where: {
          promptId: surveyPrompt.id,
          studentId: user.id,
        },
      });

      if (existingResponse) {
        await tx.surveyResponse.update({
          where: { id: existingResponse.id },
          data: {
            rating: payload.rating ?? existingResponse.rating,
            comment: payload.comment ?? existingResponse.comment,
          },
        });
      } else {
        await tx.surveyResponse.create({
          data: {
            promptId: surveyPrompt.id,
            studentId: user.id,
            rating: payload.rating ?? 3,
            comment: payload.comment ?? null,
          },
        });
      }
    }

    // Submitting the rating is the single action that finalizes: it acknowledges
    // the feedback and awards the badge together (pass-path acknowledge + rate).
    const finalizedAt = new Date();
    const finalized = await tx.studentBadge.update({
      where: { id: studentBadge.id },
      data: {
        status: BadgeStatus.COMPLETED,
        awardedAt: studentBadge.awardedAt ?? finalizedAt,
        feedbackReviewedAt: studentBadge.feedbackReviewedAt ?? finalizedAt,
      },
    });

    // Completing this badge also earns any badge it SATISFIES in this course.
    await reconcileStudentBadgeCourse(tx, { studentId: user.id, badgeId });

    return finalized;
  });

  return NextResponse.json({ status: updated.status }, { status: 200 });
}
