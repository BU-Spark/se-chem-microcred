'use client';

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useMyCourses } from './hooks/useMyCourses';
import { useDashboardAnalytics } from './hooks/useDashboardAnalytics';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useUser } from '@clerk/nextjs';
import { Icon } from '@iconify/react';
import { useSignOut } from '@/app/hooks/useSignOut';
import { useStudentData, type StudentData } from './hooks/useStudentData';
import styles from './page.module.css';
import courseStyles from './courses/page.module.css';
import { surveyFaceOptions } from '@/app/components/SurveyModal/faces';
import { SIDEBAR_NAV } from '@/app/components/Navigation/Sidebar';
import PageShell from '@/app/components/PageShell/PageShell';
import PageHeading from '@/app/components/PageHeading/PageHeading';

const COURSE_TAB_STORAGE_KEY = 'dashboardCourseTab';
type CourseTab = 'instructor' | 'enrolled' | 'checker' | 'archived';
const isCourseTab = (value: string): value is CourseTab =>
  value === 'instructor' || value === 'enrolled' || value === 'checker' || value === 'archived';
import BackButton from '@/app/components/BackButton/BackButton';
import CourseTileImage from '@/app/components/Courses/CourseTileImage';
import CourseCardMenu, { type CourseCardMenuItem } from '@/app/components/Courses/CourseCardMenu';
import SurveyModal from '@/app/components/SurveyModal/SurveyModal';
import type { CourseImageFields } from '@/lib/courseImage';

interface EnrolledCourseCardData extends CourseImageFields {
  id: string;
  courseId: string;
  title: string;
  image?: string;
  href?: string;
  archivedAt?: string | null;
}

type CourseContact = NonNullable<StudentData['course']>['contacts'][number];

type CoursePreviewLesson = {
  thumbnailUrl: string | null;
  segments: Array<{
    videoUrl: string | null;
    thumbnailUrl: string | null;
  }>;
};

type CreatedCourse = CourseImageFields & {
  id: string;
  title: string;
  description: string | null;
  section: string | null;
  sectionCount: number;
  createdAt: string;
  // Issue #309: set when the course is archived (read-only).
  archivedAt?: string | null;
  lessons: Array<{
    thumbnailUrl: string | null;
  }>;
};

const formatCourseCreatedDate = (createdAt: string) => {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return 'Unknown';

  return date.toLocaleDateString('en-US', {
    month: '2-digit',
    day: '2-digit',
    year: '2-digit',
  });
};

type EnrolledCourse = {
  id: string;
  role: 'STUDENT' | 'INSTRUCTOR' | 'CHECKER';
  course: CourseImageFields & {
    id: string;
    code: string;
    section: string | null;
    title: string;
    description: string | null;
    archivedAt?: string | null;
    contacts: CourseContact[];
    lessons: CoursePreviewLesson[];
  };
};

type CheckerCourseEnrollment = {
  id: string;
  role: 'INSTRUCTOR' | 'CHECKER';
  sections: string[];
  course: CreatedCourse;
};

type CourseCardMetric = {
  label: string;
  value: number | string;
  compact?: boolean;
};

type AnalyticsMetric = CourseCardMetric & {
  detail: string;
  icon: string;
  tone?: 'blue' | 'green' | 'amber' | 'slate';
};

const DEFAULT_LESSON_IMAGE = 'https://dummyimage.com/320x200/EBF2FF/1F5FAB&text=ChemSkills';

function extractYouTubeId(url?: string | null) {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  try {
    const u = new URL(trimmed);

    if (u.hostname.includes('youtu.be')) {
      const pathId = u.pathname.replace('/', '').trim();
      if (pathId.length === 11) return pathId;
    }

    const v = u.searchParams.get('v');
    if (v && v.length === 11) return v;

    const parts = u.pathname.split('/');
    const embedIndex = parts.indexOf('embed');
    if (embedIndex >= 0 && parts[embedIndex + 1]?.length === 11) {
      return parts[embedIndex + 1];
    }
  } catch {
    // ignore
  }

  const match = trimmed.match(/(?:youtu\.be\/|v=|embed\/)([\w-]{11})/);
  return match?.[1] ?? null;
}

function resolvePreviewImage(record?: CoursePreviewLesson | null) {
  if (!record) return DEFAULT_LESSON_IMAGE;

  const clean = (u?: string | null) => {
    if (!u) return null;
    const trimmed = u.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('/public/')) return trimmed.replace(/^\/public/, '');
    return trimmed;
  };

  const candidateUrls: (string | null | undefined)[] = [];

  if (record.segments && Array.isArray(record.segments)) {
    for (const seg of record.segments) {
      candidateUrls.push(seg?.videoUrl);
    }
  }

  for (const url of candidateUrls) {
    const id = extractYouTubeId(url);
    if (id) return `https://img.youtube.com/vi/${id}/hqdefault.jpg`;
  }

  const fromRecordThumb = clean(record.thumbnailUrl);
  if (fromRecordThumb) return fromRecordThumb;

  const primarySegment = record.segments?.[0];
  const fromSegmentThumb = clean(primarySegment?.thumbnailUrl);
  if (fromSegmentThumb) return fromSegmentThumb;

  return DEFAULT_LESSON_IMAGE;
}

// "Archived Dec 2026" label for greyed-out cards.
function formatArchivedLabel(archivedAt: string) {
  const date = new Date(archivedAt);
  if (Number.isNaN(date.getTime())) return 'Archived';
  return `Archived ${date.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}`;
}

function sortByArchivedAt<T extends { archivedAt?: string | null }>(items: T[]) {
  return [...items].sort((a, b) => (b.archivedAt ?? '').localeCompare(a.archivedAt ?? ''));
}

function resolveThumbnailUrl(course: CreatedCourse) {
  const candidate = course.lessons[0]?.thumbnailUrl?.trim();
  return candidate ? candidate : null;
}

