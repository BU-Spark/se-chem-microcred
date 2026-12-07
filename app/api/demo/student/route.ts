import { NextResponse } from 'next/server';
import { BadgeRef, getPrerequisiteStatusForStudent } from '@/lib/badges/badge-relations.service';
import {
  BadgeStatus,
  CourseContactType,
  CourseRole,
  EnrollmentStatus,
  LessonStatus,
  type Prisma,
  SegmentStatus,
  SurveyContext,
} from '@prisma/client';
import prisma from '../../../../lib/prisma';
import { resolveBadgeCourseId, studentBadgeScope } from '../../../../lib/students/badgeScope';
import { normalizeCheckpointQuestion } from '../../../../lib/checkpointQuestions';
import { ensureCurrentUser } from '../../courses/lib/ensure-user';
import { syncLessonBadgesForStudent } from '../../../../lib/badgeProgress';
import { hasLessonActivity } from '../../../../lib/badgeBuckets';
import { isLessonReleased, lessonReleaseDate } from '../../../../lib/lessonVisibility';
import { lessonDeadline } from '../../../../lib/badgeAvailability';
import { deriveCatalogLessonStatus } from '../../../../lib/lessonStatus';
import { resolveName, type NamedPerson } from '../../../../lib/text/name';

function avatarPathForBase(base?: string | null): string {
  switch (base) {
    case 'RUBY':
      return '/edit_avatar/ruby.svg';
    case 'EMERALD':
      return '/edit_avatar/emerald.svg';
    case 'AMETHYST':
      return '/edit_avatar/amethyst.svg';
    case 'SAPPHIRE':
    default:
      return '/edit_avatar/sapphire.svg';
  }
}

function formatLastFirst(person?: NamedPerson | null) {
  const { first, last, isFallback } = resolveName(person);
  if (isFallback) return null;
  return last ? `${last}, ${first}` : first || null;
}

const STUDENT_BADGE_INCLUDE = {
  badge: {
    include: {
      requirements: {
        include: {
          lesson: {
            select: { courseId: true, slug: true, title: true },
          },
        },
      },
    },
  },
  // The badge whose completion earned this one, when earned through SATISFIES.
  satisfiedBy: { select: { id: true, name: true } },
} satisfies Prisma.StudentBadgeInclude;

function groupBadgesByStatus(badges: Array<ReturnType<typeof formatBadge>>) {
  return badges.reduce(
    (acc, badge) => {
      acc[badge.status].push(badge);
      return acc;
    },
    {
      [BadgeStatus.COMPLETED]: [] as ReturnType<typeof formatBadge>[],
      [BadgeStatus.READY_FOR_ASSESSMENT]: [] as ReturnType<typeof formatBadge>[],
      [BadgeStatus.IN_REVIEW]: [] as ReturnType<typeof formatBadge>[],
      [BadgeStatus.LEARNING]: [] as ReturnType<typeof formatBadge>[],
      [BadgeStatus.LOCKED]: [] as ReturnType<typeof formatBadge>[],
    }
  );
}

