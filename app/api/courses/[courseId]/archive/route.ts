// Issue #309: archive (POST) and unarchive (DELETE) a course. Creator only.
// Both are idempotent: archiving an archived course keeps its original
// archivedAt, and unarchiving an active course is a no-op.
import { NextRequest, NextResponse } from 'next/server';
import { currentUser } from '@clerk/nextjs/server';

import { fetchUserByEmail } from '@/app/api/courses/lib/course-queries';
import prisma from '@/lib/prisma';
import { normalizeEmail } from '@/lib/text/email';

type RouteContext = { params: Promise<{ courseId: string }> };

const ARCHIVE_SELECT = { id: true, archivedAt: true, archivedById: true } as const;

async function resolveCreatorCourse(context: RouteContext) {
  const clerkUser = await currentUser();
  const email = normalizeEmail(clerkUser?.emailAddresses?.[0]?.emailAddress);
  const courseId = (await context.params).courseId?.trim();

  if (!email) {
    return { ok: false as const, error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }
  if (!courseId) {
    return { ok: false as const, error: NextResponse.json({ error: 'Course id is required' }, { status: 400 }) };
  }

  const user = await fetchUserByEmail(email);
  if (!user) {
    return { ok: false as const, error: NextResponse.json({ error: 'User not found' }, { status: 404 }) };
  }

  // Only the course creator may archive or unarchive, and only their own course.
  const course = await prisma.course.findFirst({
    where: { id: courseId, createdById: user.id },
    select: ARCHIVE_SELECT,
  });
  if (!course) {
    return {
      ok: false as const,
      error: NextResponse.json({ error: 'Course not found or you are not its creator.' }, { status: 404 }),
    };
  }

  return { ok: true as const, user, course };
}

export async function POST(_req: NextRequest, context: RouteContext) {
  try {
    const resolved = await resolveCreatorCourse(context);
    if (!resolved.ok) return resolved.error;
    const { user, course } = resolved;

    if (course.archivedAt) {
      return NextResponse.json({ course }, { status: 200 });
    }

    const updated = await prisma.course.update({
      where: { id: course.id },
      data: { archivedAt: new Date(), archivedById: user.id },
      select: ARCHIVE_SELECT,
    });

    return NextResponse.json({ course: updated }, { status: 200 });
  } catch (error) {
    console.error('POST /api/courses/[courseId]/archive failed:', error);
    return NextResponse.json({ error: 'Failed to archive course' }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, context: RouteContext) {
  try {
    const resolved = await resolveCreatorCourse(context);
    if (!resolved.ok) return resolved.error;
    const { course } = resolved;

    if (!course.archivedAt) {
      return NextResponse.json({ course }, { status: 200 });
    }

    const updated = await prisma.course.update({
      where: { id: course.id },
      data: { archivedAt: null, archivedById: null },
      select: ARCHIVE_SELECT,
    });

    return NextResponse.json({ course: updated }, { status: 200 });
  } catch (error) {
    console.error('DELETE /api/courses/[courseId]/archive failed:', error);
    return NextResponse.json({ error: 'Failed to unarchive course' }, { status: 500 });
  }
}
