import { NextRequest, NextResponse } from 'next/server';
import {
  fetchAccessibleCourseDetail,
  fetchAccessibleBadgeDetail,
  fetchUserByEmail,
} from '@/app/api/courses/lib/course-queries';
import { normalizeEmail } from '@/lib/text/email';
import { parseRequirementSummary } from '@/lib/badges/requirement-summary';
import { classifyStudentBadgeCohort, summarizeBadgeCohorts } from '@/lib/badgeCohorts';
import { fetchBadgeRatings } from '@/app/api/courses/lib/badge-ratings';
import { deriveBadgeAnalytics, type StoredBadgeStatus } from '@/lib/badgeAnalyticsStatus';
import { loadEarnedVia } from '@/lib/badges/badge-relations.service';
import prisma from '@/lib/prisma';
import { sharesSectionWith, visibleEnrollmentsFor } from '@/lib/sections';
import { areFeedbackRemindersAvailable } from '@/lib/reminders/availability';

function normalizeCourseId(courseId?: string | null) {
  const trimmed = courseId?.trim();
  return trimmed ? trimmed : null;
}

function normalizeBadgeId(badgeId?: string | null) {
  const trimmed = badgeId?.trim();
  return trimmed ? trimmed : null;
}

function formatTimestamp(seconds?: number | null) {
  const safeSeconds = Math.max(0, Math.floor(seconds ?? 0));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const remainingSeconds = safeSeconds % 60;
  return [hours, minutes, remainingSeconds].map((part) => String(part).padStart(2, '0')).join(':');
}

function formatDuration(seconds?: number | null) {
  if (!seconds || seconds <= 0) return null;
  return formatTimestamp(seconds);
}

function normalizeLessonCheckpoints(
  lesson: NonNullable<Awaited<ReturnType<typeof fetchAccessibleBadgeDetail>>>['lessons'][number]
) {
  return (lesson.checkpoints ?? []).map((checkpoint, index) => {
    const questionCount = checkpoint.questions?.length || checkpoint.questionCount;
    return {
      number: index + 1,
      title: checkpoint.label?.trim() || 'Checkpoint',
      question: checkpoint.questions[0]?.prompt ?? null,
      questionType: null,
      points: null,
      time: formatTimestamp(checkpoint.timeOffsetSeconds),
      segmentLabel: `Segment ${index + 1}`,
      questionCount,
      questionText: `${questionCount} question${questionCount === 1 ? '' : 's'}`,
    };
  });
}

function calculatePercent(count: number, total: number) {
  return total > 0 ? Math.round((count / total) * 100) : 0;
}

/**
 * Converts mutually exclusive counts into whole percentages that always total
 * exactly 100. Largest-remainder allocation avoids the 99/101% totals produced
 * by rounding each row independently.
 */
function calculatePartitionPercents(counts: number[], total: number) {
  if (total <= 0) return counts.map(() => 0);

  const exact = counts.map((count) => (count / total) * 100);
  const percentages = exact.map(Math.floor);
  const remaining = 100 - percentages.reduce((sum, percent) => sum + percent, 0);
  const remainderOrder = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);

  for (let index = 0; index < remaining; index += 1) {
    percentages[remainderOrder[index % remainderOrder.length].index] += 1;
  }

  return percentages;
}