function formatBadge(
  studentBadge: {
    id: string;
    status: BadgeStatus;
    score: number | null;
    awardedAt: Date | null;
    cooldownUntil?: Date | null;
    qevWaivedAt?: Date | null;
    satisfiedBy?: { id: string; name: string } | null;
    badge: {
      id: string;
      slug: string;
      name: string;
      description: string | null;
      imageUrl: string | null;
      imagePositionX: number;
      imagePositionY: number;
      imageScale: number;
      requirements: Array<{
        lessonId: string | null;
        summary: string | null;
        lesson: { courseId: string; slug: string; title: string } | null;
      }>;
    };
  },
  // Latest assessment outcome, needed by the client to split the single IN_REVIEW
  // status into its two sub-states (pass → rate to finalize, fail → review feedback).
  latestAttemptPassed: boolean | null = null
) {
  const courseId = resolveBadgeCourseId(studentBadge.badge.requirements);

  const youtubeUrl = studentBadge.badge.requirements
    .map((requirement) => parseRequirementYoutubeUrl(requirement.summary))
    .find((url): url is string => Boolean(url));

  return {
    id: studentBadge.badge.id,
    courseId: courseId ?? null,
    slug: studentBadge.badge.slug,
    name: studentBadge.badge.name,
    description: studentBadge.badge.description,
    imageUrl: studentBadge.badge.imageUrl,
    imagePositionX: studentBadge.badge.imagePositionX,
    imagePositionY: studentBadge.badge.imagePositionY,
    imageScale: studentBadge.badge.imageScale,
    status: studentBadge.status,
    awardedAt: studentBadge.awardedAt?.toISOString() ?? null,
    score: studentBadge.score ?? null,
    latestAttemptPassed,
    cooldownUntil: studentBadge.cooldownUntil?.toISOString() ?? null,
    // An instructor cleared the lesson requirement for this student. Their lesson
    // progress is untouched, so without this the assessment would appear to have
    // unlocked itself.
    qevWaivedAt: studentBadge.qevWaivedAt?.toISOString() ?? null,
    // Earned by completing another badge rather than on its own.
    satisfiedBy: studentBadge.satisfiedBy ?? null,
    youtubeUrl: youtubeUrl ?? null,
    requirements: studentBadge.badge.requirements.map((requirement) => ({
      summary: requirement.summary,
      lessonSlug: requirement.lesson?.slug ?? null,
      lessonTitle: requirement.lesson?.title ?? null,
    })),
  };
}

function parseRequirementYoutubeUrl(summary?: string | null) {
  if (!summary) return null;

  try {
    const parsed = JSON.parse(summary) as { youtubeUrl?: unknown };
    return typeof parsed.youtubeUrl === 'string' && parsed.youtubeUrl.trim() ? parsed.youtubeUrl.trim() : null;
  } catch {
    return null;
  }
}

function formatLesson({
  lesson,
  progress,
  completedCheckpointIds = [],
  resumeTimeSeconds = 0,
  answeredCount = 0,
  answeredCheckpointIds = [],
  lastGradePercent = null,
  lastGradePassed = null,
  lastGradedAt = null,
}: {
  lesson: Awaited<ReturnType<typeof fetchLessons>>[number];
  progress?: Awaited<ReturnType<typeof fetchLessonProgress>> extends Array<infer T> ? T : never;
  completedCheckpointIds?: string[];
  resumeTimeSeconds?: number;
  answeredCount?: number;
  answeredCheckpointIds?: string[];
  lastGradePercent?: number | null;
  lastGradePassed?: boolean | null;
  lastGradedAt?: Date | null;
}) {
  const segmentStatusMap = new Map<string, SegmentStatus>();
  if (progress) {
    for (const segmentProgress of progress.segments) {
      segmentStatusMap.set(segmentProgress.segmentId, segmentProgress.status);
    }
  }

  const checkpointsBySegment = lesson.checkpoints.reduce<Record<string, string[]>>((acc, checkpoint) => {
    if (checkpoint.segmentId) {
      acc[checkpoint.segmentId] = acc[checkpoint.segmentId] ?? [];
      acc[checkpoint.segmentId].push(checkpoint.id);
    }
    return acc;
  }, {});

  let derivedStatus = progress?.status ?? LessonStatus.NOT_STARTED;
  if (derivedStatus !== LessonStatus.COMPLETED && (answeredCount > 0 || lastGradePassed === false)) {
    derivedStatus = LessonStatus.IN_PROGRESS;
  }

  return {
    id: lesson.id,
    slug: lesson.slug,
    title: lesson.title,
    summary: lesson.summary,
    description: lesson.description,
    thumbnailUrl: lesson.thumbnailUrl,
    estimatedMinutes: lesson.estimatedMinutes,
    dueDate:
      lessonDeadline(
        lesson.dueDate,
        lesson.badgeRequirements.map((requirement) => requirement.badge)
      )?.toISOString() ?? null,
    availableOn: lessonReleaseDate(lesson.badgeRequirements.map((req) => req.badge.availableOn))?.toISOString() ?? null,
    sortOrder: lesson.sortOrder,
    passingPercent: lesson.passingPercent,
    status: derivedStatus,
    percentComplete: 0, // placeholder; recomputed later with checkpoints + survey
    completedCheckpointIds,
    resumeTimeSeconds,
    answeredCheckpointIds,
    segments: lesson.segments.map((segment) => ({
      id: segment.id,
      title: segment.title,
      summary: segment.summary,
      duration: segment.duration,
      videoUrl: segment.videoUrl,
      muxPlaybackId: segment.muxPlaybackId,
      thumbnailUrl: segment.thumbnailUrl,
      status: segmentStatusMap.get(segment.id) ?? SegmentStatus.NOT_STARTED,
      checkpointIds: checkpointsBySegment[segment.id] ?? [],
    })),
    checkpoints: lesson.checkpoints.map((checkpoint) => ({
      id: checkpoint.id,
      title: checkpoint.title,
      label: checkpoint.label,
      meta: checkpoint.meta,
      description: checkpoint.description,
      questionCount: checkpoint.questionCount,
      segmentId: checkpoint.segmentId,
      timeOffsetSeconds: checkpoint.timeOffsetSeconds,
      snapshotUrl: checkpoint.snapshotUrl,
      questions: checkpoint.questions.map((question) => normalizeCheckpointQuestion(question)),
    })),
    badgeRequirements: lesson.badgeRequirements.map((requirement) => ({
      badgeId: requirement.badge.id,
      badgeName: requirement.badge.name,
      badgeSlug: requirement.badge.slug,
      youtubeUrl: parseRequirementYoutubeUrl(requirement.summary),
    })),
    skills: lesson.skills.map((skill) => skill.text),
    lastGradePercent: lastGradePercent ?? null,
    lastGradePassed: lastGradePassed ?? null,
    lastGradedAt: lastGradedAt ? lastGradedAt.toISOString() : null,
  };
}

