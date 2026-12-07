// Issue #309: course archiving. An archived course (archivedAt set) is read-only
// for everyone: GET routes keep working so students keep their badges and staff
// keep their data, but every route that changes data must refuse it.
import { NextResponse } from 'next/server';

import prisma from '@/lib/prisma';

export const COURSE_ARCHIVED_ERROR = 'course_archived';

// 409 rather than 403/404: the course exists and the caller may see it, it just
// can't change. Clients key off `error` to show the "archived" banner.
export function courseArchivedResponse() {
  return NextResponse.json(
    { error: COURSE_ARCHIVED_ERROR, message: 'This course is archived and is read-only.' },
    { status: 409 }
  );
}

export async function isCourseArchived(courseId: string) {
  const course = await prisma.course.findUnique({
    where: { id: courseId },
    select: { archivedAt: true },
  });
  return Boolean(course?.archivedAt);
}

export async function isLessonInArchivedCourse(lessonId: string) {
  const lesson = await prisma.lesson.findUnique({
    where: { id: lessonId },
    select: { course: { select: { archivedAt: true } } },
  });
  return Boolean(lesson?.course.archivedAt);
}

export async function isCheckpointInArchivedCourse(checkpointId: string) {
  const checkpoint = await prisma.lessonCheckpoint.findUnique({
    where: { id: checkpointId },
    select: { lesson: { select: { course: { select: { archivedAt: true } } } } },
  });
  return Boolean(checkpoint?.lesson.course.archivedAt);
}

// A badge reaches a course through its lesson requirements. Course copies give
// each course its own badge, so in practice there is one course; if a badge is
// ever linked to several, any archived one makes it read-only (fail closed).
export async function isBadgeInArchivedCourse(badgeId: string) {
  const requirement = await prisma.badgeRequirement.findFirst({
    where: { badgeId, lesson: { course: { archivedAt: { not: null } } } },
    select: { id: true },
  });
  return Boolean(requirement);
}

// Convenience for route handlers:
//   const blocked = await assertCourseActive(courseId);
//   if (blocked) return blocked;
export async function assertCourseActive(courseId: string) {
  return (await isCourseArchived(courseId)) ? courseArchivedResponse() : null;
}
