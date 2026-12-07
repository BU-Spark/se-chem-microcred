/** @jest-environment node */

// Issue #309: every route that changes a course's data refuses an archived course with
// 409 course_archived, while read-only paths (practice checkpoint runs) still work.

import { NextRequest } from 'next/server';
import { currentUser } from '@clerk/nextjs/server';

import { POST as joinCourse } from '../app/api/courses/join/route';
import { POST as startLesson } from '../app/api/lessons/[lessonId]/start/route';
import { POST as rateLesson } from '../app/api/lessons/[lessonId]/survey/route';
import { POST as attemptCheckpoint } from '../app/api/checkpoints/[checkpointId]/attempt/route';
import { POST as requestAssessmentCode } from '../app/api/assessment-codes/route';
import { POST as addMembers } from '../app/api/courses/[courseId]/members/route';
import { POST as saveCourse } from '../app/api/courses/route';
import { DELETE as deleteBadge } from '../app/api/badges/[badgeId]/route';
import { PATCH as editBadge } from '../app/api/badges/route';
import { findCoursesMissingPrereqs } from '../lib/badges/badge-relations.service';
import { findCoursesWithFamilies } from '../lib/badges/badge-satisfaction.service';
import { ensureCurrentUser } from '../app/api/courses/lib/ensure-user';
import prisma from '../lib/prisma';

jest.mock('@clerk/nextjs/server', () => ({ currentUser: jest.fn() }));
jest.mock('../app/api/courses/lib/ensure-user', () => ({ ensureCurrentUser: jest.fn() }));

jest.mock('../lib/prisma', () => ({
  __esModule: true,
  default: {
    user: { findUnique: jest.fn() },
    course: { findFirst: jest.fn(), findUnique: jest.fn() },
    lesson: { findUnique: jest.fn() },
    lessonCheckpoint: { findUnique: jest.fn() },
    badge: { findFirst: jest.fn(), findMany: jest.fn() },
    badgeRequirement: { findFirst: jest.fn() },
    $transaction: jest.fn(),
  },
}));

const mockCurrentUser = currentUser as jest.MockedFunction<typeof currentUser>;
const mockEnsureCurrentUser = ensureCurrentUser as jest.Mock;
const mockPrisma = prisma as unknown as {
  user: { findUnique: jest.Mock };
  course: { findFirst: jest.Mock; findUnique: jest.Mock };
  lesson: { findUnique: jest.Mock };
  lessonCheckpoint: { findUnique: jest.Mock };
  badge: { findFirst: jest.Mock; findMany: jest.Mock };
  badgeRequirement: { findFirst: jest.Mock };
  $transaction: jest.Mock;
};

const ARCHIVED_AT = new Date('2026-12-01T00:00:00Z');

function post(url: string, body: unknown = {}) {
  return new NextRequest(`http://localhost${url}`, { method: 'POST', body: JSON.stringify(body) });
}

async function expectArchived(res: Response | undefined) {
  expect(res?.status).toBe(409);
  await expect(res?.json()).resolves.toMatchObject({ error: 'course_archived' });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentUser.mockResolvedValue({
    emailAddresses: [{ emailAddress: 'person@example.edu' }],
  } as Awaited<ReturnType<typeof currentUser>>);
  mockEnsureCurrentUser.mockResolvedValue({ id: 'user-1', email: 'person@example.edu' });
  mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1' });
  mockPrisma.course.findUnique.mockResolvedValue({ archivedAt: ARCHIVED_AT });
});

