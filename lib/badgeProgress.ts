import { BadgeStatus, Prisma } from '@prisma/client';

import { evaluateBadgeReadiness, uniqueLessonIds } from './badgeReadiness';

type BadgeProgressClient = Prisma.TransactionClient;

type SyncLessonBadgesResult = {
  readyForAssessment: boolean;
};

type BadgeWithRequirements = {
  id: string;
  requirements: Array<{ lessonId: string | null }>;
};

// Loads the progress rows the readiness rule needs, then defers the decision to the
// pure predicate in lib/badgeReadiness.ts so the same rule can run outside a
// transaction (checker surfaces, home pending-work aggregate).
async function isBadgeReadyForAssessment(tx: BadgeProgressClient, studentId: string, badge: BadgeWithRequirements) {
  const requirementLessonIds = uniqueLessonIds(badge.requirements.map((requirement) => requirement.lessonId));

  if (requirementLessonIds.length === 0) {
    return false;
  }

  const lessonProgresses = await tx.lessonProgress.findMany({
    where: { studentId, lessonId: { in: requirementLessonIds } },
    select: { lessonId: true, status: true, percentComplete: true, lastGradePassed: true },
  });

  return evaluateBadgeReadiness(requirementLessonIds, lessonProgresses).ready;
}

async function latestAssessmentFailed(
  tx: Pick<BadgeProgressClient, 'assessmentAttempt'>,
  studentId: string,
  badgeId: string
) {
  const latestAttempt = await tx.assessmentAttempt.findFirst({
    where: { studentId, badgeId },
    orderBy: [{ completedAt: 'desc' }, { createdAt: 'desc' }],
    select: { passed: true },
  });

  return latestAttempt?.passed === false;
}

export async function syncLessonBadgesForStudent(
  tx: BadgeProgressClient,
  {
    studentId,
    lessonId,
  }: {
    studentId: string;
    lessonId: string;
  }
): Promise<SyncLessonBadgesResult> {
  const badgeRequirements = await tx.badgeRequirement.findMany({
    where: { lessonId },
    select: {
      badge: {
        select: {
          id: true,
          requirements: {
            select: { lessonId: true },
          },
        },
      },
    },
  });

  const badgesById = new Map<string, BadgeWithRequirements>();
  for (const requirement of badgeRequirements) {
    badgesById.set(requirement.badge.id, requirement.badge);
  }

  let readyForAssessment = false;

  for (const badge of badgesById.values()) {
    const studentBadge = await tx.studentBadge.upsert({
      where: {
        studentId_badgeId: {
          studentId,
          badgeId: badge.id,
        },
      },
      create: {
        studentId,
        badgeId: badge.id,
        status: BadgeStatus.LEARNING,
      },
      update: {},
    });

    if (studentBadge.status !== BadgeStatus.LEARNING) {
      continue;
    }

    if (await latestAssessmentFailed(tx, studentId, badge.id)) {
      continue;
    }

    const isReady = await isBadgeReadyForAssessment(tx, studentId, badge);

    if (!isReady) {
      continue;
    }

    // QEV is cleared: leave LEARNING for READY_FOR_ASSESSMENT and stamp the
    // milestone. qevPassedAt is what makes the badge status honest under Model B —
    // from here on the status means something, and a later failed assessment keeps
    // the student at READY_FOR_ASSESSMENT rather than lying with LEARNING.
    await tx.studentBadge.update({
      where: { id: studentBadge.id },
      data: {
        status: BadgeStatus.READY_FOR_ASSESSMENT,
        qevPassedAt: studentBadge.qevPassedAt ?? new Date(),
      },
    });
    readyForAssessment = true;
  }

  return { readyForAssessment };
}

type SyncBadgeClient = Pick<
  Prisma.TransactionClient,
  'badgeRequirement' | 'studentBadge' | 'assessmentAttempt' | 'lessonProgress'
>;

/**
 * Same rule as syncLessonBadgesForStudent, for one badge. The assessment code and
 * QR routes only care whether *this* badge is ready, so they use this instead of
 * re-syncing every badge on every lesson the badge touches.
 *
 * It needs no transaction: the four reads are independent and run in parallel,
 * and the promotion is a guarded updateMany (status must still be LEARNING), so a
 * concurrent writer that already moved the badge on is never overwritten.
 */
export async function syncBadgeForStudent(
  client: SyncBadgeClient,
  { studentId, badgeId }: { studentId: string; badgeId: string }
): Promise<SyncLessonBadgesResult> {
  const [studentBadge, requirements, failedLast, lessonProgresses] = await Promise.all([
    client.studentBadge.upsert({
      where: { studentId_badgeId: { studentId, badgeId } },
      create: { studentId, badgeId, status: BadgeStatus.LEARNING },
      update: {},
      select: { id: true, status: true, qevPassedAt: true },
    }),
    client.badgeRequirement.findMany({ where: { badgeId }, select: { lessonId: true } }),
    latestAssessmentFailed(client, studentId, badgeId),
    client.lessonProgress.findMany({
      where: { studentId, lesson: { badgeRequirements: { some: { badgeId } } } },
      select: { lessonId: true, status: true, percentComplete: true, lastGradePassed: true },
    }),
  ]);

  if (studentBadge.status !== BadgeStatus.LEARNING || failedLast) {
    return { readyForAssessment: false };
  }

  const requirementLessonIds = uniqueLessonIds(requirements.map((requirement) => requirement.lessonId));
  if (!evaluateBadgeReadiness(requirementLessonIds, lessonProgresses).ready) {
    return { readyForAssessment: false };
  }

  const promoted = await client.studentBadge.updateMany({
    where: { id: studentBadge.id, status: BadgeStatus.LEARNING },
    data: {
      status: BadgeStatus.READY_FOR_ASSESSMENT,
      qevPassedAt: studentBadge.qevPassedAt ?? new Date(),
    },
  });

  return { readyForAssessment: promoted.count > 0 };
}
