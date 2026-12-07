import { NextResponse } from 'next/server';
import { LessonStatus } from '@prisma/client';
import { currentUser } from '@clerk/nextjs/server';
import prisma from '../../../../../lib/prisma';
import { syncLessonBadgesForStudent } from '../../../../../lib/badgeProgress';
import { normalizeCheckpointQuestion } from '../../../../../lib/checkpointQuestions';
import { evaluateCheckpointAttempt } from '../../../../../lib/checkpointGrading';
import { readQuestionFeedbackSource } from '../../../../../lib/checkpointFeedback';
import { findLessonPrerequisiteLock, prerequisiteLockResponseBody } from '@/lib/badges/badge-relations.service';
import { isLessonClosed } from '../../../../../lib/badgeAvailability';
import { courseArchivedResponse } from '@/app/api/courses/lib/course-archive';

interface AttemptRequestBody {
  email?: string;
  // When true, the answers are graded and returned but nothing is persisted:
  // used by the lesson "review" (rewatch) flow so re-answering a checkpoint is
  // practice only and never changes the recorded grade, badge, or attempt history.
  practice?: boolean;
  answers?: Array<{
    questionId: string;
    selectedIndex: number | null;
    selectedIndices?: number[] | null;
    numericAnswer?: number | string | null;
  }>;
}

type RouteContext = {
  params: Promise<{
    checkpointId: string;
  }>;
};

export async function POST(request: Request, context: RouteContext) {
  const { checkpointId } = await context.params;

  if (!checkpointId) {
    return NextResponse.json({ error: 'Missing checkpoint id.' }, { status: 400 });
  }

  const clerkUser = await currentUser();
  if (!clerkUser || !clerkUser.emailAddresses?.[0]) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const email = clerkUser.emailAddresses[0].emailAddress.toLowerCase();

  let payload: AttemptRequestBody;

  try {
    payload = (await request.json()) as AttemptRequestBody;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON payload.' }, { status: 400 });
  }

  if (!payload.answers || !Array.isArray(payload.answers)) {
    return NextResponse.json({ error: 'Request must include answers.' }, { status: 400 });
  }
  const [user, checkpoint] = await Promise.all([
    prisma.user.findUnique({ where: { email } }),
    prisma.lessonCheckpoint.findUnique({
      where: { id: checkpointId },
      include: {
        questions: {
          orderBy: { sortOrder: 'asc' },
        },
        lesson: {
          include: {
            badgeRequirements: { select: { badge: { select: { closesOn: true, neverCloses: true } } } },
            course: { select: { archivedAt: true } },
          },
        },
      },
    }),
  ]);

  if (!user) {
    return NextResponse.json({ error: 'Student not found.' }, { status: 404 });
  }

  if (!checkpoint) {
    return NextResponse.json({ error: 'Checkpoint not found.' }, { status: 404 });
  }

  const normalizedQuestions = checkpoint.questions.map((question) => ({
    ...normalizeCheckpointQuestion(question),
    feedbackSource: readQuestionFeedbackSource(question.options),
  }));
  const evaluation = evaluateCheckpointAttempt(payload.answers, normalizedQuestions);
  const isPassing = normalizedQuestions.length === 0 || evaluation.every((entry) => entry.isCorrect === true);

  // Practice (review/rewatch) submissions are graded for feedback only — skip all
  // persistence and badge syncing so the student's recorded grade stays untouched.
  if (payload.practice) {
    return NextResponse.json({
      attemptId: null,
      isPassing,
      // Per-answer feedback is for graded runs only (issue #320).
      questions: evaluation.map((entry) => ({ ...entry, feedback: null })),
      practice: true,
    });
  }

  // Issue #309: archived courses are read-only. Practice runs above save nothing,
  // so students can still review; graded attempts are refused.
  if (checkpoint.lesson.course?.archivedAt) {
    return courseArchivedResponse();
  }

  if (
    isLessonClosed(
      checkpoint.lesson.dueDate,
      (checkpoint.lesson.badgeRequirements ?? []).map((requirement) => requirement.badge)
    )
  ) {
    return NextResponse.json({ error: 'This badge deadline has passed.' }, { status: 410 });
  }

  // Students cannot start a badge until its prerequisites are COMPLETED; anyone
  // already working on it is grandfathered (lib/badgeRelations.ts).
  const prerequisiteLock = await findLessonPrerequisiteLock(prisma, {
    studentId: user.id,
    lessonId: checkpoint.lessonId,
  });
  if (prerequisiteLock) {
    return NextResponse.json(prerequisiteLockResponseBody(prerequisiteLock), { status: 409 });
  }

  const attempt = await prisma.$transaction(async (tx) => {
    const existingLessonProgress = await tx.lessonProgress.findUnique({
      where: {
        studentId_lessonId: {
          studentId: user.id,
          lessonId: checkpoint.lessonId,
        },
      },
    });

    const lessonProgress =
      existingLessonProgress?.status === LessonStatus.COMPLETED
        ? existingLessonProgress
        : existingLessonProgress
          ? await tx.lessonProgress.update({
              where: { id: existingLessonProgress.id },
              data: { status: LessonStatus.IN_PROGRESS },
            })
          : await tx.lessonProgress.create({
              data: {
                studentId: user.id,
                lessonId: checkpoint.lessonId,
                status: LessonStatus.IN_PROGRESS,
              },
            });

    const created = await tx.checkpointAttempt.create({
      data: {
        checkpointId,
        userId: user.id,
        lessonProgressId: lessonProgress.id,
        isPassing,
        completedAt: new Date(),
        responses: {
          create: evaluation.map((entry) => ({
            checkpointId,
            questionId: entry.questionId,
            studentId: user.id,
            lessonProgressId: lessonProgress.id,
            selectedIndex: entry.selectedIndex,
            selectedIndices: entry.selectedIndices.length > 0 ? entry.selectedIndices : undefined,
            numericAnswer: entry.numericAnswer,
            isCorrect: entry.isCorrect,
          })),
        },
      },
      include: {
        responses: true,
      },
    });

    if (isPassing && checkpoint.segmentId) {
      await tx.segmentProgress.upsert({
        where: {
          lessonProgressId_segmentId: {
            lessonProgressId: lessonProgress.id,
            segmentId: checkpoint.segmentId,
          },
        },
        update: {
          status: 'COMPLETED',
          completedAt: new Date(),
        },
        create: {
          lessonProgressId: lessonProgress.id,
          segmentId: checkpoint.segmentId,
          status: 'COMPLETED',
          completedAt: new Date(),
        },
      });
    }

    await syncLessonBadgesForStudent(tx, { studentId: user.id, lessonId: checkpoint.lessonId });

    return created;
  });

  return NextResponse.json({
    attemptId: attempt.id,
    isPassing,
    questions: evaluation,
  });
}
