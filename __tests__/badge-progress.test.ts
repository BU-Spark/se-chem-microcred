/** @jest-environment node */

import { BadgeStatus, LessonStatus } from '@prisma/client';

import { syncBadgeForStudent, syncLessonBadgesForStudent } from '../lib/badgeProgress';

function createTx({
  latestAssessmentPassed,
  lessonProgress = { status: LessonStatus.COMPLETED, percentComplete: 100, lastGradePassed: true },
}: {
  latestAssessmentPassed: boolean | null;
  lessonProgress?: { status: LessonStatus; percentComplete: number; lastGradePassed: boolean | null };
}) {
  return {
    badgeRequirement: {
      findMany: jest.fn().mockResolvedValue([
        {
          badge: {
            id: 'badge-1',
            requirements: [{ lessonId: 'lesson-1' }],
          },
        },
      ]),
    },
    studentBadge: {
      upsert: jest.fn().mockResolvedValue({ id: 'student-badge-1', status: BadgeStatus.LEARNING }),
      update: jest.fn().mockResolvedValue({ id: 'student-badge-1', status: BadgeStatus.READY_FOR_ASSESSMENT }),
    },
    assessmentAttempt: {
      findFirst: jest.fn().mockResolvedValue(
        latestAssessmentPassed == null
          ? null
          : {
              passed: latestAssessmentPassed,
            }
      ),
    },
    lessonProgress: {
      findMany: jest.fn().mockResolvedValue([{ lessonId: 'lesson-1', ...lessonProgress }]),
    },
    // Lesson surveys were removed — the sync no longer queries survey tables.
    surveyPrompt: { findMany: jest.fn() },
    surveyResponse: { findMany: jest.fn() },
  };
}

describe('syncLessonBadgesForStudent', () => {
  it('does not auto-promote a failed assessment back to ready before feedback review', async () => {
    const tx = createTx({ latestAssessmentPassed: false });

    const result = await syncLessonBadgesForStudent(tx as never, { studentId: 'student-1', lessonId: 'lesson-1' });

    expect(result.readyForAssessment).toBe(false);
    expect(tx.studentBadge.update).not.toHaveBeenCalled();
  });

  it('promotes completed lesson work when the latest assessment was not a failure', async () => {
    const tx = createTx({ latestAssessmentPassed: null });

    const result = await syncLessonBadgesForStudent(tx as never, { studentId: 'student-1', lessonId: 'lesson-1' });

    expect(result.readyForAssessment).toBe(true);
    // Clearing QEV stamps qevPassedAt alongside the status flip.
    expect(tx.studentBadge.update).toHaveBeenCalledWith({
      where: { id: 'student-badge-1' },
      data: { status: BadgeStatus.READY_FOR_ASSESSMENT, qevPassedAt: expect.any(Date) },
    });
    // The flip is purely lesson-based now — no lesson-survey lookups.
    expect(tx.surveyPrompt.findMany).not.toHaveBeenCalled();
    expect(tx.surveyResponse.findMany).not.toHaveBeenCalled();
  });

  it('does not promote when the lesson has not been completed and passed', async () => {
    const tx = createTx({
      latestAssessmentPassed: null,
      lessonProgress: { status: LessonStatus.IN_PROGRESS, percentComplete: 50, lastGradePassed: null },
    });

    const result = await syncLessonBadgesForStudent(tx as never, { studentId: 'student-1', lessonId: 'lesson-1' });

    expect(result.readyForAssessment).toBe(false);
    expect(tx.studentBadge.update).not.toHaveBeenCalled();
  });

  it('does not promote when checkpoints are complete but the grade did not pass', async () => {
    const tx = createTx({
      latestAssessmentPassed: null,
      lessonProgress: { status: LessonStatus.COMPLETED, percentComplete: 100, lastGradePassed: false },
    });

    const result = await syncLessonBadgesForStudent(tx as never, { studentId: 'student-1', lessonId: 'lesson-1' });

    expect(result.readyForAssessment).toBe(false);
    expect(tx.studentBadge.update).not.toHaveBeenCalled();
  });
});

describe('syncBadgeForStudent', () => {
  function createClient({
    status = BadgeStatus.LEARNING,
    latestAssessmentPassed = null,
    lessonProgress = [
      { lessonId: 'lesson-1', status: LessonStatus.COMPLETED, percentComplete: 100, lastGradePassed: true },
    ],
    promotedCount = 1,
  }: {
    status?: BadgeStatus;
    latestAssessmentPassed?: boolean | null;
    lessonProgress?: Array<{
      lessonId: string;
      status: LessonStatus;
      percentComplete: number;
      lastGradePassed: boolean | null;
    }>;
    promotedCount?: number;
  } = {}) {
    return {
      badgeRequirement: { findMany: jest.fn().mockResolvedValue([{ lessonId: 'lesson-1' }]) },
      studentBadge: {
        upsert: jest.fn().mockResolvedValue({ id: 'student-badge-1', status, qevPassedAt: null }),
        updateMany: jest.fn().mockResolvedValue({ count: promotedCount }),
      },
      assessmentAttempt: {
        findFirst: jest
          .fn()
          .mockResolvedValue(latestAssessmentPassed == null ? null : { passed: latestAssessmentPassed }),
      },
      lessonProgress: { findMany: jest.fn().mockResolvedValue(lessonProgress) },
    };
  }

  it('promotes only the requested badge, guarded on it still being LEARNING', async () => {
    const client = createClient();

    const result = await syncBadgeForStudent(client as never, { studentId: 'student-1', badgeId: 'badge-1' });

    expect(result.readyForAssessment).toBe(true);
    expect(client.badgeRequirement.findMany).toHaveBeenCalledWith({
      where: { badgeId: 'badge-1' },
      select: { lessonId: true },
    });
    expect(client.studentBadge.updateMany).toHaveBeenCalledWith({
      where: { id: 'student-badge-1', status: BadgeStatus.LEARNING },
      data: { status: BadgeStatus.READY_FOR_ASSESSMENT, qevPassedAt: expect.any(Date) },
    });
  });

  it('reports not ready when a concurrent writer already moved the badge on', async () => {
    const client = createClient({ promotedCount: 0 });

    const result = await syncBadgeForStudent(client as never, { studentId: 'student-1', badgeId: 'badge-1' });

    expect(result.readyForAssessment).toBe(false);
  });

  it('leaves a badge that is past LEARNING alone', async () => {
    const client = createClient({ status: BadgeStatus.READY_FOR_ASSESSMENT });

    await syncBadgeForStudent(client as never, { studentId: 'student-1', badgeId: 'badge-1' });

    expect(client.studentBadge.updateMany).not.toHaveBeenCalled();
  });

  it('does not re-promote after a failed assessment', async () => {
    const client = createClient({ latestAssessmentPassed: false });

    const result = await syncBadgeForStudent(client as never, { studentId: 'student-1', badgeId: 'badge-1' });

    expect(result.readyForAssessment).toBe(false);
    expect(client.studentBadge.updateMany).not.toHaveBeenCalled();
  });

  it('does not promote while a required lesson is unfinished', async () => {
    const client = createClient({
      lessonProgress: [
        { lessonId: 'lesson-1', status: LessonStatus.IN_PROGRESS, percentComplete: 50, lastGradePassed: null },
      ],
    });

    const result = await syncBadgeForStudent(client as never, { studentId: 'student-1', badgeId: 'badge-1' });

    expect(result.readyForAssessment).toBe(false);
    expect(client.studentBadge.updateMany).not.toHaveBeenCalled();
  });
});
