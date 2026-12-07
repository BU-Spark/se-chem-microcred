/** @jest-environment node */

import { NextRequest } from 'next/server';
import { currentUser } from '@clerk/nextjs/server';

import { DELETE, POST } from '../app/api/courses/[courseId]/archive/route';
import {
  assertCourseActive,
  COURSE_ARCHIVED_ERROR,
  isBadgeInArchivedCourse,
  isCheckpointInArchivedCourse,
  isLessonInArchivedCourse,
} from '../app/api/courses/lib/course-archive';
import prisma from '../lib/prisma';

jest.mock('@clerk/nextjs/server', () => ({
  currentUser: jest.fn(),
}));

jest.mock('../lib/prisma', () => ({
  __esModule: true,
  default: {
    user: { findUnique: jest.fn() },
    course: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    lesson: { findUnique: jest.fn() },
    lessonCheckpoint: { findUnique: jest.fn() },
    badgeRequirement: { findFirst: jest.fn() },
  },
}));

const mockCurrentUser = currentUser as jest.MockedFunction<typeof currentUser>;
const mockPrisma = prisma as unknown as {
  user: { findUnique: jest.Mock };
  course: { findFirst: jest.Mock; findUnique: jest.Mock; update: jest.Mock };
  lesson: { findUnique: jest.Mock };
  lessonCheckpoint: { findUnique: jest.Mock };
  badgeRequirement: { findFirst: jest.Mock };
};

function call(handler: typeof POST, courseId = 'course-1') {
  return handler(new NextRequest(`http://localhost/api/courses/${courseId}/archive`, { method: 'POST' }), {
    params: Promise.resolve({ courseId }),
  });
}

const ARCHIVED_AT = new Date('2026-12-01T00:00:00Z');

describe('course archive routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser.mockResolvedValue({
      emailAddresses: [{ emailAddress: 'prof@example.edu' }],
    } as Awaited<ReturnType<typeof currentUser>>);
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'creator-1' });
    mockPrisma.course.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));
  });

  describe('POST (archive)', () => {
    it('archives an active course and records who archived it', async () => {
      mockPrisma.course.findFirst.mockResolvedValue({ id: 'course-1', archivedAt: null, archivedById: null });

      const res = await call(POST);
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(mockPrisma.course.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'course-1', createdById: 'creator-1' } })
      );
      expect(mockPrisma.course.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'course-1' },
          data: { archivedAt: expect.any(Date), archivedById: 'creator-1' },
        })
      );
      expect(body.course.archivedById).toBe('creator-1');
    });

    it('keeps the original archivedAt when the course is already archived', async () => {
      mockPrisma.course.findFirst.mockResolvedValue({
        id: 'course-1',
        archivedAt: ARCHIVED_AT,
        archivedById: 'creator-1',
      });

      const res = await call(POST);

      expect(res.status).toBe(200);
      expect(mockPrisma.course.update).not.toHaveBeenCalled();
    });

    it('returns 404 when the caller is not the creator', async () => {
      mockPrisma.course.findFirst.mockResolvedValue(null);

      const res = await call(POST);

      expect(res.status).toBe(404);
      expect(mockPrisma.course.update).not.toHaveBeenCalled();
    });

    it('returns 401 without a signed-in user', async () => {
      mockCurrentUser.mockResolvedValue(null);

      const res = await call(POST);

      expect(res.status).toBe(401);
      expect(mockPrisma.course.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('DELETE (unarchive)', () => {
    it('clears archivedAt and archivedById', async () => {
      mockPrisma.course.findFirst.mockResolvedValue({
        id: 'course-1',
        archivedAt: ARCHIVED_AT,
        archivedById: 'creator-1',
      });

      const res = await call(DELETE);

      expect(res.status).toBe(200);
      expect(mockPrisma.course.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: { archivedAt: null, archivedById: null } })
      );
    });

    it('does nothing for an active course', async () => {
      mockPrisma.course.findFirst.mockResolvedValue({ id: 'course-1', archivedAt: null, archivedById: null });

      const res = await call(DELETE);

      expect(res.status).toBe(200);
      expect(mockPrisma.course.update).not.toHaveBeenCalled();
    });

    it('returns 404 when the caller is not the creator', async () => {
      mockPrisma.course.findFirst.mockResolvedValue(null);

      const res = await call(DELETE);

      expect(res.status).toBe(404);
    });
  });
});

describe('course-archive helpers', () => {
  beforeEach(() => jest.clearAllMocks());

  it('assertCourseActive returns null for an active course', async () => {
    mockPrisma.course.findUnique.mockResolvedValue({ archivedAt: null });

    await expect(assertCourseActive('course-1')).resolves.toBeNull();
  });

  it('assertCourseActive returns a 409 course_archived response for an archived course', async () => {
    mockPrisma.course.findUnique.mockResolvedValue({ archivedAt: ARCHIVED_AT });

    const res = await assertCourseActive('course-1');

    expect(res?.status).toBe(409);
    await expect(res?.json()).resolves.toMatchObject({ error: COURSE_ARCHIVED_ERROR });
  });

  it('assertCourseActive treats a missing course as not archived (callers handle 404)', async () => {
    mockPrisma.course.findUnique.mockResolvedValue(null);

    await expect(assertCourseActive('missing')).resolves.toBeNull();
  });

  it('resolves lessons and checkpoints through their course', async () => {
    mockPrisma.lesson.findUnique.mockResolvedValue({ course: { archivedAt: ARCHIVED_AT } });
    mockPrisma.lessonCheckpoint.findUnique.mockResolvedValue({ lesson: { course: { archivedAt: null } } });

    await expect(isLessonInArchivedCourse('lesson-1')).resolves.toBe(true);
    await expect(isCheckpointInArchivedCourse('checkpoint-1')).resolves.toBe(false);
  });

  it('flags a badge linked to an archived course', async () => {
    mockPrisma.badgeRequirement.findFirst.mockResolvedValueOnce({ id: 'req-1' }).mockResolvedValueOnce(null);

    await expect(isBadgeInArchivedCourse('badge-1')).resolves.toBe(true);
    await expect(isBadgeInArchivedCourse('badge-2')).resolves.toBe(false);
    expect(mockPrisma.badgeRequirement.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { badgeId: 'badge-1', lesson: { course: { archivedAt: { not: null } } } },
      })
    );
  });
});
