import { NextRequest, NextResponse } from 'next/server';
import { CourseRole } from '@prisma/client';
import { assertCourseActive } from '@/app/api/courses/lib/course-archive';
import { ensureCurrentUser } from '@/app/api/courses/lib/ensure-user';
import prisma from '@/lib/prisma';

export async function DELETE(_req: NextRequest, context: { params: Promise<{ courseId: string; checkerId: string }> }) {
  try {
    const { courseId, checkerId } = await context.params;
    if (!courseId?.trim() || !checkerId?.trim())
      return NextResponse.json({ error: 'Course id and checker id are required.' }, { status: 400 });
    const user = await ensureCurrentUser();
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    // Issue #309: archived courses are read-only.
    const archived = await assertCourseActive(courseId);
    if (archived) return archived;
    const enrollment = await prisma.enrollment.findFirst({
      where: { courseId, studentId: checkerId, role: CourseRole.CHECKER, course: { createdById: user.id } },
      select: { id: true },
    });
    if (!enrollment)
      return NextResponse.json({ error: 'Checker is not enrolled or you cannot manage this course.' }, { status: 404 });
    await prisma.enrollment.delete({ where: { id: enrollment.id } });
    return NextResponse.json({ message: 'Checker removed from course.' });
  } catch (error) {
    console.error('DELETE course checker failed:', error);
    return NextResponse.json({ error: 'Failed to remove checker from course.' }, { status: 500 });
  }
}