async function fetchLessonProgress(studentId: string) {
  return prisma.lessonProgress.findMany({
    where: { studentId },
    include: {
      segments: true,
    },
  });
}

async function fetchLessons(courseId: string) {
  return prisma.lesson.findMany({
    where: {
      courseId,
      badgeRequirements: {
        some: {},
      },
    },
    include: {
      segments: {
        orderBy: { sortOrder: 'asc' },
      },
      checkpoints: {
        orderBy: { sortOrder: 'asc' },
        include: {
          questions: {
            orderBy: { sortOrder: 'asc' },
          },
        },
      },
      skills: {
        orderBy: { sortOrder: 'asc' },
      },
      badgeRequirements: {
        include: {
          badge: {
            select: {
              id: true,
              name: true,
              slug: true,
              availableOn: true,
              closesOn: true,
              neverCloses: true,
            },
          },
        },
      },
    },
    orderBy: { sortOrder: 'asc' },
  });
}

export async function GET(req: Request) {
  // Resolve (and lazily provision on first sign-in) the signed-in user, then load
  // the full record by id — avoids a second currentUser() call and an email re-query.
  const provisioned = await ensureCurrentUser();

  if (!provisioned) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // The signed-in user record and their first enrollment both depend only on
  // provisioned.id (not on each other), so fetch them concurrently rather than
  // adding two serial round-trips to Prisma Accelerate.
  const requestedCourseId = new URL(req.url).searchParams.get('courseId')?.trim() || null;

  const [student, enrollment, studentEnrollments] = await Promise.all([
    prisma.user.findUnique({
      where: { id: provisioned.id },
      include: {
        avatar: true,
        analytics: true,
      },
    }),
    prisma.enrollment.findFirst({
      where: {
        studentId: provisioned.id,
        ...(requestedCourseId ? { courseId: requestedCourseId } : {}),
        role: CourseRole.STUDENT,
      },
      include: {
        sections: true,
        course: {
          include: {
            contacts: {
              orderBy: { type: 'asc' },
            },
          },
        },
      },
    }),
    // Without a course, "not started" spans every course the student is in (the profile's
    // holistic totals, #300), not just the first enrollment.
    requestedCourseId
      ? Promise.resolve([])
      : prisma.enrollment.findMany({
          where: { studentId: provisioned.id, role: CourseRole.STUDENT },
          select: { courseId: true },
        }),
  ]);

  if (!student) {
    return NextResponse.json({ error: 'Student not found.' }, { status: 404 });
  }

  // The student's own section(s) for this course (e.g. "A1"). Stored on EnrollmentSection,
  // NOT on Course.section (which is a legacy single-section field).
  const studentSections = new Set((enrollment?.sections ?? []).map((s) => s.section));
  const primarySection = enrollment?.sections[0]?.section ?? enrollment?.course.section ?? null;

  // Badges are only course-scoped when the caller asked for a course. /badges (the
  // Badge Passport) and Home read this same endpoint with no courseId and are
  // cross-course by design; the course dashboard passes one and must not see badges
  // the student earned elsewhere.
  const badgeScope = studentBadgeScope({
    studentId: student.id,
    courseId: enrollment?.courseId ?? null,
    courseRequested: Boolean(requestedCourseId),
  });

  const notStartedCourseIds = requestedCourseId
    ? enrollment
      ? [enrollment.courseId]
      : []
    : Array.from(new Set(studentEnrollments.map((entry) => entry.courseId)));

  // Build the instructor + checker contact list from enrollments (the section-aware source
  // of truth) rather than CourseContact (which has no section). The query is folded into the
  // Promise.all below so it runs in parallel with the other reads instead of adding a serial
  // round-trip to Prisma Accelerate.
  const [
    courseStaff,
    courseBadges,
    lessonProgresses,
    lessons,
    initialStudentBadges,
    passingCheckpointAttempts,
    surveyResponses,
    checkpointResponses,
    assessmentAttempts,
  ] = await Promise.all([
    enrollment
      ? prisma.enrollment.findMany({
          where: {
            courseId: enrollment.courseId,
            role: { in: [CourseRole.INSTRUCTOR, CourseRole.CHECKER] },
            // Exclude pending checker requests — they aren't staff until approved.
            status: EnrollmentStatus.ACTIVE,
          },
          include: {
            sections: true,
            student: {
              select: {
                id: true,
                name: true,
                firstName: true,
                lastName: true,
                email: true,
                avatar: { select: { base: true } },
              },
            },
          },
        })
      : Promise.resolve([]),
    // Every badge attached to those courses (via a lesson's badge requirement),
    // used to derive the "not yet started" group below.
    notStartedCourseIds.length
      ? prisma.badge.findMany({
          where: { requirements: { some: { lesson: { courseId: { in: notStartedCourseIds } } } } },
          select: {
            id: true,
            slug: true,
            name: true,
            description: true,
            imageUrl: true,
            imagePositionX: true,
            imagePositionY: true,
            imageScale: true,
            requirements: { select: { lesson: { select: { courseId: true } } } },
          },
        })
      : Promise.resolve([]),
    fetchLessonProgress(student.id),
    enrollment ? fetchLessons(enrollment.courseId) : Promise.resolve([]),
    prisma.studentBadge.findMany({
      where: badgeScope,
      include: STUDENT_BADGE_INCLUDE,
    }),
    prisma.checkpointAttempt.findMany({
      // archivedAt: null excludes sealed failed-run answers so the student's
      // progress reflects only their current attempt.
      where: {
        userId: student.id,
        isPassing: true,
        archivedAt: null,
      },
      select: {
        checkpointId: true,
      },
    }),
    prisma.surveyResponse.findMany({
      where: {
        studentId: student.id,
      },
      select: {
        promptId: true,
      },
    }),
    prisma.checkpointResponse.findMany({
      where: { studentId: student.id, archivedAt: null },
      select: {
        checkpointId: true,
        questionId: true,
      },
    }),
    prisma.assessmentAttempt.findMany({
      where: {
        studentId: student.id,
      },
      orderBy: [{ completedAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        badgeId: true,
        passed: true,
      },
    }),
  ]);

  const checkpointLessonIdsByCheckpointId = new Map(
    lessons.flatMap((lesson) => lesson.checkpoints.map((checkpoint) => [checkpoint.id, lesson.id] as const))
  );
  const touchedLessonIds = new Set<string>(lessonProgresses.map((progress) => progress.lessonId));

  for (const attempt of passingCheckpointAttempts) {
    const lessonId = checkpointLessonIdsByCheckpointId.get(attempt.checkpointId);
    if (lessonId) {
      touchedLessonIds.add(lessonId);
    }
  }

  for (const response of checkpointResponses) {
    const lessonId = checkpointLessonIdsByCheckpointId.get(response.checkpointId);
    if (lessonId) {
      touchedLessonIds.add(lessonId);
    }
  }

  let studentBadges = initialStudentBadges;

  if (touchedLessonIds.size > 0) {
    await prisma.$transaction(async (tx) => {
      for (const lessonId of touchedLessonIds) {
        await syncLessonBadgesForStudent(tx, { studentId: student.id, lessonId });
      }
    });

    studentBadges = await prisma.studentBadge.findMany({
      where: badgeScope,
      include: STUDENT_BADGE_INCLUDE,
    });
  }

  const derivedContacts = courseStaff
    .filter((staff) => {
      if (staff.role === CourseRole.INSTRUCTOR) return true;
      // CHECKER: show those sharing the student's section. If the student has no section
      // assigned, or the checker is course-wide (no sections of their own), show them too.
      if (studentSections.size === 0) return true;
      if (staff.sections.length === 0) return true;
      return staff.sections.some((s) => studentSections.has(s.section));
    })
    .map((staff) => ({
      id: staff.id,
      type: staff.role === CourseRole.INSTRUCTOR ? CourseContactType.INSTRUCTOR : CourseContactType.CHECKER,
      name: formatLastFirst(staff.student) ?? staff.student.email ?? 'Unknown',
      email: staff.student.email ?? '',
      avatarUrl: avatarPathForBase(staff.student.avatar?.base),
    }));

  const surveyPrompts = await prisma.surveyPrompt.findMany({
    where: {
      OR: [
        { lessonId: { in: lessons.map((lesson) => lesson.id) } },
        { badgeId: { in: studentBadges.map((badge) => badge.badgeId) } },
      ],
    },
    include: {
      lesson: { select: { slug: true, title: true } },
      badge: { select: { id: true, slug: true, name: true } },
    },
  });

  const badgeSurveyPromptMap = surveyPrompts.reduce<Map<string, string[]>>((acc, prompt) => {
    if (prompt.context === SurveyContext.BADGE && prompt.badgeId) {
      const list = acc.get(prompt.badgeId) ?? [];
      list.push(prompt.id);
      acc.set(prompt.badgeId, list);
    }
    return acc;
  }, new Map());
  const progressByLessonId = new Map(lessonProgresses.map((progress) => [progress.lessonId, progress]));
  const latestAssessmentPassedByBadgeId = new Map<string, boolean>();
  for (const attempt of assessmentAttempts) {
    if (!latestAssessmentPassedByBadgeId.has(attempt.badgeId)) {
      latestAssessmentPassedByBadgeId.set(attempt.badgeId, attempt.passed);
    }
  }
  const surveyPromptIdsCompleted = new Set(surveyResponses.map((response) => response.promptId));
  const passingCheckpointIds = new Set(passingCheckpointAttempts.map((attempt) => attempt.checkpointId));
  const answeredQuestionsByCheckpoint = checkpointResponses.reduce<Map<string, Set<string>>>((acc, response) => {
    if (!response.questionId) {
      return acc;
    }
    const set = acc.get(response.checkpointId) ?? new Set<string>();
    set.add(response.questionId);
    acc.set(response.checkpointId, set);
    return acc;
  }, new Map());

  const lessonCatalog = lessons.map((lesson) => {
    const answeredCount = lesson.checkpoints.reduce((sum, cp) => {
      const answeredSet = answeredQuestionsByCheckpoint.get(cp.id);
      return sum + (answeredSet ? Math.min(answeredSet.size, cp.questions.length) : 0);
    }, 0);
    const allCheckpointsPassed =
      lesson.checkpoints.length === 0 ||
      lesson.checkpoints.every((checkpoint) => passingCheckpointIds.has(checkpoint.id));
    const completedCheckpointIds = lesson.checkpoints
      .filter((checkpoint) => passingCheckpointIds.has(checkpoint.id))
      .map((checkpoint) => checkpoint.id);

    const answeredCheckpointIds = lesson.checkpoints
      .filter((cp) => (answeredQuestionsByCheckpoint.get(cp.id)?.size ?? 0) > 0 || passingCheckpointIds.has(cp.id))
      .map((cp) => cp.id);
    const lastActiveCheckpoint = [...lesson.checkpoints]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .filter((cp) => answeredQuestionsByCheckpoint.get(cp.id)?.size || passingCheckpointIds.has(cp.id))
      .at(-1);
    const resumeTimeSeconds = lastActiveCheckpoint ? (lastActiveCheckpoint.timeOffsetSeconds ?? 0) + 1 : 0;

    const lessonProgress = progressByLessonId.get(lesson.id);
    const gradedPassed = lessonProgress?.lastGradePassed === true;
    // QEV completion is now purely checkpoints + passing grade — no lesson survey.
    const formatted = formatLesson({
      lesson,
      progress: lessonProgress
        ? {
            ...lessonProgress,
            status: deriveCatalogLessonStatus({
              storedStatus: lessonProgress.status,
              gradedPassed,
              allCheckpointsPassed,
              answeredCount,
              checkpointCount: lesson.checkpoints.length,
            }),
          }
        : undefined,
      completedCheckpointIds,
      resumeTimeSeconds,
      answeredCount,
      answeredCheckpointIds,
      lastGradePercent: lessonProgress?.lastGradePercent ?? null,
      lastGradePassed: lessonProgress?.lastGradePassed ?? null,
      lastGradedAt: lessonProgress?.lastGradedAt ?? null,
    });

    // percentComplete tracks passed checkpoints over total checkpoints (the client
    // renders this as an "X of N checkpoints" count).
    const totalUnits = lesson.checkpoints.length;
    const basePercentComplete =
      totalUnits > 0 ? Math.min(100, Math.round((completedCheckpointIds.length / totalUnits) * 100)) : 0;

    return {
      ...formatted,
      percentComplete: gradedPassed ? 100 : basePercentComplete,
    };
  });

  // Badges still locked behind an unfinished prerequisite, by course copy id. The
  // lesson routes enforce the same rule; this only lets the UI grey them out.
  const lockedByBadgeId = new Map<string, BadgeRef[]>();
  const prerequisiteStatuses = await Promise.all(
    notStartedCourseIds.map((courseId) =>
      getPrerequisiteStatusForStudent(prisma, {
        studentId: student.id,
        courseId,
        badgeIds: courseBadges.map((badge) => badge.id),
      })
    )
  );
  for (const statuses of prerequisiteStatuses) {
    for (const [badgeId, status] of statuses) {
      if (status.locked) lockedByBadgeId.set(badgeId, status.unmet);
    }
  }
  const lessonLockedBy = (lesson: { badgeRequirements: Array<{ badgeId: string }> }) =>
    lesson.badgeRequirements.flatMap((requirement) => lockedByBadgeId.get(requirement.badgeId) ?? []);

  // Hide lessons whose badge hasn't been released yet — everywhere a student
  // sees them (the row lists below and the catalog used by lesson pages).
  const now = new Date();
  const visibleLessons = lessonCatalog
    .filter((lesson) => isLessonReleased(lesson.availableOn ? new Date(lesson.availableOn) : null, now))
    .map((lesson) => ({ ...lesson, lockedBy: lessonLockedBy(lesson) }));

  // Locked lessons stay in: the course dashboard renders them greyed out with
  // "Requires X" (lockedBy) until their prerequisites are complete.
  const upNextLessons = visibleLessons
    .filter((lesson) => lesson.status === LessonStatus.NOT_STARTED)
    .sort((a, b) => (a.dueDate && b.dueDate ? Date.parse(a.dueDate) - Date.parse(b.dueDate) : 0));

  const continueLessons = visibleLessons
    .filter((lesson) => lesson.status === LessonStatus.IN_PROGRESS)
    .sort((a, b) => (a.dueDate && b.dueDate ? Date.parse(a.dueDate) - Date.parse(b.dueDate) : 0));

  const completedLessons = visibleLessons
    .filter((lesson) => lesson.status === LessonStatus.COMPLETED)
    .sort((a, b) => (a.dueDate && b.dueDate ? Date.parse(a.dueDate) - Date.parse(b.dueDate) : 0));

  const normalizedStudentBadges = studentBadges.map((entry) => {
    const requirementLessonIds = entry.badge.requirements
      .map((requirement) => requirement.lessonId)
      .filter((lessonId): lessonId is string => Boolean(lessonId));

    if (requirementLessonIds.length === 0) {
      return entry;
    }

    const hasInProgressRequirement = requirementLessonIds.some((lessonId) => {
      const progress = progressByLessonId.get(lessonId);
      return progress?.status === LessonStatus.IN_PROGRESS;
    });

    const allRequirementsCompleted = requirementLessonIds.every((lessonId) => {
      const progress = progressByLessonId.get(lessonId);
      if (!progress || progress.status !== LessonStatus.COMPLETED) {
        return false;
      }
      return true;
    });

    let status = entry.status;
    const latestAssessmentPassed = latestAssessmentPassedByBadgeId.get(entry.badgeId);

    if (status === BadgeStatus.LEARNING) {
      if (latestAssessmentPassed === false) {
        status = BadgeStatus.LEARNING;
      } else if (hasInProgressRequirement) {
        status = BadgeStatus.LEARNING;
      } else if (allRequirementsCompleted) {
        status = BadgeStatus.READY_FOR_ASSESSMENT;
      }
    }

    if (status === BadgeStatus.READY_FOR_ASSESSMENT && allRequirementsCompleted && !hasInProgressRequirement) {
      status = BadgeStatus.READY_FOR_ASSESSMENT;
    }

    // A passing IN_REVIEW badge whose finalize survey is already recorded reads as
    // COMPLETED (the survey route also flips this; this keeps the projection honest
    // if a client renders before that write is observed).
    if (status === BadgeStatus.IN_REVIEW && latestAssessmentPassed === true) {
      const promptIds = badgeSurveyPromptMap.get(entry.badgeId) ?? [];
      const surveyComplete = promptIds.length > 0 && promptIds.every((id) => surveyPromptIdsCompleted.has(id));
      if (surveyComplete) {
        status = BadgeStatus.COMPLETED;
      }
    }

    return status === entry.status
      ? entry
      : {
          ...entry,
          status,
        };
  });

  const isUnstartedLearningBadge = (entry: (typeof normalizedStudentBadges)[number]) => {
    if (entry.status !== BadgeStatus.LEARNING) {
      return false;
    }

    const requirementLessonIds = entry.badge.requirements
      .map((requirement) => requirement.lessonId)
      .filter((lessonId): lessonId is string => Boolean(lessonId));

    if (requirementLessonIds.length === 0) {
      return false;
    }

    return !requirementLessonIds.some((lessonId) => hasLessonActivity(progressByLessonId.get(lessonId)));
  };

  const startedStudentBadges = normalizedStudentBadges.filter((entry) => !isUnstartedLearningBadge(entry));
  const unstartedLearningBadges = normalizedStudentBadges.filter(isUnstartedLearningBadge).map((entry) => ({
    ...formatBadge(entry),
    status: 'NOT_STARTED' as const,
    lockedBy: lockedByBadgeId.get(entry.badgeId) ?? [],
  }));

  const badgeGroups = groupBadgesByStatus(
    startedStudentBadges.map((entry) => formatBadge(entry, latestAssessmentPassedByBadgeId.get(entry.badgeId) ?? null))
  );

  // "Not yet started" = course badges the student has no StudentBadge row for
  // yet, plus LEARNING rows with no requirement-lesson activity (above).
  const studentBadgeIds = new Set(studentBadges.map((sb) => sb.badgeId));
  const neverAttemptedBadges = courseBadges
    .filter((badge) => !studentBadgeIds.has(badge.id))
    .map((badge) => ({
      id: badge.id,
      courseId:
        badge.requirements.find((requirement) => notStartedCourseIds.includes(requirement.lesson?.courseId ?? ''))
          ?.lesson?.courseId ?? null,
      slug: badge.slug,
      name: badge.name,
      description: badge.description,
      status: 'NOT_STARTED' as const,
      awardedAt: null,
      score: null,
      latestAttemptPassed: null,
      cooldownUntil: null,
      qevWaivedAt: null,
      requirements: [] as Array<{ summary: string | null; lessonSlug: string | null; lessonTitle: string | null }>,
      lockedBy: lockedByBadgeId.get(badge.id) ?? [],
    }));
  const notStartedBadges = [...neverAttemptedBadges, ...unstartedLearningBadges];

  const badgeSurveyPrompts = surveyPrompts
    .filter((prompt) => prompt.context === SurveyContext.BADGE)
    .map((prompt) => ({
      id: prompt.id,
      question: prompt.question,
      badgeSlug: prompt.badge?.slug ?? null,
      badgeName: prompt.badge?.name ?? null,
      badgeId: prompt.badgeId ?? null,
      completed: surveyPromptIdsCompleted.has(prompt.id),
    }));

  // Only surface a badge survey once the badge is a passing IN_REVIEW (the pass-path
  // acknowledge+rate that finalizes it). The finalize route (POST /api/badges/[badgeId]/survey)
  // rejects any other status with 409, so showing the survey earlier produced a prompt that
  // could never be submitted — and thus never recorded as complete, causing it to keep
  // reappearing. A failed IN_REVIEW badge acknowledges through the feedback route instead.
  const finalizationReadyBadgeIds = new Set(
    normalizedStudentBadges
      .filter(
        (badge) => badge.status === BadgeStatus.IN_REVIEW && latestAssessmentPassedByBadgeId.get(badge.badgeId) === true
      )
      .map((badge) => badge.badgeId)
  );

  // Entries carry their badge's course so the client can filter them the same way it
  // filters badges.inReview. Without it a client could only course-check half of the
  // two "ready to finalize" sources.
  const badgeCourseIdByBadgeId = new Map(
    studentBadges.map((entry) => [entry.badgeId, resolveBadgeCourseId(entry.badge.requirements)] as const)
  );

  const pendingBadgeSurveys = badgeSurveyPrompts
    .filter(
      (prompt) =>
        prompt.badgeId && finalizationReadyBadgeIds.has(prompt.badgeId) && !surveyPromptIdsCompleted.has(prompt.id)
    )
    .map((prompt) => ({
      promptId: prompt.id,
      badgeId: prompt.badgeId as string,
      courseId: badgeCourseIdByBadgeId.get(prompt.badgeId as string) ?? null,
      badgeSlug: prompt.badgeSlug,
      badgeName: prompt.badgeName,
      question: prompt.question,
    }));

  return NextResponse.json({
    student: {
      id: student.id,
      name: student.name,
      firstName: student.firstName,
      lastName: student.lastName,
      email: student.email,
      externalId: student.externalId,
      gender: student.gender,
      raceEthnicity: student.raceEthnicity,
      parentalEducation: student.parentalEducation,
      pellGrantQualified: student.pellGrantQualified,
      createdAt: student.createdAt.toISOString(),
      avatar: student.avatar
        ? {
            base: student.avatar.base,
            face: student.avatar.face,
            accessory: student.avatar.accessory,
          }
        : null,
    },
    course: enrollment
      ? {
          id: enrollment.course.id,
          code: enrollment.course.code,
          section: primarySection,
          title: enrollment.course.title,
          description: enrollment.course.description,
          // Issue #309: the student course page shows only badges once archived.
          archivedAt: enrollment.course.archivedAt,
          contacts: derivedContacts,
        }
      : null,
    analytics: student.analytics
      ? {
          hoursLearning: student.analytics.hoursLearning,
          badgesCompleted: student.analytics.badgesCompleted,
          badgesReadyForAssessment: student.analytics.badgesReadyForAssessment,
          badgesNotAttempted: student.analytics.badgesNotAttempted,
          questionsAnswered: student.analytics.questionsAnswered,
          averageAssessmentScore: student.analytics.averageAssessmentScore,
          highestAssessmentScore: student.analytics.highestAssessmentScore,
        }
      : null,
    lessons: {
      catalog: visibleLessons,
      upNext: upNextLessons,
      inProgress: continueLessons,
      completed: completedLessons,
    },
    badges: {
      completed: badgeGroups[BadgeStatus.COMPLETED],
      readyForAssessment: badgeGroups[BadgeStatus.READY_FOR_ASSESSMENT],
      // IN_REVIEW covers both pass-pending-rate and fail-pending-acknowledge; the
      // client splits them on latestAttemptPassed.
      inReview: badgeGroups[BadgeStatus.IN_REVIEW],
      learning: badgeGroups[BadgeStatus.LEARNING],
      locked: badgeGroups[BadgeStatus.LOCKED],
      notStarted: notStartedBadges,
    },
    surveys: {
      // Lesson surveys were removed; QEV completion is checkpoints + passing grade.
      lesson: [] as never[],
      badge: badgeSurveyPrompts,
      pendingBadge: pendingBadgeSurveys,
    },
  });
}
