// Issue #309 / #281: a course can only be deleted while no student has made
// progress in it; otherwise it must be archived. Rows that exist from enrolment
// alone (LEARNING/LOCKED StudentBadge placeholders, NOT_STARTED lesson rows) are
// not progress. Course staff (creator, instructors, checkers) are ignored so an
// instructor previewing their own lessons doesn't block deletion.
import { BadgeStatus, CourseRole, LessonStatus } from '@prisma/client';

import prisma from '@/lib/prisma';

export type CourseStudentProgress = {
  lessonsStarted: number;
  checkpointAttempts: number;
  assessments: number;
  badgesAdvanced: number;
};

export function hasStudentProgress(progress: CourseStudentProgress) {
  return Object.values(progress).some((count) => count > 0);
}

export async function findCourseStudentProgress(
  courseId: string,
  createdById: string | null
): Promise<CourseStudentProgress> {
  const staff = await prisma.enrollment.findMany({
    where: { courseId, role: { in: [CourseRole.INSTRUCTOR, CourseRole.CHECKER] } },
    select: { studentId: true },
  });
  const staffIds = [...new Set([...staff.map((member) => member.studentId), ...(createdById ? [createdById] : [])])];
  const notStaff = { notIn: staffIds };

  const [lessonsStarted, checkpointAttempts, assessments, badgesAdvanced] = await Promise.all([
    prisma.lessonProgress.count({
      where: { lesson: { courseId }, studentId: notStaff, status: { not: LessonStatus.NOT_STARTED } },
    }),
    prisma.checkpointAttempt.count({
      where: { checkpoint: { lesson: { courseId } }, userId: notStaff },
    }),
    prisma.assessmentAttempt.count({
      where: { courseId, studentId: notStaff },
    }),
    prisma.studentBadge.count({
      where: {
        studentId: notStaff,
        badge: { requirements: { some: { lesson: { is: { courseId } } } } },
        OR: [
          { status: { notIn: [BadgeStatus.LEARNING, BadgeStatus.LOCKED] } },
          { qevPassedAt: { not: null } },
          { qevWaivedAt: { not: null } },
          { awardedAt: { not: null } },
        ],
      },
    }),
  ]);

  return { lessonsStarted, checkpointAttempts, assessments, badgesAdvanced };
}

// Badge copies that belong to this course alone: imported copies (sourceBadgeId
// set) whose every lesson requirement is in this course. Library badges (family
// roots) and copies also used elsewhere are never returned.
export async function findCourseOnlyBadgeCopies(courseId: string) {
  const copies = await prisma.badge.findMany({
    where: {
      sourceBadgeId: { not: null },
      requirements: { some: { lesson: { is: { courseId } } } },
      NOT: { requirements: { some: { lesson: { is: { courseId: { not: courseId } } } } } },
    },
    select: { id: true },
  });
  return copies.map((badge) => badge.id);
}
