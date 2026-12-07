/** @jest-environment node */

import { NextRequest } from 'next/server';
import { currentUser } from '@clerk/nextjs/server';

import { POST } from '../app/api/courses/route';
import prisma from '../lib/prisma';

jest.mock('@clerk/nextjs/server', () => ({
  currentUser: jest.fn(),
}));

jest.mock('../lib/prisma', () => ({
  __esModule: true,
  default: {
    user: {
      findUnique: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock('../app/api/courses/lib/course-archive', () => ({
  assertCourseActive: jest.fn().mockResolvedValue(null),
}));

const mockCurrentUser = currentUser as jest.MockedFunction<typeof currentUser>;
const mockPrisma = prisma as unknown as {
  user: { findUnique: jest.Mock };
  $transaction: jest.Mock;
};

function postCourse(body: unknown) {
  return POST(
    new NextRequest('http://localhost/api/courses', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    })
  );
}

describe('POST /api/courses', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser.mockResolvedValue({
      emailAddresses: [{ emailAddress: 'prof@example.edu' }],
    } as Awaited<ReturnType<typeof currentUser>>);
  });

  it('does not require a section count from the client', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    const response = await postCourse({ title: 'Chemistry 101', roster: [] });

    // The count is derived from the roster, so validation passes and reaches the creator lookup.
    if (!response) throw new Error('Expected a response');
    expect(response.status).toBe(404);
    expect(mockPrisma.user.findUnique).toHaveBeenCalled();
  });

  it('treats section names that differ only by case or spacing as one section', async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    const response = await postCourse({
      title: 'Chemistry 101',
      roster: [{ email: 'ada@bu.edu', role: 'STUDENT', sections: 'A1| a1 ' }],
    });

    // Gets past the one-section-per-student check and on to the creator lookup.
    if (!response) throw new Error('Expected a response');
    expect(response.status).toBe(404);
    expect(mockPrisma.user.findUnique).toHaveBeenCalled();
  });

  describe('COURSE_CREATOR_EMAILS allowlist', () => {
    const original = process.env.COURSE_CREATOR_EMAILS;

    afterEach(() => {
      if (original === undefined) delete process.env.COURSE_CREATOR_EMAILS;
      else process.env.COURSE_CREATOR_EMAILS = original;
    });

    it('refuses to create a course for an email not on the list', async () => {
      process.env.COURSE_CREATOR_EMAILS = 'someone-else@example.edu';

      const response = await postCourse({ title: 'Chemistry 101', roster: [] });

      if (!response) throw new Error('Expected a response');
      expect(response.status).toBe(403);
      expect(mockPrisma.user.findUnique).not.toHaveBeenCalled();
    });

    it('lets a listed email create a course', async () => {
      process.env.COURSE_CREATOR_EMAILS = 'someone-else@example.edu, PROF@example.edu';
      mockPrisma.user.findUnique.mockResolvedValue(null);

      const response = await postCourse({ title: 'Chemistry 101', roster: [] });

      // Past the allowlist and on to the creator lookup.
      if (!response) throw new Error('Expected a response');
      expect(response.status).toBe(404);
      expect(mockPrisma.user.findUnique).toHaveBeenCalled();
    });

    it('still lets an unlisted instructor edit an existing course', async () => {
      process.env.COURSE_CREATOR_EMAILS = 'someone-else@example.edu';
      mockPrisma.user.findUnique.mockResolvedValue(null);

      const response = await postCourse({ id: 'course-1', title: 'Chemistry 101', roster: [] });

      if (!response) throw new Error('Expected a response');
      expect(response.status).toBe(404);
      expect(mockPrisma.user.findUnique).toHaveBeenCalled();
    });
  });
});
