/** @jest-environment node */

// Issue #309 / #281: a course with student progress can't be deleted (archive it
// instead); a course without progress is deleted along with its own badge copies.

import { NextRequest } from 'next/server';
import { currentUser } from '@clerk/nextjs/server';

import { DELETE } from '../app/api/courses/[courseId]/route';
import { findCourseOnlyBadgeCopies } from '../app/api/courses/lib/course-progress';
import prisma from '../lib/prisma';

jest.mock('@clerk/nextjs/server', () => ({ currentUser: jest.fn() }));

// Every deleteMany returns a tagged marker so the test can read the batch that
// was handed to $transaction.
jest.mock('../lib/prisma', () => {
  const models = [
    'checkpointResponse',
    'checkpointAttempt',
    'segmentProgress',
    'checkpointQuestion',
    'lessonCheckpoint',
    'lessonSegment',
    'lessonSkill',
    'lessonProgress',
    'surveyResponse',
    'surveyPrompt',
    'badgeRequirement',
    'assessmentAttempt',
    'lesson',
    'enrollment',
    'courseContact',
    'courseSettings',
    'message',
    'assessmentAccessCode',
    'rubricGoal',
    'studentBadge',
    'badge',
  ];
  const client: Record<string, Record<string, jest.Mock>> = {};
  for (const model of models) {
    client[model] = {
      deleteMany: jest.fn((args: unknown) => ({ model, op: 'deleteMany', args })),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    };
  }
  client.user = { findUnique: jest.fn() };
  client.course = {
    findFirst: jest.fn(),
    delete: jest.fn((args: unknown) => ({ model: 'course', op: 'delete', args })),
  };
  return { __esModule: true, default: { ...client, $transaction: jest.fn() } };
});

const mockCurrentUser = currentUser as jest.MockedFunction<typeof currentUser>;
type MockModel = { deleteMany: jest.Mock; findMany: jest.Mock; count: jest.Mock };
const mockPrisma = prisma as unknown as Record<string, MockModel> & {
  user: { findUnique: jest.Mock };
  course: { findFirst: jest.Mock; delete: jest.Mock };
  $transaction: jest.Mock;
};

function deleteCourse(courseId = 'course-1') {
  return DELETE(new NextRequest(`http://localhost/api/courses/${courseId}`, { method: 'DELETE' }), {
    params: Promise.resolve({ courseId }),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentUser.mockResolvedValue({
    emailAddresses: [{ emailAddress: 'prof@example.edu' }],
  } as Awaited<ReturnType<typeof currentUser>>);
  mockPrisma.user.findUnique.mockResolvedValue({ id: 'creator-1', email: 'prof@example.edu' });
  mockPrisma.course.findFirst.mockResolvedValue({ id: 'course-1' });
  mockPrisma.$transaction.mockResolvedValue([]);
  for (const model of Object.values(mockPrisma)) {
    if (model && typeof model === 'object' && 'count' in model) {
      model.findMany.mockResolvedValue([]);
      model.count.mockResolvedValue(0);
    }
  }
});

describe('DELETE /api/courses/[courseId]', () => {
  it('refuses with has_progress when a student has started a lesson', async () => {
    mockPrisma.lessonProgress.count.mockResolvedValue(3);

    const res = await deleteCourse();
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body).toMatchObject({ error: 'has_progress', progress: { lessonsStarted: 3 } });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['checkpointAttempt', 'checkpointAttempts'],
    ['assessmentAttempt', 'assessments'],
    ['studentBadge', 'badgesAdvanced'],
  ])('refuses when %s rows exist', async (model, key) => {
    mockPrisma[model].count.mockResolvedValue(1);

    const res = await deleteCourse();

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ progress: { [key]: 1 } });
  });

  it('ignores course staff when looking for progress', async () => {
    mockPrisma.enrollment.findMany.mockResolvedValue([{ studentId: 'checker-1' }]);

    await deleteCourse();

    expect(mockPrisma.lessonProgress.count).toHaveBeenCalledWith({
      where: {
        lesson: { courseId: 'course-1' },
        studentId: { notIn: ['checker-1', 'creator-1'] },
        status: { not: 'NOT_STARTED' },
      },
    });
  });

  it('only counts badges that moved past placeholder states as progress', async () => {
    await deleteCourse();

    expect(mockPrisma.studentBadge.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        OR: [
          { status: { notIn: ['LEARNING', 'LOCKED'] } },
          { qevPassedAt: { not: null } },
          { qevWaivedAt: { not: null } },
          { awardedAt: { not: null } },
        ],
      }),
    });
  });

  it('deletes a course without progress together with its own badge copies', async () => {
    mockPrisma.badge.findMany.mockResolvedValue([{ id: 'copy-1' }, { id: 'copy-2' }]);
    mockPrisma.surveyPrompt.findMany.mockResolvedValueOnce([{ id: 'prompt-1' }]);

    const res = await deleteCourse();

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ deleted: true, badgesDeleted: 2 });

    const batch = mockPrisma.$transaction.mock.calls[0][0] as { model: string; op: string; args: unknown }[];
    const steps = batch.map((step) => `${step.model}.${step.op}`);

    // Badge children before the badges, everything before the course.
    expect(steps.indexOf('studentBadge.deleteMany')).toBeLessThan(steps.indexOf('badge.deleteMany'));
    expect(steps.lastIndexOf('badgeRequirement.deleteMany')).toBeLessThan(steps.indexOf('badge.deleteMany'));
    expect(steps[steps.length - 1]).toBe('course.delete');

    expect(mockPrisma.badge.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['copy-1', 'copy-2'] } } });
    expect(mockPrisma.studentBadge.deleteMany).toHaveBeenCalledWith({
      where: { badgeId: { in: ['copy-1', 'copy-2'] } },
    });
    expect(mockPrisma.surveyPrompt.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['prompt-1'] } } });
    expect(mockPrisma.assessmentAccessCode.deleteMany).toHaveBeenCalledWith({ where: { courseId: 'course-1' } });
  });

  it('refuses to delete an archived course without checking progress', async () => {
    mockPrisma.course.findFirst.mockResolvedValue({ id: 'course-1', archivedAt: new Date('2026-12-01T00:00:00Z') });

    const res = await deleteCourse();

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ error: 'course_archived' });
    expect(mockPrisma.lessonProgress.count).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns 404 and checks nothing when the caller is not the creator', async () => {
    mockPrisma.course.findFirst.mockResolvedValue(null);

    const res = await deleteCourse();

    expect(res.status).toBe(404);
    expect(mockPrisma.lessonProgress.count).not.toHaveBeenCalled();
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('findCourseOnlyBadgeCopies', () => {
  it('selects only imported copies that no other course uses', async () => {
    mockPrisma.badge.findMany.mockResolvedValue([{ id: 'copy-1' }]);

    await expect(findCourseOnlyBadgeCopies('course-1')).resolves.toEqual(['copy-1']);
    expect(mockPrisma.badge.findMany).toHaveBeenCalledWith({
      where: {
        sourceBadgeId: { not: null },
        requirements: { some: { lesson: { is: { courseId: 'course-1' } } } },
        NOT: { requirements: { some: { lesson: { is: { courseId: { not: 'course-1' } } } } } },
      },
      select: { id: true },
    });
  });
});