function CreatedCourseCard({
  course,
  href,
  metrics,
  menuItems,
}: {
  course: CreatedCourse;
  href?: string;
  metrics?: CourseCardMetric[];
  menuItems?: CourseCardMenuItem[];
}) {
  const thumbnailUrl = resolveThumbnailUrl(course);
  const archivedAt = course.archivedAt ?? null;

  return (
    <div className={styles.courseCardShell}>
      <Link
        href={href ?? `/courses/${course.id}`}
        className={`${courseStyles.courseCard} ${metrics?.length ? styles.courseCardWithMetrics : ''} ${
          archivedAt ? styles.courseCardArchived : ''
        }`}
        data-testid="course-card"
        aria-label={archivedAt ? `Open ${course.title} (archived)` : `Open ${course.title}`}
      >
        <div className={courseStyles.courseMedia}>
          <CourseTileImage
            iconName={course.iconName}
            iconBgColor={course.iconBgColor}
            iconFgColor={course.iconFgColor}
            title={course.title}
            iconScale={0.38}
            fallback={
              thumbnailUrl ? (
                <Image
                  src={thumbnailUrl}
                  alt={`${course.title} preview`}
                  fill
                  sizes="(max-width: 768px) 100vw, 240px"
                  className={courseStyles.courseImage}
                />
              ) : (
                <div className={courseStyles.coursePlaceholder} aria-hidden="true" />
              )
            }
          />
        </div>
        <div className={`${courseStyles.courseCardCaption} ${metrics?.length ? styles.courseCardCaptionSpan : ''}`}>
          <h3 className={courseStyles.courseCardTitle}>{course.title}</h3>
          {archivedAt ? <span className={styles.archivedLabel}>{formatArchivedLabel(archivedAt)}</span> : null}
          <Icon icon="lucide:arrow-up-right" className={courseStyles.courseCardArrow} aria-hidden="true" />
        </div>
        {metrics?.length ? (
          <div className={styles.courseCardMetrics} aria-label={`${course.title} analytics`}>
            {metrics.map((metric) => (
              <span
                key={metric.label}
                className={`${styles.courseCardMetric} ${metric.compact ? styles.courseCardMetricCompact : ''}`}
              >
                <strong>{metric.value}</strong>
                <span>{metric.label}</span>
              </span>
            ))}
          </div>
        ) : null}
      </Link>
      {menuItems?.length ? <CourseCardMenu courseTitle={course.title} items={menuItems} /> : null}
    </div>
  );
}

function enrollmentToCard(enrollment: EnrolledCourse): EnrolledCourseCardData {
  const course = enrollment.course;

  return {
    id: enrollment.id,
    courseId: course.id,
    title: course.title,
    image: resolvePreviewImage(course.lessons[0]),
    href: `/course_dashboard?courseId=${course.id}`,
    archivedAt: course.archivedAt ?? null,
    iconName: course.iconName,
    iconBgColor: course.iconBgColor,
    iconFgColor: course.iconFgColor,
  };
}

function HomeContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const { isLoaded, isSignedIn, user } = useUser();
  const signOut = useSignOut();
  const email = user?.primaryEmailAddress?.emailAddress ?? null;

  const { data: studentData, refresh } = useStudentData(email);

  // One consolidated SWR-cached fetch replaces the three per-role fetches. The
  // single loading/error state applies to all sections, matching the prior
  // behaviour where the three calls always resolved together. Gated on Clerk
  // auth so we never fetch before the user is known to be signed in.
  const {
    data: myCourses,
    created,
    enrolled,
    checker,
    isLoading,
    error: fetchError,
    mutate: refreshCourses,
  } = useMyCourses(isLoaded && isSignedIn);
  // Hidden until confirmed, so non-allowlisted users never see a create button flash in.
  const canCreateCourse = myCourses?.canCreateCourse ?? false;
  const {
    data: dashboardAnalytics,
    isLoading: isLoadingDashboardAnalytics,
    error: dashboardAnalyticsError,
  } = useDashboardAnalytics(isLoaded && isSignedIn);
  const coursesError = fetchError
    ? fetchError instanceof Error
      ? fetchError.message
      : 'Unable to load courses.'
    : null;

  const isLoadingCreated = isLoading;
  const createdError = coursesError;
  const isLoadingEnrolled = isLoading;
  const enrolledError = coursesError;
  const isLoadingCheckerCourses = isLoading;
  const checkerCoursesError = coursesError;

  const [isSigningOut, setIsSigningOut] = useState(false);
  const [activeCourseTab, setActiveCourseTab] = useState<CourseTab>('enrolled');
  useEffect(() => {
    const stored = window.localStorage.getItem(COURSE_TAB_STORAGE_KEY);
    if (stored && isCourseTab(stored)) setActiveCourseTab(stored);
  }, []);
  const selectCourseTab = useCallback((tab: CourseTab) => {
    setActiveCourseTab(tab);
    window.localStorage.setItem(COURSE_TAB_STORAGE_KEY, tab);
  }, []);
  const [activeSurvey, setActiveSurvey] = useState<{
    promptId: string;
    badgeId: string;
    badgeSlug: string | null;
    badgeName: string | null;
    question: string;
  } | null>(null);
  const [surveyRating, setSurveyRating] = useState(3);
  const [isSubmittingSurvey, setIsSubmittingSurvey] = useState(false);
  const [surveyError, setSurveyError] = useState<string | null>(null);
  const [isDuplicateOpen, setIsDuplicateOpen] = useState(false);
  // Issue #309: archive / delete confirmation for a course card's menu.
  const [courseDialog, setCourseDialog] = useState<{
    course: CreatedCourse;
    mode: 'archive' | 'delete' | 'deleteBlocked';
  } | null>(null);
  const [courseDialogBusy, setCourseDialogBusy] = useState<'archive' | 'archiveDuplicate' | 'delete' | null>(null);
  const [courseDialogError, setCourseDialogError] = useState<string | null>(null);
  const [courseActionError, setCourseActionError] = useState<string | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState('');
  const [joinStatus, setJoinStatus] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [isJoiningCourse, setIsJoiningCourse] = useState(false);
  const [isJoinModalOpen, setIsJoinModalOpen] = useState(false);
  // Which entry point opened the join modal — drives the modal's copy. The
  // backend still resolves the actual role from whichever code is entered.
  const [joinMode, setJoinMode] = useState<'student' | 'checker'>('student');
  // True after a checker request is submitted (pending approval) — keeps the
  // modal open briefly to show the confirmation before it auto-closes.
  const [joinPending, setJoinPending] = useState(false);

  const openJoinModal = useCallback((mode: 'student' | 'checker') => {
    setJoinMode(mode);
    setJoinError(null);
    setJoinStatus(null);
    setJoinPending(false);
    setIsJoinModalOpen(true);
  }, []);

  const closeJoinModal = useCallback(() => {
    setIsJoinModalOpen(false);
    setJoinError(null);
    setJoinStatus(null);
    setJoinPending(false);
  }, []);

  // Auto-close the modal a few seconds after a pending checker request lands.
  useEffect(() => {
    if (!isJoinModalOpen || !joinPending || !joinStatus) return;
    const timer = setTimeout(() => closeJoinModal(), 3000);
    return () => clearTimeout(timer);
  }, [isJoinModalOpen, joinPending, joinStatus, closeJoinModal]);

  const navItems = SIDEBAR_NAV;
  const displayName = myCourses?.user.name || studentData?.student?.name || '';
  const assessmentAccessMessage = searchParams.get('assessmentMessage');
  const showAssessmentAccessModal = Boolean(searchParams.get('assessmentAccess'));

  const pendingSurveyBadges = useMemo(() => studentData?.surveys?.pendingBadge ?? [], [studentData]);

  // Finalization is the pass-path of IN_REVIEW: a passing attempt awaiting the
  // student's acknowledge + rating. Fail-path IN_REVIEW badges are handled on the
  // feedback page, not here.
  const readyForFinalization = useMemo(
    () => (studentData?.badges?.inReview ?? []).filter((badge) => badge.latestAttemptPassed === true),
    [studentData]
  );

  const readyBadgeAlerts = useMemo(() => {
    if (pendingSurveyBadges.length > 0) return pendingSurveyBadges;

    return readyForFinalization.map((badge) => ({
      promptId: `auto-${badge.id}`,
      badgeId: badge.id,
      badgeSlug: badge.slug,
      badgeName: badge.name,
      question: `Complete the final survey for ${badge.name}`,
    }));
  }, [pendingSurveyBadges, readyForFinalization]);

  // Issue #309: archived courses leave the role tabs and are listed together
  // under the Archived tab instead.
  const allCreatedCourses = useMemo<CreatedCourse[]>(() => created?.courses ?? [], [created]);
  const createdCourses = useMemo(() => allCreatedCourses.filter((course) => !course.archivedAt), [allCreatedCourses]);
  const archivedCreatedCourses = useMemo(
    () => sortByArchivedAt(allCreatedCourses.filter((course) => course.archivedAt)),
    [allCreatedCourses]
  );
  const allCheckerEnrollments = useMemo<CheckerCourseEnrollment[]>(() => checker?.enrollments ?? [], [checker]);
  const checkerEnrollments = useMemo(
    () => allCheckerEnrollments.filter((enrollment) => !enrollment.course.archivedAt),
    [allCheckerEnrollments]
  );
  const archivedCheckerEnrollments = useMemo(
    () => allCheckerEnrollments.filter((enrollment) => enrollment.course.archivedAt),
    [allCheckerEnrollments]
  );

  const allEnrolledCourseCards = useMemo(
    () => (enrolled?.enrollments ?? []).map((e: EnrolledCourse) => enrollmentToCard(e)),
    [enrolled]
  );
  const enrolledCourseCards = useMemo(
    () => allEnrolledCourseCards.filter((card) => !card.archivedAt),
    [allEnrolledCourseCards]
  );
  const archivedEnrolledCourseCards = useMemo(
    () => allEnrolledCourseCards.filter((card) => card.archivedAt),
    [allEnrolledCourseCards]
  );
  const archivedCount =
    archivedCreatedCourses.length + archivedCheckerEnrollments.length + archivedEnrolledCourseCards.length;

  const instructorAnalytics = useMemo<AnalyticsMetric[]>(
    () => [
      {
        label: 'Need assessment',
        value: dashboardAnalytics?.instructor.readyForAssessment ?? 0,
        detail: 'students ready for an in-person assessment',
        icon: 'lucide:clipboard-check',
        tone: 'amber',
      },
      {
        label: 'Awaiting student review',
        value: dashboardAnalytics?.instructor.awaitingStudentReview ?? 0,
        detail: 'assessments submitted with feedback to review',
        icon: 'lucide:message-square-text',
        tone: 'blue',
      },
      {
        label: 'Checker requests',
        value: dashboardAnalytics?.instructor.pendingCheckerRequests ?? 0,
        detail: 'pending checker access requests',
        icon: 'lucide:user-round-check',
        tone: 'green',
      },
      {
        label: 'Upcoming deadlines',
        value: dashboardAnalytics?.instructor.upcomingDeadlines ?? 0,
        detail: `lesson deadlines in the next ${dashboardAnalytics?.windowDays ?? 14} days`,
        icon: 'lucide:calendar-clock',
        tone: 'slate',
      },
    ],
    [dashboardAnalytics]
  );

  const enrolledAnalytics = useMemo<AnalyticsMetric[]>(
    () => [
      {
        label: 'Lessons to start',
        value: dashboardAnalytics?.student.lessonsNotStarted ?? 0,
        detail: 'assigned lessons not yet started',
        icon: 'lucide:play-circle',
        tone: 'amber',
      },
      {
        label: 'Continue learning',
        value: dashboardAnalytics?.student.lessonsInProgress ?? 0,
        detail: 'lessons currently in progress',
        icon: 'lucide:book-open-check',
        tone: 'blue',
      },
      {
        label: 'Ready for assessment',
        value: dashboardAnalytics?.student.readyForAssessment ?? 0,
        detail: 'badges ready for in-person assessment',
        icon: 'lucide:circle-check-big',
        tone: 'green',
      },
      {
        label: 'Due soon',
        value: dashboardAnalytics?.student.upcomingDeadlines ?? 0,
        detail: `${dashboardAnalytics?.student.overdueLessons ?? 0} overdue · next ${dashboardAnalytics?.windowDays ?? 14} days`,
        icon: 'lucide:calendar-clock',
        tone: dashboardAnalytics?.student.overdueLessons ? 'amber' : 'slate',
      },
    ],
    [dashboardAnalytics]
  );

  const checkerAnalytics = useMemo<AnalyticsMetric[]>(
    () => [
      {
        label: 'Need assessment',
        value: dashboardAnalytics?.checker.readyForAssessment ?? 0,
        detail: 'students ready within your assigned sections',
        icon: 'lucide:clipboard-check',
        tone: 'amber',
      },
      {
        label: 'Awaiting student review',
        value: dashboardAnalytics?.checker.awaitingStudentReview ?? 0,
        detail: 'submitted assessments awaiting acknowledgement',
        icon: 'lucide:message-square-text',
        tone: 'blue',
      },
      {
        label: 'Upcoming deadlines',
        value: dashboardAnalytics?.checker.upcomingDeadlines ?? 0,
        detail: `assigned-course deadlines in the next ${dashboardAnalytics?.windowDays ?? 14} days`,
        icon: 'lucide:calendar-clock',
        tone: 'slate',
      },
    ],
    [dashboardAnalytics]
  );
  void instructorAnalytics;
  void enrolledAnalytics;
  void checkerAnalytics;

  const isLoadingRoles = isLoadingCreated || isLoadingCheckerCourses || isLoadingEnrolled;
  // The Archived tab only exists while there is something in it.
  const courseTab: CourseTab =
    activeCourseTab === 'archived' && !isLoadingRoles && archivedCount === 0 ? 'enrolled' : activeCourseTab;
  useEffect(() => {
    if (isLoaded && !isSignedIn) {
      router.replace('/splash');
    }
  }, [isLoaded, isSignedIn, router]);

  useEffect(() => {
    const slug = searchParams.get('surveyBadge');
    if (!slug) return;

    const target = pendingSurveyBadges.find((entry) => entry.badgeSlug === slug)?.badgeSlug ?? slug;
    router.replace(`/badges/${encodeURIComponent(target)}/feedback`);
  }, [pendingSurveyBadges, router, searchParams]);

  useEffect(() => {
    if (pendingSurveyBadges.length === 0) {
      setActiveSurvey(null);
    }
  }, [pendingSurveyBadges]);

  const handleSignOut = async () => {
    if (isSigningOut) return;

    setIsSigningOut(true);
    try {
      await signOut();
      router.replace('/splash');
    } catch (error) {
      console.error('Failed to sign out', error);
      setIsSigningOut(false);
    }
  };

  const closeSurveyModal = useCallback(() => {
    setActiveSurvey(null);
    setSurveyError(null);

    const params = new URLSearchParams(searchParams.toString());
    params.delete('surveyBadge');
    const nextPath = params.size ? `${pathname}?${params.toString()}` : pathname;

    router.replace(nextPath, { scroll: false });
  }, [pathname, router, searchParams]);

  const closeAssessmentAccessModal = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete('assessmentAccess');
    params.delete('assessmentMessage');
    const nextPath = params.size ? `${pathname}?${params.toString()}` : pathname;

    router.replace(nextPath, { scroll: false });
  }, [pathname, router, searchParams]);

  // Finalization now happens on the badge review page: passing students must see
  // their assessment feedback before rating + finalizing. Route there instead of
  // opening the survey modal directly.
  const handleStartSurvey = useCallback(
    (target?: {
      promptId: string;
      badgeId: string;
      badgeSlug: string | null;
      badgeName: string | null;
      question: string;
    }) => {
      const surveyTarget = target ?? readyBadgeAlerts[0];
      if (!surveyTarget) return;

      router.push(
        surveyTarget.badgeSlug ? `/badges/${encodeURIComponent(surveyTarget.badgeSlug)}/feedback` : '/badges'
      );
    },
    [readyBadgeAlerts, router]
  );

  const handleSubmitSurvey = useCallback(async () => {
    if (!activeSurvey || !studentData?.student.email || isSubmittingSurvey) return;

    setIsSubmittingSurvey(true);
    setSurveyError(null);

    try {
      const response = await fetch(`/api/badges/${activeSurvey.badgeId}/survey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: studentData.student.email,
          rating: surveyRating,
        }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(payload.error ?? 'Failed to submit survey.');
      }

      await refresh();
      closeSurveyModal();
    } catch (error) {
      console.error('Failed to submit survey', error);
      setSurveyError(error instanceof Error ? error.message : 'Failed to submit survey. Please try again.');
    } finally {
      setIsSubmittingSurvey(false);
    }
  }, [activeSurvey, surveyRating, studentData, refresh, closeSurveyModal, isSubmittingSurvey]);

  const handleDuplicateCourse = useCallback(
    async (courseId: string) => {
      setDuplicatingId(courseId);
      setDuplicateError(null);
      try {
        const response = await fetch(`/api/courses/${courseId}/duplicate`, { method: 'POST' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error ?? 'Failed to duplicate course.');
        router.push(`/courses/${payload.course.id}?duplicated=1`);
      } catch (error) {
        setDuplicateError(error instanceof Error ? error.message : 'Failed to duplicate course.');
        setDuplicatingId(null);
      }
    },
    [router]
  );

  const openCourseDialog = useCallback((course: CreatedCourse, mode: 'archive' | 'delete') => {
    setCourseDialogError(null);
    setCourseDialogBusy(null);
    setCourseDialog({ course, mode });
  }, []);

  const closeCourseDialog = useCallback(() => {
    if (courseDialogBusy) return;
    setCourseDialog(null);
  }, [courseDialogBusy]);

  const archiveCourse = useCallback(
    async (alsoDuplicate: boolean) => {
      if (!courseDialog || courseDialogBusy) return;
      const courseId = courseDialog.course.id;
      setCourseDialogBusy(alsoDuplicate ? 'archiveDuplicate' : 'archive');
      setCourseDialogError(null);
      try {
        const response = await fetch(`/api/courses/${encodeURIComponent(courseId)}/archive`, { method: 'POST' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error ?? 'Failed to archive course.');

        if (alsoDuplicate) {
          const duplicate = await fetch(`/api/courses/${encodeURIComponent(courseId)}/duplicate`, { method: 'POST' });
          const duplicatePayload = await duplicate.json().catch(() => ({}));
          if (!duplicate.ok) {
            await refreshCourses();
            throw new Error(
              `The course was archived, but duplicating it failed: ${duplicatePayload.error ?? 'unknown error'}.`
            );
          }
          router.push(`/courses/${duplicatePayload.course.id}?duplicated=1`);
          return;
        }

        await refreshCourses();
        setCourseDialog(null);
        setCourseDialogBusy(null);
      } catch (error) {
        setCourseDialogError(error instanceof Error ? error.message : 'Failed to archive course.');
        setCourseDialogBusy(null);
      }
    },
    [courseDialog, courseDialogBusy, refreshCourses, router]
  );

  const deleteCourse = useCallback(async () => {
    if (!courseDialog || courseDialogBusy) return;
    setCourseDialogBusy('delete');
    setCourseDialogError(null);
    try {
      const response = await fetch(`/api/courses/${encodeURIComponent(courseDialog.course.id)}`, { method: 'DELETE' });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 409 && payload.error === 'has_progress') {
        setCourseDialog({ course: courseDialog.course, mode: 'deleteBlocked' });
        setCourseDialogBusy(null);
        return;
      }
      if (!response.ok) throw new Error(payload.error ?? 'Failed to delete course.');
      await refreshCourses();
      setCourseDialog(null);
      setCourseDialogBusy(null);
    } catch (error) {
      setCourseDialogError(error instanceof Error ? error.message : 'Failed to delete course.');
      setCourseDialogBusy(null);
    }
  }, [courseDialog, courseDialogBusy, refreshCourses]);

  // Unarchiving is harmless and reversible, so it runs without a dialog.
  const unarchiveCourse = useCallback(
    async (courseId: string) => {
      setCourseActionError(null);
      try {
        const response = await fetch(`/api/courses/${encodeURIComponent(courseId)}/archive`, { method: 'DELETE' });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error ?? 'Failed to unarchive course.');
        await refreshCourses();
      } catch (error) {
        setCourseActionError(error instanceof Error ? error.message : 'Failed to unarchive course.');
      }
    },
    [refreshCourses]
  );

  // Duplicating from a card shows progress and errors in the duplicate dialog.
  const startDuplicate = useCallback(
    (courseId: string) => {
      setDuplicateError(null);
      setIsDuplicateOpen(true);
      void handleDuplicateCourse(courseId);
    },
    [handleDuplicateCourse]
  );

  const instructorMenuItems = useCallback(
    (course: CreatedCourse): CourseCardMenuItem[] => {
      const duplicate: CourseCardMenuItem[] = canCreateCourse
        ? [{ label: 'Duplicate', icon: 'lucide:copy', onSelect: () => startDuplicate(course.id) }]
        : [];
      return course.archivedAt
        ? [
            // No Delete while archived: unarchive first (the API refuses it too).
            { label: 'Unarchive', icon: 'lucide:archive-restore', onSelect: () => void unarchiveCourse(course.id) },
            ...duplicate,
          ]
        : [
            { label: 'Edit', icon: 'lucide:pencil', onSelect: () => router.push(`/courses/new?courseId=${course.id}`) },
            ...duplicate,
            { label: 'Archive', icon: 'lucide:archive', onSelect: () => openCourseDialog(course, 'archive') },
            {
              label: 'Delete',
              icon: 'lucide:trash-2',
              danger: true,
              onSelect: () => openCourseDialog(course, 'delete'),
            },
          ];
    },
    [canCreateCourse, openCourseDialog, router, startDuplicate, unarchiveCourse]
  );

  const handleJoinCourse = useCallback(async () => {
    if (isJoiningCourse) return;

    setJoinError(null);
    setJoinStatus(null);

    const code = joinCode.trim();
    if (!code) {
      setJoinError('Enter a course code to join.');
      return;
    }

    setIsJoiningCourse(true);
    try {
      const response = await fetch('/api/courses/join', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ code }),
      });
      const payload = await response.json().catch(() => ({
        error: `Request failed: ${response.status}`,
      }));

      if (!response.ok) {
        throw new Error(payload.error ?? 'Unable to join course.');
      }

      setJoinCode('');
      setJoinStatus(payload.message ?? `You joined ${payload.course?.title ?? 'the course'}.`);
      // Checker joins return a pending request — keep the modal open so the
      // confirmation is visible (it auto-closes after a few seconds). Direct
      // (student) joins close the modal right away.
      setJoinPending(Boolean(payload.pending));
      if (!payload.pending) {
        setIsJoinModalOpen(false);
      }
      await refreshCourses();
    } catch (error) {
      setJoinError(error instanceof Error ? error.message : 'Unable to join course.');
    } finally {
      setIsJoiningCourse(false);
    }
  }, [isJoiningCourse, joinCode, refreshCourses]);

  if (!isLoaded || !isSignedIn) return null;

  const renderEnrolledCourseCard = (course: EnrolledCourseCardData) => {
    const imageSrc = course.image ?? DEFAULT_LESSON_IMAGE;
    const isYouTubeThumb =
      imageSrc.includes('ytimg.com') || imageSrc.includes('youtube.com') || imageSrc.includes('img.youtube.com');
    const analytics = dashboardAnalytics?.byCourse?.student?.[course.courseId] ?? {};
    const archivedAt = course.archivedAt ?? null;

    return (
      <Link
        key={course.id}
        href={course.href ?? '#'}
        className={`${courseStyles.courseCard} ${archivedAt ? styles.courseCardArchived : styles.courseCardWithMetrics}`}
        data-testid="enrolled-course-card"
        aria-label={archivedAt ? `Open ${course.title} (archived)` : `Open ${course.title}`}
      >
        <div className={courseStyles.courseMedia}>
          <CourseTileImage
            iconName={course.iconName}
            iconBgColor={course.iconBgColor}
            iconFgColor={course.iconFgColor}
            title={course.title}
            iconScale={0.38}
            fallback={
              isYouTubeThumb ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={imageSrc} alt={`${course.title} preview`} className={courseStyles.courseImage} />
              ) : (
                <Image
                  src={imageSrc}
                  alt={`${course.title} preview`}
                  fill
                  sizes="(max-width: 768px) 100vw, 240px"
                  className={courseStyles.courseImage}
                />
              )
            }
          />
        </div>
        <div className={`${courseStyles.courseCardCaption} ${archivedAt ? '' : styles.courseCardCaptionSpan}`}>
          <h3 className={courseStyles.courseCardTitle}>{course.title}</h3>
          {archivedAt ? <span className={styles.archivedLabel}>{formatArchivedLabel(archivedAt)}</span> : null}
          <Icon icon="lucide:arrow-up-right" className={courseStyles.courseCardArrow} aria-hidden="true" />
        </div>
        {!isLoadingDashboardAnalytics && !archivedAt ? (
          <div className={styles.courseCardMetrics} aria-label={`${course.title} analytics`}>
            <span className={styles.courseCardMetric}>
              <strong>{analytics.lessonsNotStarted ?? 0}</strong>
              <span>Not started</span>
            </span>
            <span className={styles.courseCardMetric}>
              <strong>{analytics.lessonsInProgress ?? 0}</strong>
              <span>In progress</span>
            </span>
            <span className={styles.courseCardMetric}>
              <strong>{analytics.lessonsCompleted ?? 0}</strong>
              <span>Completed</span>
            </span>
          </div>
        ) : null}
      </Link>
    );
  };

  return (
    <PageShell
      navItems={navItems}
      displayName={displayName}
      onSignOut={handleSignOut}
      isSigningOut={isSigningOut}
      pageClassName={styles.page}
      mainClassName={styles.main}
      overlays={
        <>
          {courseDialog ? (
            <div
              className={styles.surveyOverlay}
              role="dialog"
              aria-modal="true"
              aria-labelledby="course-dialog-title"
              onClick={closeCourseDialog}
            >
              <div className={styles.dupModal} onClick={(event) => event.stopPropagation()}>
                <div className={styles.modalHeader}>
                  <div className={styles.modalHeadingGroup}>
                    <span className={styles.modalIcon} aria-hidden="true">
                      <Icon icon={courseDialog.mode === 'delete' ? 'lucide:trash-2' : 'lucide:archive'} />
                    </span>
                    <div>
                      <h2 id="course-dialog-title" className={styles.dupHeader}>
                        {courseDialog.mode === 'archive'
                          ? `Archive ${courseDialog.course.title}?`
                          : courseDialog.mode === 'delete'
                            ? `Delete ${courseDialog.course.title}?`
                            : 'Archive course instead?'}
                      </h2>
                      <p className={styles.dupSubhead}>
                        {courseDialog.mode === 'delete'
                          ? 'This permanently removes the course and its content. It cannot be undone.'
                          : courseDialog.mode === 'deleteBlocked'
                            ? 'Students have made progress in this course, so it can’t be deleted.'
                            : 'You can unarchive it at any time.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={styles.modalCloseButton}
                    aria-label="Close dialog"
                    onClick={closeCourseDialog}
                    disabled={courseDialogBusy !== null}
                  >
                    <Icon icon="lucide:x" aria-hidden="true" />
                  </button>
                </div>

                {courseDialog.mode !== 'delete' ? (
                  <ul className={styles.archiveEffects}>
                    <li>
                      {(() => {
                        const students = dashboardAnalytics?.byCourse?.instructor?.[courseDialog.course.id]?.students;
                        return typeof students === 'number'
                          ? `${students} ${students === 1 ? 'student keeps' : 'students keep'} their badges and can still see them.`
                          : 'Students keep their badges and can still see them.';
                      })()}
                    </li>
                    <li>Lessons, checkpoints, and assessments close. Nothing in the course can be changed.</li>
                    <li>Join codes stop working and feedback reminders stop.</li>
                    <li>The roster, grades, and export stay available to you.</li>
                  </ul>
                ) : null}

                {courseDialogError ? <p className={styles.dupError}>{courseDialogError}</p> : null}

                <div className={styles.modalFooter}>
                  <button
                    type="button"
                    className={styles.modalSecondaryButton}
                    onClick={closeCourseDialog}
                    disabled={courseDialogBusy !== null}
                  >
                    Cancel
                  </button>
                  {courseDialog.mode === 'delete' ? (
                    <button
                      type="button"
                      className={styles.modalDangerButton}
                      onClick={() => void deleteCourse()}
                      disabled={courseDialogBusy !== null}
                    >
                      {courseDialogBusy === 'delete' ? 'Deleting…' : 'Delete course'}
                    </button>
                  ) : (
                    <>
                      {canCreateCourse ? (
                        <button
                          type="button"
                          className={styles.modalSecondaryButton}
                          onClick={() => void archiveCourse(true)}
                          disabled={courseDialogBusy !== null}
                        >
                          {courseDialogBusy === 'archiveDuplicate'
                            ? 'Archiving…'
                            : 'Archive and duplicate for a new term'}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={styles.modalPrimaryButton}
                        onClick={() => void archiveCourse(false)}
                        disabled={courseDialogBusy !== null}
                      >
                        {courseDialogBusy === 'archive' ? 'Archiving…' : 'Archive course'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          ) : null}
          {isDuplicateOpen ? (
            <div className={styles.surveyOverlay} role="dialog" aria-modal="true" aria-label="Duplicate course">
              <div className={styles.dupModal}>
                <div className={styles.modalHeader}>
                  <div className={styles.modalHeadingGroup}>
                    <span className={styles.modalIcon} aria-hidden="true">
                      <Icon icon="lucide:copy" />
                    </span>
                    <div>
                      <h2 className={styles.dupHeader}>Duplicate a course</h2>
                      <p className={styles.dupSubhead}>
                        Copy lessons and badges into a new course. Students and progress stay with the original.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={styles.modalCloseButton}
                    aria-label="Close duplicate course modal"
                    onClick={() => setIsDuplicateOpen(false)}
                    disabled={duplicatingId !== null}
                  >
                    <Icon icon="lucide:x" aria-hidden="true" />
                  </button>
                </div>

                {duplicateError ? <p className={styles.dupError}>{duplicateError}</p> : null}

                <div className={styles.dupList}>
                  {allCreatedCourses.length === 0 ? (
                    <p className={styles.dupSubhead}>You haven&apos;t created any courses to duplicate yet.</p>
                  ) : (
                    allCreatedCourses.map((course) => (
                      <div key={course.id} className={styles.dupItem}>
                        <span className={styles.dupItemIdentity}>
                          <span className={styles.dupItemIcon} aria-hidden="true">
                            <Icon icon="lucide:book-open" />
                          </span>
                          <span className={styles.dupItemTitle}>
                            {course.title}
                            {course.archivedAt ? <span className={styles.dupItemArchived}> · Archived</span> : null}
                          </span>
                        </span>
                        <button
                          type="button"
                          className={styles.dupItemButton}
                          disabled={duplicatingId !== null}
                          onClick={() => handleDuplicateCourse(course.id)}
                        >
                          <Icon
                            icon={duplicatingId === course.id ? 'lucide:loader-circle' : 'lucide:copy'}
                            aria-hidden="true"
                          />
                          {duplicatingId === course.id ? 'Duplicating…' : 'Duplicate'}
                        </button>
                      </div>
                    ))
                  )}
                </div>

                <div className={styles.modalFooter}>
                  <button
                    type="button"
                    className={styles.modalSecondaryButton}
                    onClick={() => setIsDuplicateOpen(false)}
                    disabled={duplicatingId !== null}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {isJoinModalOpen ? (
            <div className={styles.surveyOverlay} role="dialog" aria-modal="true" aria-labelledby="join-modal-title">
              <div className={styles.joinModal}>
                <div className={styles.modalHeader}>
                  <div className={styles.modalHeadingGroup}>
                    <span className={styles.modalIcon} aria-hidden="true">
                      <Icon icon={joinMode === 'checker' ? 'lucide:shield-check' : 'lucide:log-in'} />
                    </span>
                    <div>
                      <h2 id="join-modal-title" className={styles.joinModalTitle}>
                        {joinMode === 'checker' ? 'Join as a checker' : 'Join a course'}
                      </h2>
                      <p className={styles.joinModalHint}>
                        {joinMode === 'checker'
                          ? 'Enter the checker code your instructor shared. Your request will be sent for approval.'
                          : 'Enter the course code your instructor shared to enroll as a student.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={styles.modalCloseButton}
                    aria-label="Close join course modal"
                    disabled={isJoiningCourse}
                    onClick={closeJoinModal}
                  >
                    <Icon icon="lucide:x" aria-hidden="true" />
                  </button>
                </div>
                <div className={styles.joinControls}>
                  <label className={styles.joinLabel} htmlFor="join-course-code">
                    {joinMode === 'checker' ? 'Checker code' : 'Course code'}
                  </label>
                  <div className={styles.joinInputShell}>
                    <Icon icon="lucide:key-round" aria-hidden="true" />
                    <input
                      id="join-course-code"
                      type="text"
                      className={styles.joinInput}
                      value={joinCode}
                      onChange={(event) => setJoinCode(event.target.value)}
                      placeholder={joinMode === 'checker' ? 'Enter checker code' : 'Enter course code'}
                      aria-label={joinMode === 'checker' ? 'Checker code' : 'Course code'}
                      disabled={isJoiningCourse}
                      autoFocus
                    />
                  </div>
                </div>
                {joinError ? <p className={styles.joinError}>{joinError}</p> : null}
                {joinStatus ? <p className={styles.joinStatus}>{joinStatus}</p> : null}
                <div className={styles.modalFooter}>
                  <button
                    type="button"
                    className={styles.modalSecondaryButton}
                    disabled={isJoiningCourse}
                    onClick={closeJoinModal}
                  >
                    {joinStatus ? 'Done' : 'Cancel'}
                  </button>
                  {!joinStatus ? (
                    <button
                      type="button"
                      className={styles.modalPrimaryButton}
                      onClick={handleJoinCourse}
                      disabled={isJoiningCourse}
                    >
                      <Icon icon={isJoiningCourse ? 'lucide:loader-circle' : 'lucide:log-in'} aria-hidden="true" />
                      {isJoiningCourse ? 'Joining…' : 'Join course'}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}

          {showAssessmentAccessModal ? (
            <div className={styles.surveyOverlay} role="dialog" aria-modal="true" aria-label="Assessment access">
              <div className={styles.accessModal}>
                <h2 className={styles.accessTitle}>Assessment unavailable</h2>
                <p className={styles.accessText}>
                  {assessmentAccessMessage ||
                    'You are not authorized to assess this badge, or the badge is not ready for assessment yet.'}
                </p>
                <BackButton inline label="Back to home" onClick={closeAssessmentAccessModal} />
              </div>
            </div>
          ) : null}

          {activeSurvey ? (
            <SurveyModal
              title="Tell us about your experience."
              question={activeSurvey.question}
              options={surveyFaceOptions()}
              value={surveyRating}
              onChange={setSurveyRating}
              onSubmit={handleSubmitSurvey}
              onClose={closeSurveyModal}
              isSubmitting={isSubmittingSurvey}
              error={surveyError}
              errorAfterOptions
              classNames={{
                overlay: styles.surveyOverlay,
                modal: styles.surveyModal,
                close: styles.surveyClose,
                title: styles.surveyTitle,
                question: styles.surveyQuestion,
                error: styles.surveyError,
                options: styles.surveyFaces,
                option: styles.surveyFace,
                selectedOption: styles.surveyFaceSelected,
                optionImage: styles.surveyFaceImage,
                selectedOptionImage: styles.surveyFaceImageSelected,
                submit: styles.surveySubmit,
              }}
            />
          ) : null}
        </>
      }
    >
      <PageHeading title="Dashboard" subtitle="Manage the courses you teach, take, and review." />

      {readyBadgeAlerts.length > 0 ? (
        <div className={styles.topRow}>
          <div className={styles.alertWrapper}>
            <button type="button" className={styles.alert} data-active="true" onClick={() => handleStartSurvey()}>
              <span className={styles.alertIcon} aria-hidden="true">
                !
              </span>
              <span className={styles.alertText}>
                {readyBadgeAlerts.length === 1
                  ? `Review feedback for ${readyBadgeAlerts[0]?.badgeName ?? 'your badge'} to finalize it.`
                  : `You have ${readyBadgeAlerts.length} badges ready to finalize. Review them to finish.`}
              </span>
            </button>
          </div>
        </div>
      ) : null}

      <section className={styles.courseWorkspace} aria-label="Courses by permission">
        <div className={styles.courseTabs} role="tablist" aria-label="Course permissions">
          {(
            [
              { id: 'enrolled', label: 'Student', icon: 'lucide:user-round', count: enrolledCourseCards.length },
              { id: 'checker', label: 'Checker', icon: 'lucide:shield-check', count: checkerEnrollments.length },
              { id: 'instructor', label: 'Instructor', icon: 'lucide:graduation-cap', count: createdCourses.length },
              { id: 'archived', label: 'Archived', icon: 'lucide:archive', count: archivedCount },
            ] as const
          )
            .filter((tab) => tab.id !== 'archived' || archivedCount > 0)
            .map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`course-tab-${tab.id}`}
                aria-selected={courseTab === tab.id}
                aria-controls={`course-panel-${tab.id}`}
                className={`${styles.courseTab} ${courseTab === tab.id ? styles.courseTabActive : ''}`}
                onClick={() => selectCourseTab(tab.id)}
              >
                <Icon icon={tab.icon} className={styles.courseTabIcon} aria-hidden="true" />
                <span>{tab.label}</span>
                <span className={styles.courseTabCount}>{isLoadingRoles ? '—' : tab.count}</span>
              </button>
            ))}
        </div>

        <div
          className={styles.coursePanel}
          role="tabpanel"
          id={`course-panel-${courseTab}`}
          aria-labelledby={`course-tab-${courseTab}`}
        >
          <div className={styles.coursePanelHeader}>
            <div>
              <h2 className={styles.coursePanelTitle}>
                {courseTab === 'instructor'
                  ? 'Courses you teach'
                  : courseTab === 'enrolled'
                    ? 'Courses you take'
                    : courseTab === 'archived'
                      ? 'Archived courses'
                      : 'Courses you review'}
              </h2>
              <p className={styles.coursePanelDescription}>
                {courseTab === 'instructor'
                  ? 'Create, organize, and manage your course content.'
                  : courseTab === 'enrolled'
                    ? 'Continue learning in courses where you are enrolled.'
                    : courseTab === 'archived'
                      ? 'Past courses are read-only. Students keep the badges they earned.'
                      : 'Open courses where you support assessment and feedback.'}
              </p>
            </div>

            <div className={styles.courseActions}>
              {courseTab === 'instructor' ? (
                canCreateCourse ? (
                  <>
                    <Link href="/courses/new" className={styles.primaryCourseAction} data-testid="add-course-card">
                      <Icon icon="lucide:plus" aria-hidden="true" />
                      Create course
                    </Link>
                    <button
                      type="button"
                      className={styles.secondaryCourseAction}
                      onClick={() => {
                        setDuplicateError(null);
                        setIsDuplicateOpen(true);
                      }}
                    >
                      <Icon icon="lucide:copy" aria-hidden="true" />
                      Duplicate
                    </button>
                  </>
                ) : null
              ) : courseTab === 'archived' ? null : (
                <button
                  type="button"
                  className={styles.primaryCourseAction}
                  data-testid={courseTab === 'enrolled' ? 'join-course-card' : undefined}
                  onClick={() => openJoinModal(courseTab === 'checker' ? 'checker' : 'student')}
                >
                  <Icon icon="lucide:log-in" aria-hidden="true" />
                  Join course
                </button>
              )}
            </div>
          </div>

          {!isLoadingDashboardAnalytics && dashboardAnalyticsError ? (
            <p className={styles.analyticsError}>
              Action items could not be loaded. Your course list is still available.
            </p>
          ) : null}
          {courseActionError ? (
            <p className={styles.analyticsError} role="alert">
              {courseActionError}
            </p>
          ) : null}

          {courseTab === 'instructor' ? (
            <>
              <div className={styles.myCoursesGrid} data-testid="created-courses-grid">
                {createdCourses.map((course) => (
                  <CreatedCourseCard
                    key={course.id}
                    course={course}
                    menuItems={instructorMenuItems(course)}
                    metrics={
                      isLoadingDashboardAnalytics
                        ? undefined
                        : [
                            {
                              label: 'Students enrolled',
                              value: dashboardAnalytics?.byCourse?.instructor?.[course.id]?.students ?? 0,
                            },
                            {
                              label: 'Checkers enrolled',
                              value: dashboardAnalytics?.byCourse?.instructor?.[course.id]?.checkers ?? 0,
                            },
                            {
                              label: 'Badges active',
                              value: dashboardAnalytics?.byCourse?.instructor?.[course.id]?.activeBadges ?? 0,
                            },
                            {
                              label: 'Date created',
                              value: formatCourseCreatedDate(course.createdAt),
                              compact: true,
                            },
                          ]
                    }
                  />
                ))}
              </div>
              {isLoadingCreated ? <p className={courseStyles.statusMessage}>Loading instructor courses…</p> : null}
              {!isLoadingCreated && createdError ? <p className={courseStyles.statusMessage}>{createdError}</p> : null}
              {!isLoadingCreated && !createdError && createdCourses.length === 0 ? (
                <div className={styles.courseEmptyState}>
                  <Icon icon="lucide:book-open" aria-hidden="true" />
                  <h3>No instructor courses yet</h3>
                  <p>Create your first course to start building lessons and badges.</p>
                </div>
              ) : null}
            </>
          ) : null}

          {courseTab === 'enrolled' ? (
            isLoadingEnrolled ? (
              <div className={styles.courseEmptyState}>Loading enrolled courses…</div>
            ) : enrolledError ? (
              <div className={styles.courseEmptyState}>{enrolledError}</div>
            ) : enrolledCourseCards.length > 0 ? (
              <>
                <div className={styles.myCoursesGrid}>{enrolledCourseCards.map(renderEnrolledCourseCard)}</div>
                {joinStatus && !isJoinModalOpen ? <p className={styles.joinStatus}>{joinStatus}</p> : null}
              </>
            ) : (
              <div className={styles.courseEmptyState}>
                <Icon icon="lucide:book-open" aria-hidden="true" />
                <h3>No enrolled courses yet</h3>
                <p>Use a course code from your instructor to join a course.</p>
              </div>
            )
          ) : null}

          {courseTab === 'checker' ? (
            <>
              {checkerEnrollments.length > 0 ? (
                <div className={styles.myCoursesGrid} data-testid="checker-courses-grid">
                  {checkerEnrollments.map((enrollment) => (
                    <CreatedCourseCard
                      key={enrollment.id}
                      course={enrollment.course}
                      href={`/courses/${enrollment.course.id}?view=checker`}
                      metrics={
                        isLoadingDashboardAnalytics
                          ? undefined
                          : [
                              {
                                label: 'Assigned sections',
                                value: dashboardAnalytics?.byCourse?.checker?.[enrollment.course.id]?.sections ?? 0,
                              },
                              {
                                label: 'Students to assess',
                                value:
                                  dashboardAnalytics?.byCourse?.checker?.[enrollment.course.id]?.studentsToAssess ?? 0,
                              },
                              {
                                label: 'Badges active',
                                value: dashboardAnalytics?.byCourse?.checker?.[enrollment.course.id]?.activeBadges ?? 0,
                              },
                            ]
                      }
                    />
                  ))}
                </div>
              ) : null}
              {isLoadingCheckerCourses ? <p className={courseStyles.statusMessage}>Loading checker courses…</p> : null}
              {!isLoadingCheckerCourses && checkerCoursesError ? (
                <p className={courseStyles.statusMessage}>{checkerCoursesError}</p>
              ) : null}
              {!isLoadingCheckerCourses && !checkerCoursesError && checkerEnrollments.length === 0 ? (
                <div className={styles.courseEmptyState}>
                  <Icon icon="lucide:shield-check" aria-hidden="true" />
                  <h3>No checker courses yet</h3>
                  <p>Join with a checker code to request access to a course.</p>
                </div>
              ) : null}
            </>
          ) : null}

          {courseTab === 'archived' ? (
            <div className={styles.archivedGroups}>
              {archivedCreatedCourses.length > 0 ? (
                <section aria-labelledby="archived-teaching-heading">
                  <h3 id="archived-teaching-heading" className={styles.archivedGroupTitle}>
                    As instructor
                  </h3>
                  <div className={styles.myCoursesGrid} data-testid="archived-created-courses-grid">
                    {archivedCreatedCourses.map((course) => (
                      <CreatedCourseCard key={course.id} course={course} menuItems={instructorMenuItems(course)} />
                    ))}
                  </div>
                </section>
              ) : null}
              {archivedCheckerEnrollments.length > 0 ? (
                <section aria-labelledby="archived-checking-heading">
                  <h3 id="archived-checking-heading" className={styles.archivedGroupTitle}>
                    As checker
                  </h3>
                  <div className={styles.myCoursesGrid}>
                    {archivedCheckerEnrollments.map((enrollment) => (
                      <CreatedCourseCard
                        key={enrollment.id}
                        course={enrollment.course}
                        href={`/courses/${enrollment.course.id}?view=checker`}
                      />
                    ))}
                  </div>
                </section>
              ) : null}
              {archivedEnrolledCourseCards.length > 0 ? (
                <section aria-labelledby="archived-taking-heading">
                  <h3 id="archived-taking-heading" className={styles.archivedGroupTitle}>
                    As student
                  </h3>
                  <div className={styles.myCoursesGrid}>
                    {archivedEnrolledCourseCards.map(renderEnrolledCourseCard)}
                  </div>
                </section>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>
    </PageShell>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <HomeContent />
    </Suspense>
  );
}