export async function GET(req: NextRequest, context: { params: Promise<{ courseId: string; badgeId: string }> }) {
  try {
    const email = normalizeEmail(req.nextUrl.searchParams.get('email'));
    const { courseId: rawCourseId } = await context.params;
    const { badgeId: rawBadgeId } = await context.params;
    const courseId = normalizeCourseId(rawCourseId);
    const badgeId = normalizeBadgeId(rawBadgeId);

    if (!email) {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 });
    }

    if (!courseId) {
      return NextResponse.json({ error: 'Course id is required' }, { status: 400 });
    }

    if (!badgeId) {
      return NextResponse.json({ error: 'Badge id is required' }, { status: 400 });
    }

    const user = await fetchUserByEmail(email);

    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    const [course, badge] = await Promise.all([
      fetchAccessibleCourseDetail(user.id, courseId),
      fetchAccessibleBadgeDetail(user.id, courseId, badgeId),
    ]);

    if (!course) {
      return NextResponse.json(
        { error: 'Course not found or you do not have permission to view it.' },
        { status: 404 }
      );
    }

    if (!badge) {
      return NextResponse.json(
        { error: 'Course not found or you do not have permission to view it.' },
        { status: 404 }
      );
    }

    const badgeLesson = badge.lessons[0] ?? null;
    const requirement = badgeLesson?.badgeRequirements[0] ?? null;
    const badgeDetail = requirement?.badge;
    const parsedAssessment = parseRequirementSummary(requirement?.summary);
    const primarySegment =
      badgeLesson?.segments?.find((segment) => segment.videoUrl) ?? badgeLesson?.segments?.[0] ?? null;
    const lessonCheckpoints = badgeLesson ? normalizeLessonCheckpoints(badgeLesson) : [];
    const rubricGoal = badgeDetail?.rubricGoal ?? null;
    const assessment = {
      ...parsedAssessment,
      displayText: rubricGoal?.name ?? parsedAssessment.displayText,
      rubricGoal,
      videoTitle: primarySegment?.title ?? parsedAssessment.videoTitle,
      youtubeUrl: primarySegment?.videoUrl ?? parsedAssessment.youtubeUrl,
      videoLength: formatDuration(primarySegment?.duration) ?? parsedAssessment.videoLength,
      checkpoints: lessonCheckpoints.length > 0 ? lessonCheckpoints : parsedAssessment.checkpoints,
    };
    // Mirror the course-detail route: course owner is the instructor, otherwise
    // fall back to the viewer's active enrollment role (STUDENT/CHECKER).
    const viewerEnrollment = course.enrollments.find(
      (enrollment) => enrollment.student.id === user.id && enrollment.status === 'ACTIVE'
    );
    const viewerRole = course.createdById === user.id ? 'INSTRUCTOR' : (viewerEnrollment?.role ?? null);
    const allowCrossSectionView = course.settings?.allowCrossSectionView ?? false;
    // A checker without cross-section view sees only their own sections' students
    // (plus unsectioned ones), so the badge roster and every count below match.
    const sectionScoped = viewerRole === 'CHECKER' && !allowCrossSectionView;
    const viewerSections = viewerEnrollment?.sections.map((assignment) => assignment.section) ?? [];
    const visibleBadgeEnrollments = sectionScoped
      ? badge.enrollments.filter((enrollment) =>
          sharesSectionWith(
            viewerSections,
            enrollment.sections.map((assignment) => assignment.section)
          )
        )
      : badge.enrollments;

    const requirementLessonIds = badge.lessons.map((lesson) => lesson.id);
    const students = visibleBadgeEnrollments.map((enrollment) => {
      const progress = enrollment.student.badgeProgress[0] ?? null;
      const assessmentAttempts = enrollment.student.assessmentAttempts ?? [];
      const surveyResponses = enrollment.student.surveyResponses ?? [];
      // Shared with POST /api/messages so a group message reaches exactly the
      // students counted here.
      const { status, analyticsStatus, stillLearningReason, lessonStarted, lessonCompleted, latestAssessmentPassed } =
        deriveBadgeAnalytics({
          progress: progress ? { status: progress.status as StoredBadgeStatus } : null,
          lessonProgress: enrollment.student.lessonProgress,
          assessmentAttempts,
          surveyResponseCount: surveyResponses.length,
        });
      const latestFeedback = surveyResponses[0] ?? null;
      const cohort = classifyStudentBadgeCohort({
        badgeStatus: progress?.status ?? null,
        awardedAt: progress?.awardedAt ?? null,
        requirementLessonIds,
        lessonProgress: enrollment.student.lessonProgress,
        attempts: enrollment.student.assessmentAttempts,
      });

      return {
        enrollmentId: enrollment.id,
        sections: enrollment.sections.map((assignment) => assignment.section),
        // Rebuild the student payload without the lessonProgress rows fetched
        // above — they exist only to derive `status`.
        student: {
          id: enrollment.student.id,
          name: enrollment.student.name,
          email: enrollment.student.email,
          externalId: enrollment.student.externalId,
          badgeProgress: enrollment.student.badgeProgress,
        },
        progress: progress
          ? {
              id: progress.id,
              badgeId: progress.badgeId,
              status: progress.status,
              awardedAt: progress.awardedAt?.toISOString() ?? null,
              score: progress.score,
              updatedAt: progress.updatedAt.toISOString(),
            }
          : null,
        status,
        latestAssessmentPassed,
        analyticsStatus,
        stillLearningReason,
        videoStatus: lessonCompleted ? 'COMPLETED' : lessonStarted ? 'IN_PROGRESS' : 'NOT_STARTED',
        assessmentAttemptCount: assessmentAttempts.length,
        feedback: latestFeedback
          ? {
              rating: latestFeedback.rating,
              comment: latestFeedback.comment,
              submittedAt: latestFeedback.submittedAt.toISOString(),
              question: latestFeedback.prompt.question,
            }
          : null,
        cohort: cohort.cohort,
        stage: cohort.stage,
        locked: cohort.locked,
      };
    });
    const earnedVia = await loadEarnedVia(prisma, {
      courseId,
      badgeId,
      studentIds: students.filter((student) => student.status === 'COMPLETED').map((student) => student.student.id),
    });
    const cohorts = summarizeBadgeCohorts(
      students.map((student) => ({ cohort: student.cohort, stage: student.stage, locked: student.locked }))
    );
    const ratings = await fetchBadgeRatings({
      badgeId,
      lessons: badge.lessons.map((lesson) => ({ id: lesson.id, title: lesson.title })),
      studentIds: students.map((student) => student.student.id),
    });
    const totalStudents = students.length;
    const completedCount = students.filter((student) => student.status === 'COMPLETED').length;
    const inProgressCount = students.filter((student) => student.analyticsStatus === 'STILL_LEARNING').length;
    const notStartedCount = students.filter((student) => student.status === 'NOT_STARTED').length;
    const readyForAssessmentCount = students.filter((student) => student.status === 'READY_FOR_ASSESSMENT').length;
    const inReviewCount = students.filter(
      (student) => student.status === 'IN_REVIEW' && student.latestAssessmentPassed === true
    ).length;
    const lockedCount = students.filter((student) => student.status === 'LOCKED').length;
    // Assessment averages describe demonstrated proficiency, so exclude scores
    // from students who have not completed the badge/assessment yet.
    const scoredStudents = students.filter(
      (student) => student.analyticsStatus === 'PROFICIENT' && typeof student.progress?.score === 'number'
    );
    const averageScore =
      scoredStudents.length > 0
        ? Math.round(
            scoredStudents.reduce((sum, student) => sum + (student.progress?.score ?? 0), 0) / scoredStudents.length
          )
        : null;
    const videoInProgressCount = students.filter(
      (student) => student.stillLearningReason === 'VIDEO_IN_PROGRESS'
    ).length;
    const videoCompletedOnlyCount = students.filter(
      (student) => student.stillLearningReason === 'VIDEO_COMPLETED_ONLY'
    ).length;
    const inPersonFailedCount = students.filter((student) => student.stillLearningReason === 'IN_PERSON_FAILED').length;
    const [videoInProgressPercent, videoCompletedOnlyPercent, inPersonFailedPercent, inReviewPercent] =
      calculatePartitionPercents(
        [videoInProgressCount, videoCompletedOnlyCount, inPersonFailedCount, inReviewCount],
        inProgressCount
      );
    const feedbackRows = students.flatMap((student) => (student.feedback ? [student.feedback] : []));
    const averageRating =
      feedbackRows.length > 0
        ? Math.round((feedbackRows.reduce((sum, response) => sum + response.rating, 0) / feedbackRows.length) * 10) / 10
        : null;

    return NextResponse.json(
      {
        viewerRole,
        sectionScoped,
        feedbackRemindersAvailable: areFeedbackRemindersAvailable(),
        course: {
          ...course,
          enrollments: viewerRole
            ? visibleEnrollmentsFor(
                course.enrollments.map((enrollment) => ({
                  ...enrollment,
                  sections: enrollment.sections.map((assignment) => assignment.section),
                })),
                { userId: user.id, role: viewerRole, allowCrossSectionView }
              )
            : [],
        },
        badge: badgeDetail
          ? {
              ...badgeDetail,
              lesson: badgeLesson
                ? {
                    id: badgeLesson.id,
                    title: badgeLesson.title,
                    sortOrder: badgeLesson.sortOrder,
                  }
                : null,
            }
          : null,
        summary: {
          totalStudents,
          completedCount,
          inProgressCount,
          notStartedCount,
          readyForAssessmentCount,
          inReviewCount,
          lockedCount,
          completedPercent: calculatePercent(completedCount, totalStudents),
          inProgressPercent: calculatePercent(inProgressCount, totalStudents),
          notStartedPercent: calculatePercent(notStartedCount, totalStudents),
          readyForAssessmentPercent: calculatePercent(readyForAssessmentCount, totalStudents),
          inReviewPercent,
          lockedPercent: calculatePercent(lockedCount, totalStudents),
          averageScore,
          videoInProgressCount,
          videoCompletedOnlyCount,
          inPersonFailedCount,
          // These four mutually exclusive rows break down Still Learning, so
          // they share that cohort as their denominator and total exactly 100%.
          videoInProgressPercent,
          videoCompletedOnlyPercent,
          inPersonFailedPercent,
          feedbackResponseCount: feedbackRows.length,
          averageRating,
        },
        cohorts,
        ratings,
        assessment,
        students: students.map((student) => ({
          ...student,
          earnedVia: earnedVia?.get(student.student.id) ?? null,
        })),
        earnableThroughOtherBadge: earnedVia !== null,
      },
      { status: 200 }
    );
  } catch (error) {
    console.error('GET /api/courses/[courseId]/[badgeId] failed:', error);

    return NextResponse.json({ error: 'Failed to fetch badge details' }, { status: 500 });
  }
}