describe('student actions on an archived course', () => {
  it('rejects joining with a course code', async () => {
    mockPrisma.course.findFirst.mockResolvedValue({
      id: 'course-1',
      title: 'CHEM 101',
      code: 'ABC123',
      checkerCode: 'XYZ789',
      createdById: 'creator-1',
      archivedAt: ARCHIVED_AT,
      enrollments: [],
    });

    await expectArchived(await joinCourse(post('/api/courses/join', { code: 'ABC123' })));
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects starting a lesson', async () => {
    mockPrisma.lesson.findUnique.mockResolvedValue({
      id: 'lesson-1',
      dueDate: null,
      badgeRequirements: [],
      course: { archivedAt: ARCHIVED_AT },
    });

    await expectArchived(
      await startLesson(post('/api/lessons/lesson-1/start'), { params: Promise.resolve({ lessonId: 'lesson-1' }) })
    );
  });

  it('rejects rating a lesson', async () => {
    mockPrisma.lesson.findUnique.mockResolvedValue({
      id: 'lesson-1',
      title: 'Stoichiometry',
      course: { archivedAt: ARCHIVED_AT },
    });

    await expectArchived(
      await rateLesson(post('/api/lessons/lesson-1/survey', { email: 'person@example.edu', rating: 5 }), {
        params: Promise.resolve({ lessonId: 'lesson-1' }),
      })
    );
  });

  describe('checkpoint attempts', () => {
    beforeEach(() => {
      mockPrisma.lessonCheckpoint.findUnique.mockResolvedValue({
        id: 'checkpoint-1',
        lessonId: 'lesson-1',
        questions: [],
        lesson: { dueDate: null, badgeRequirements: [], course: { archivedAt: ARCHIVED_AT } },
      });
    });

    it('still grades practice (review) runs, which save nothing', async () => {
      const res = await attemptCheckpoint(
        new Request('http://localhost/api/checkpoints/checkpoint-1/attempt', {
          method: 'POST',
          body: JSON.stringify({ answers: [], practice: true }),
        }),
        { params: Promise.resolve({ checkpointId: 'checkpoint-1' }) }
      );

      expect(res.status).toBe(200);
      await expect(res.json()).resolves.toMatchObject({ practice: true });
    });

    it('rejects graded attempts', async () => {
      await expectArchived(
        await attemptCheckpoint(
          new Request('http://localhost/api/checkpoints/checkpoint-1/attempt', {
            method: 'POST',
            body: JSON.stringify({ answers: [] }),
          }),
          { params: Promise.resolve({ checkpointId: 'checkpoint-1' }) }
        )
      );
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });
  });

  it('rejects requesting an assessment code', async () => {
    mockPrisma.course.findFirst.mockResolvedValue({ id: 'course-1', archivedAt: ARCHIVED_AT, lessons: [] });

    await expectArchived(
      await requestAssessmentCode(post('/api/assessment-codes', { courseId: 'course-1', badgeId: 'badge-1' }))
    );
  });
});

describe('staff actions on an archived course', () => {
  it('rejects adding roster members', async () => {
    await expectArchived(
      await addMembers(post('/api/courses/course-1/members', { role: 'STUDENT', members: [] }), {
        params: Promise.resolve({ courseId: 'course-1' }),
      })
    );
  });

  it('rejects editing the course', async () => {
    await expectArchived(await saveCourse(post('/api/courses', { id: 'course-1', title: 'CHEM 101' })));
    expect(mockPrisma.course.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'course-1' } }));
  });

  it('rejects deleting a badge family that an archived course uses', async () => {
    mockPrisma.badge.findFirst.mockResolvedValue({ id: 'badge-root', sourceBadgeId: null });
    mockPrisma.badge.findMany.mockResolvedValue([{ id: 'badge-root' }, { id: 'badge-copy' }]);
    mockPrisma.badgeRequirement.findFirst.mockResolvedValue({ id: 'req-1' });

    const res = await deleteBadge(new NextRequest('http://localhost/api/badges/badge-root', { method: 'DELETE' }), {
      params: Promise.resolve({ badgeId: 'badge-root' }),
    });

    await expectArchived(res);
    expect(mockPrisma.badgeRequirement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          badgeId: { in: ['badge-root', 'badge-copy'] },
          lesson: { course: { archivedAt: { not: null } } },
        },
      })
    );
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('badge copies in archived courses are frozen', () => {
  it('rejects editing a badge copy that an archived course uses', async () => {
    mockPrisma.badgeRequirement.findFirst.mockResolvedValue({ id: 'req-1' });

    const res = await editBadge(
      new NextRequest('http://localhost/api/badges', {
        method: 'PATCH',
        body: JSON.stringify({ id: 'badge-copy', badgeName: 'Moles' }),
      })
    );

    await expectArchived(res);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('leaves archived courses out of satisfied-badge re-awards', async () => {
    const db = { badgeRequirement: { findMany: jest.fn().mockResolvedValue([{ lesson: { courseId: 'course-2' } }]) } };

    await expect(findCoursesWithFamilies(db as never, ['root-1'])).resolves.toEqual(['course-2']);
    expect(db.badgeRequirement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ lesson: { is: { course: { archivedAt: null } } } }),
      })
    );
  });

  it('does not let archived courses block a prerequisite change', async () => {
    const db = { badgeRequirement: { findMany: jest.fn().mockResolvedValue([]) } };

    await expect(findCoursesMissingPrereqs(db as never, 'root-1', [{ id: 'root-0', name: 'Moles' }])).resolves.toEqual(
      []
    );
    expect(db.badgeRequirement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ lesson: { is: { course: { archivedAt: null } } } }),
      })
    );
  });
});
