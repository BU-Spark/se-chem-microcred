'use client';

import { Suspense, useCallback, useEffect, useId, useMemo, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useUser } from '@clerk/nextjs';
import { useSignOut } from '@/app/hooks/useSignOut';
import Sidebar, { SIDEBAR_NAV } from '@/app/components/Navigation/Sidebar';
import PageHeading from '@/app/components/PageHeading/PageHeading';
import BackButton from '@/app/components/BackButton/BackButton';
import SurveyModal from '@/app/components/SurveyModal/SurveyModal';
import AssessmentCodeModal from '@/app/components/AssessmentCodeModal/AssessmentCodeModal';
import { surveyFaceOptions } from '@/app/components/SurveyModal/faces';
import { useStudentData, useRefreshAllStudentData, type BadgeRecord, type LessonRecord } from '../hooks/useStudentData';
import { describeBadgeStatus } from '@/lib/badgeStatusLabels';
import { formatBadgeNameList } from '@/lib/badgeRelations';
import { classifyBadgeProgress, type BadgeProgressInput, type ProgressBucket } from '@/lib/badgeBuckets';
import BadgeImage from '@/app/components/BadgeImage/BadgeImage';
import styles from './page.module.css';

const CARD_REVIEW_HINT = 'Click into the badge to go to the review page to review extra materials.';

// Issue #135: an "i" button whose small popup explains that the card opens the
// review page. Opens on hover, keyboard focus and tap; Escape closes it. It is a
// button, not a link, so tapping it on touch screens shows the hint instead of
// navigating away.
function CardInfoPopover({ lessonTitle }: { lessonTitle: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const popoverId = useId();

  return (
    <span className={styles.cardInfo} onMouseEnter={() => setIsOpen(true)} onMouseLeave={() => setIsOpen(false)}>
      <button
        type="button"
        className={styles.cardInfoButton}
        aria-label={`About reviewing ${lessonTitle}`}
        aria-describedby={popoverId}
        aria-expanded={isOpen}
        onClick={() => setIsOpen((current) => !current)}
        onFocus={() => setIsOpen(true)}
        onBlur={() => setIsOpen(false)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') setIsOpen(false);
        }}
      >
        i
      </button>
      <span
        id={popoverId}
        role="tooltip"
        className={`${styles.cardInfoPopover} ${isOpen ? styles.cardInfoPopoverOpen : ''}`.trim()}
      >
        <strong className={styles.cardInfoPopoverTitle}>Review &amp; extra materials</strong>
        {CARD_REVIEW_HINT}
      </span>
    </span>
  );
}

interface LessonCard {
  id: string;
  title: string;
  status: string;
  meta: string;
  actionLabel: string;
  variant?: 'start' | 'continue' | 'completed' | 'locked';
  image?: string;
  href?: string;
  section: ProgressBucket;
  waivedNote?: string;
  // Names the badges still needed when a prerequisite locks this one.
  lockedNote?: string;
  // Names the badge whose completion earned this one (SATISFIES).
  earnedNote?: string;
  // Set when the badge is assessable now: the card shows the QR code instead of linking out.
  assessmentBadge?: { id: string; name: string };
  reviewHref?: string;
}

function badgeStateForLesson(record: LessonRecord, badgesById?: Map<string, BadgeRecord>) {
  const badge = record.badgeRequirements
    ?.map((requirement) => badgesById?.get(requirement.badgeId))
    .find((candidate): candidate is BadgeRecord => Boolean(candidate));

  const input: BadgeProgressInput = {
    status: badge?.status ?? 'NOT_STARTED',
    availableOn: record.availableOn,
    closesOn: record.dueDate,
    neverCloses: null,
    hasActivity: record.status !== 'NOT_STARTED',
  };

  return { badge, input };
}

function resolveLessonSection(record: LessonRecord, badgesById?: Map<string, BadgeRecord>): ProgressBucket {
  return classifyBadgeProgress(badgeStateForLesson(record, badgesById).input);
}

function describeLessonState(record: LessonRecord, badgesById?: Map<string, BadgeRecord>) {
  const { badge } = badgeStateForLesson(record, badgesById);

  const describeLessonOnly = () => {
    if (record.status === 'COMPLETED') return 'Completed';
    // A waived QEV is why the lesson is unfinished, so name that instead of the lesson state (issue #273).
    if (badge?.qevWaivedAt) return 'Waived';
    if (record.status === 'IN_PROGRESS') return 'Video lesson in progress';
    return 'Lesson not started';
  };

  if (!badge || badge.status === 'NOT_STARTED') return describeLessonOnly();

  if (badge.status === 'LEARNING' && record.status !== 'COMPLETED') return describeLessonOnly();

  return describeBadgeStatus(badge.status);
}

const DEFAULT_LESSON_IMAGE = 'https://dummyimage.com/320x200/EBF2FF/1F5FAB&text=ChemSkills';

function formatDueDate(dueDate: string | null) {
  if (!dueDate) {
    return null;
  }
  const date = new Date(dueDate);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * Robust YouTube ID extractor:
 * - https://www.youtube.com/watch?v=ID
 * - https://youtu.be/ID
 * - https://www.youtube.com/embed/ID
 * - with extra query params / playlists
 */
function extractYouTubeId(url?: string | null) {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  try {
    const u = new URL(trimmed);

    // youtu.be/<id>
    if (u.hostname.includes('youtu.be')) {
      const pathId = u.pathname.replace('/', '').trim();
      if (pathId.length === 11) return pathId;
    }

    // ?v=<id>
    const v = u.searchParams.get('v');
    if (v && v.length === 11) return v;

    // /embed/<id>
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

/**
 * Decide which image to show for a lesson.
 * Priority:
 * 1. YouTube thumbnail derived from lesson/segment videoUrl
 * 2. record.thumbnailUrl
 * 3. first segment thumbnailUrl
 * 4. dummy fallback
 */
function resolveLessonImage(record: LessonRecord) {
  const clean = (u?: string | null) => {
    if (!u) return null;
    const trimmed = u.trim();
    if (!trimmed) return null;
    // normalize accidentally stored "/public/assets/..." paths to "/assets/..."
    if (trimmed.startsWith('/public/')) return trimmed.replace(/^\/public/, '');
    return trimmed;
  };

  // First try YouTube thumbnails from any video URLs
  const candidateUrls: (string | null | undefined)[] = [];
  if ('videoUrl' in record) {
    const maybeVideo = (record as Partial<{ videoUrl: string | null }>).videoUrl;
    if (maybeVideo) candidateUrls.push(maybeVideo);
  }

  if (record.segments && Array.isArray(record.segments)) {
    for (const seg of record.segments) {
      candidateUrls.push(seg?.videoUrl);
    }
  }

  // Badge videos live on the requirement summary, not the segment (see bug #14),
  // so include them or badge-only lessons fall through to the ChemSkills dummy.
  if (Array.isArray(record.badgeRequirements)) {
    for (const req of record.badgeRequirements) {
      candidateUrls.push(req?.youtubeUrl);
    }
  }

  for (const url of candidateUrls) {
    const id = extractYouTubeId(url);
    if (id) {
      return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
    }
  }

  const fromRecordThumb = clean(record.thumbnailUrl);
  if (fromRecordThumb) return fromRecordThumb;

  const primarySegment = record.segments?.[0];
  const fromSegmentThumb = clean(primarySegment?.thumbnailUrl);
  if (fromSegmentThumb) return fromSegmentThumb;

  // 最后兜底 dummy
  return DEFAULT_LESSON_IMAGE;
}

function lessonRecordToCard(
  record: LessonRecord,
  startedBadgeSlugs?: Set<string>,
  waivedBadgeNamesById?: Map<string, string>,
  badgesById?: Map<string, BadgeRecord>
): LessonCard {
  const due = formatDueDate(record.dueDate);
  const metaParts: string[] = [];
  if (due) {
    metaParts.push(`Due: ${due}`);
  }
  if (record.estimatedMinutes) {
    metaParts.push(`${record.estimatedMinutes} min`);
  }

  const statusLabel = describeLessonState(record, badgesById);

  const { badge } = badgeStateForLesson(record, badgesById);
  const isWaived = Boolean(badge?.qevWaivedAt);
  // An attempt has been recorded once the badge leaves the pre-assessment states.
  const hasBeenAssessed =
    badge?.latestAttemptPassed != null || ['IN_REVIEW', 'COMPLETED', 'LOCKED'].includes(badge?.status ?? '');
  // A passed — or waived — QEV leaves the badge assessable, so the card shows the code
  // rather than sending the student back to the feedback page or the video.
  const canShowAssessmentCode =
    (record.status === 'COMPLETED' || isWaived) &&
    badge?.status === 'READY_FOR_ASSESSMENT' &&
    !(badge.cooldownUntil && new Date(badge.cooldownUntil).getTime() > Date.now());
  // Sending the student back to the video only makes sense before the badge is settled
  // and while the QEV is still theirs to finish (issue #273).
  const canResumeLesson = record.status !== 'COMPLETED' && !isWaived && !hasBeenAssessed;

  const actionLabel = canShowAssessmentCode
    ? 'Show Code'
    : !canResumeLesson
      ? 'Review'
      : record.status === 'IN_PROGRESS'
        ? 'Continue'
        : 'Start';

  const variant: LessonCard['variant'] =
    record.status === 'COMPLETED' ? 'completed' : record.status === 'IN_PROGRESS' ? 'continue' : 'start';

  const section = resolveLessonSection(record, badgesById);
  const lockedBy = record.lockedBy ?? [];
  if (lockedBy.length > 0) {
    // Locked behind a prerequisite: nothing to open yet. The lesson routes refuse
    // a start too, so this card only explains why.
    return {
      id: record.id,
      title: record.title,
      status: 'Locked',
      meta: metaParts.join(' • ') || 'No due date',
      actionLabel: 'Locked',
      variant: 'locked',
      image: resolveLessonImage(record),
      section,
      lockedNote: `Requires ${formatBadgeNameList(lockedBy.map((badge) => badge.name))}`,
    };
  }

  if (badge?.status === 'COMPLETED' && badge.satisfiedBy) {
    // Earned through another badge: there is no attempt of its own to review, so
    // the card just records how it was earned.
    return {
      id: record.id,
      title: record.title,
      status: describeBadgeStatus('COMPLETED'),
      meta: metaParts.join(' • ') || 'No due date',
      actionLabel: 'Earned',
      variant: 'completed',
      image: resolveLessonImage(record),
      section,
      earnedNote: `Earned by completing ${badge.satisfiedBy.name}.`,
    };
  }

  const badgeSlug = record.badgeRequirements?.[0]?.badgeSlug ?? null;
  const badgeStarted = badgeSlug ? (startedBadgeSlugs?.has(badgeSlug) ?? false) : false;
  const href =
    !canResumeLesson && badgeSlug && badgeStarted
      ? `/badges/${encodeURIComponent(badgeSlug)}/feedback`
      : record.status === 'NOT_STARTED'
        ? `/lessons/${record.slug}`
        : `/lessons/${record.slug}/video`;

  // The waiver lives on the badge, so a lesson card is waived when any of its badges is.
  const waivedBadgeName = record.badgeRequirements
    ?.map((requirement) => waivedBadgeNamesById?.get(requirement.badgeId))
    .find((name): name is string => Boolean(name));

  return {
    id: record.id,
    title: record.title,
    status: statusLabel,
    meta: metaParts.join(' • ') || 'No due date',
    actionLabel,
    variant,
    image: resolveLessonImage(record),
    href: canShowAssessmentCode ? undefined : href,
    section,
    waivedNote: waivedBadgeName ? 'Your instructor has waived your QEV.' : undefined,
    assessmentBadge: canShowAssessmentCode && badge ? { id: badge.id, name: badge.name } : undefined,
    // Not Started cards stay unclickable: with no StudentBadge row the feedback page
    // can't resolve the badge and bounces the student to /badges.
    reviewHref:
      badgeSlug && badgeStarted && section !== 'NOT_STARTED'
        ? `/badges/${encodeURIComponent(badgeSlug)}/feedback`
        : undefined,
  };
}

function HomePageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isLoaded, isSignedIn, user } = useUser();
  const signOut = useSignOut();
  const courseId = searchParams.get('courseId');
  const { data: studentData, isLoading, refresh } = useStudentData(user?.primaryEmailAddress?.emailAddress, courseId);
  const refreshAllStudentData = useRefreshAllStudentData();
  const pathname = usePathname();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [activeSurvey, setActiveSurvey] = useState<{
    promptId: string;
    badgeId: string;
    badgeSlug: string | null;
    badgeName: string | null;
    question: string;
  } | null>(null);
  const [surveyRating, setSurveyRating] = useState(3);
  const [assessmentCodeBadge, setAssessmentCodeBadge] = useState<{ id: string; name: string } | null>(null);

  const [isSubmittingSurvey, setIsSubmittingSurvey] = useState(false);

  const displayName = studentData?.student?.name || user?.fullName || 'Student';
  const courseTitle = studentData?.course?.title ?? '';
  const courseCode = studentData?.course?.code ?? '';
  const courseSection = studentData?.course?.section ?? null;
  const courseDescription = studentData?.course?.description ?? '';
  // Issue #309: an archived course shows the student their badges only; lessons
  // and checkpoint results are no longer shown.
  const courseArchivedAt = studentData?.course?.archivedAt ?? null;
  const courseContacts = studentData?.course?.contacts ?? [];
  // Defence in depth behind the API's course scoping: this dashboard is one course,
  // so a badge earned in another one must never reach the finalize list. A badge with
  // no derivable course (no lesson-backed requirement) is kept — it belongs to no
  // other course either, and dropping it would strand the student.
  const belongsToThisCourse = useCallback(
    (badgeCourseId: string | null | undefined) => !courseId || !badgeCourseId || badgeCourseId === courseId,
    [courseId]
  );

  const pendingSurveyBadges = useMemo(
    () => (studentData?.surveys?.pendingBadge ?? []).filter((entry) => belongsToThisCourse(entry.courseId)),
    [studentData, belongsToThisCourse]
  );
  // Finalization is the pass-path of IN_REVIEW: a passing attempt awaiting the
  // student's acknowledge + rating. Fail-path IN_REVIEW badges are handled on the
  // feedback page, not here.
  const readyForFinalization = useMemo(
    () =>
      (studentData?.badges?.inReview ?? []).filter(
        (badge) => badge.latestAttemptPassed === true && belongsToThisCourse(badge.courseId)
      ),
    [studentData, belongsToThisCourse]
  );

  // Merge both "ready" sources so neither hides the other, deduping by badgeId.
  // Pending survey entries win — they carry the real promptId/question.
  const readyBadgeAlerts = useMemo(() => {
    const merged = [...pendingSurveyBadges];
    const seen = new Set(pendingSurveyBadges.map((entry) => entry.badgeId));

    for (const badge of readyForFinalization) {
      if (seen.has(badge.id)) {
        continue;
      }
      seen.add(badge.id);
      merged.push({
        promptId: `auto-${badge.id}`,
        badgeId: badge.id,
        courseId: badge.courseId,
        badgeSlug: badge.slug,
        badgeName: badge.name,
        question: `Complete the final survey for ${badge.name}`,
      });
    }

    return merged;
  }, [pendingSurveyBadges, readyForFinalization]);

  useEffect(() => {
    const slug = searchParams.get('surveyBadge');
    if (!slug) {
      return;
    }
    const match = pendingSurveyBadges.find((entry) => entry.badgeSlug === slug) ?? pendingSurveyBadges[0] ?? null;
    if (match) {
      setActiveSurvey(match);
      setSurveyRating(3);
    }
  }, [pendingSurveyBadges, searchParams]);

  useEffect(() => {
    if (pendingSurveyBadges.length === 0) {
      setActiveSurvey(null);
    }
  }, [pendingSurveyBadges]);

  // Slugs of every badge the student has started. A completed lesson's "Review" routes
  // to the badge feedback page — that page is where the review material lives, whether
  // or not an assessment has happened yet — so this deliberately does NOT filter on
  // badge status or attempt history. Status would be the wrong signal regardless: a
  // failed badge only sits at IN_REVIEW until the student acknowledges the feedback,
  // then drops to READY_FOR_ASSESSMENT or LOCKED, and the state-machine backfill landed
  // every pre-existing failed badge at READY_FOR_ASSESSMENT.
  //
  // These are the same five buckets the feedback page resolves its badge from, so a
  // slug in this set is guaranteed to render there rather than bounce to /badges. A
  // badge with no StudentBadge row (NOT_STARTED) is excluded for exactly that reason.
  const startedBadgeSlugs = useMemo(() => {
    const slugs = new Set<string>();
    const badges = studentData?.badges;
    if (badges) {
      const started = [
        ...(badges.completed ?? []),
        ...(badges.inReview ?? []),
        ...(badges.locked ?? []),
        ...(badges.readyForAssessment ?? []),
        ...(badges.learning ?? []),
      ];
      for (const badge of started) {
        if (badge.slug) slugs.add(badge.slug);
      }
    }
    return slugs;
  }, [studentData]);

  // Badges whose QEV requirement an instructor waived, so the lesson cards backing
  // them can say why they became assessable while still unfinished.
  const waivedBadgeNamesById = useMemo(() => {
    const names = new Map<string, string>();
    const badges = studentData?.badges;
    if (badges) {
      const all = [
        ...(badges.completed ?? []),
        ...(badges.inReview ?? []),
        ...(badges.locked ?? []),
        ...(badges.readyForAssessment ?? []),
        ...(badges.learning ?? []),
      ];
      for (const badge of all) {
        if (badge.qevWaivedAt) {
          names.set(badge.id, badge.name);
        }
      }
    }
    return names;
  }, [studentData]);

  // Issue #309: every badge the student has in this course, earned first.
  const archivedCourseBadges = useMemo(() => {
    const badges = studentData?.badges;
    if (!badges) return [];
    const ordered = [
      ...(badges.completed ?? []),
      ...(badges.inReview ?? []),
      ...(badges.readyForAssessment ?? []),
      ...(badges.learning ?? []),
      ...(badges.locked ?? []),
      ...(badges.notStarted ?? []),
    ];
    const seen = new Set<string>();
    return ordered.filter((badge) => (seen.has(badge.id) ? false : (seen.add(badge.id), true)));
  }, [studentData]);

  const badgesById = useMemo(() => {
    const result = new Map<string, BadgeRecord>();
    const badges = studentData?.badges;
    if (!badges) return result;

    const allBadges = [
      ...(badges.completed ?? []),
      ...(badges.inReview ?? []),
      ...(badges.locked ?? []),
      ...(badges.readyForAssessment ?? []),
      ...(badges.learning ?? []),
      ...(badges.notStarted ?? []),
    ];
    for (const badge of allBadges) result.set(badge.id, badge);
    return result;
  }, [studentData]);

  const { notStartedLessons, continueLessons, completedLessons } = useMemo(() => {
    const cards = [
      ...(studentData?.lessons.upNext ?? []),
      ...(studentData?.lessons.inProgress ?? []),
      ...(studentData?.lessons.completed ?? []),
    ].map((record) => lessonRecordToCard(record, startedBadgeSlugs, waivedBadgeNamesById, badgesById));

    return {
      notStartedLessons: cards.filter((card) => card.section === 'NOT_STARTED'),
      continueLessons: cards.filter((card) => card.section === 'IN_PROGRESS'),
      completedLessons: cards.filter((card) => card.section === 'COMPLETED'),
    };
  }, [badgesById, startedBadgeSlugs, studentData, waivedBadgeNamesById]);

  // Where sign-in should bring the user back to: this course's dashboard.
  const signInHere = useMemo(() => {
    const query = searchParams.toString();
    const returnTo = query ? `${pathname}?${query}` : pathname;
    return `/sign-in?redirect_url=${encodeURIComponent(returnTo)}`;
  }, [pathname, searchParams]);

  useEffect(() => {
    if (isLoaded && !isSignedIn && !isSigningOut) {
      router.replace(signInHere);
    }
  }, [isLoaded, isSignedIn, isSigningOut, router, signInHere]);

  // Students reach this page from course emails. The student API resolves the
  // signed-in account through ensureCurrentUser and returns no course when that
  // account isn't enrolled as a student in ?courseId. In that case the wrong
  // account is signed in: sign it out and send them to sign in again, returning
  // here afterwards.
  useEffect(() => {
    if (!courseId || !isSignedIn || isLoading || !studentData || studentData.course || isSigningOut) {
      return;
    }
    setIsSigningOut(true);
    signOut()
      .then(() => router.replace(signInHere))
      .catch((error) => {
        console.error('Failed to sign out a user who is not in this course', error);
        setIsSigningOut(false);
      });
  }, [courseId, isSignedIn, isLoading, studentData, isSigningOut, signOut, router, signInHere]);

  const handleSignOut = async () => {
    if (isSigningOut) {
      return;
    }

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
    const params = new URLSearchParams(searchParams.toString());
    params.delete('surveyBadge');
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
      if (!surveyTarget) {
        return;
      }

      router.push(
        surveyTarget.badgeSlug ? `/badges/${encodeURIComponent(surveyTarget.badgeSlug)}/feedback` : '/badges'
      );
    },
    [readyBadgeAlerts, router]
  );

  const handleSubmitSurvey = useCallback(async () => {
    // Belt and braces with the disabled button: a keyboard activation can still
    // land before React re-renders with the disabled attribute.
    if (!activeSurvey || !studentData?.student.email || isSubmittingSurvey) {
      return;
    }

    setIsSubmittingSurvey(true);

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
        throw new Error('Failed to submit survey');
      }

      await refresh();
      // Rating a badge finalizes it to COMPLETED, which the badge feedback tab
      // reads from its own cache entry. Invalidate those too.
      refreshAllStudentData();
      closeSurveyModal();
    } catch (error) {
      console.error('Failed to submit survey', error);
    } finally {
      // Reset on the failure path too, so a student whose submit genuinely failed
      // is not left with a permanently dead button.
      setIsSubmittingSurvey(false);
    }
  }, [activeSurvey, surveyRating, studentData, refresh, refreshAllStudentData, closeSurveyModal, isSubmittingSurvey]);

  if (!isLoaded || !isSignedIn) {
    return null;
  }

  const renderCard = (lesson: LessonCard) => {
    const buttonClass =
      lesson.variant === 'continue' ? `${styles.cardButton} ${styles.secondaryAction}` : styles.cardButton;
    const isLocked = lesson.variant === 'locked';

    const imageSrc = lesson.image ?? DEFAULT_LESSON_IMAGE;
    const isYouTubeThumb = imageSrc.includes('ytimg.com') || imageSrc.includes('youtube.com');

    // Carry the dashboard's courseId into the lesson link so the lesson page
    // resolves data for THIS course; without it the student API falls back to
    // the student's first enrollment and can't find the lesson.
    const lessonHref =
      lesson.href && courseId ? `${lesson.href}?courseId=${encodeURIComponent(courseId)}` : lesson.href;
    // The feedback page also loads per-course student data, so it needs the courseId
    // too or it can't find the badge and bounces to /badges.
    const reviewHref =
      lesson.reviewHref && courseId
        ? `${lesson.reviewHref}?courseId=${encodeURIComponent(courseId)}`
        : lesson.reviewHref;

    return (
      <div
        key={lesson.id}
        className={`${styles.card} ${reviewHref ? styles.cardClickable : ''} ${isLocked ? styles.cardLocked : ''}`.trim()}
      >
        <div className={styles.cardMedia}>
          {isYouTubeThumb ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={imageSrc} alt="Lesson preview" width={320} height={200} className={styles.cardMediaImage} />
          ) : (
            <Image src={imageSrc} alt="Lesson preview" width={320} height={200} className={styles.cardMediaImage} />
          )}
        </div>

        <div className={styles.cardTextBlock}>
          {/* Stretched link: its ::after covers the card, so the whole card opens the
              feedback page while the action button (stacked above) keeps its own job. */}
          {reviewHref ? (
            <Link href={reviewHref} className={`${styles.cardTitle} ${styles.cardReviewLink}`}>
              {lesson.title}
            </Link>
          ) : (
            <div className={styles.cardTitle}>{lesson.title}</div>
          )}
          <div className={styles.cardStatus}>{lesson.status}</div>
          <div className={styles.cardMeta}>{lesson.meta}</div>
          {lesson.waivedNote ? <p className={styles.cardWaivedNote}>{lesson.waivedNote}</p> : null}
          {lesson.lockedNote ? <p className={styles.cardLockedNote}>{lesson.lockedNote}</p> : null}
          {lesson.earnedNote ? <p className={styles.cardWaivedNote}>{lesson.earnedNote}</p> : null}
        </div>

        {isLocked || lesson.earnedNote ? (
          <button type="button" className={buttonClass} disabled aria-disabled="true">
            {lesson.actionLabel}
          </button>
        ) : lesson.assessmentBadge ? (
          <button
            type="button"
            className={buttonClass}
            onClick={() => setAssessmentCodeBadge(lesson.assessmentBadge ?? null)}
          >
            {lesson.actionLabel}
          </button>
        ) : lessonHref ? (
          <Link href={lessonHref} className={buttonClass}>
            {lesson.actionLabel}
          </Link>
        ) : (
          <button type="button" className={buttonClass}>
            {lesson.actionLabel}
          </button>
        )}

        {/* Issue #135: hint that the card itself opens the review page. */}
        {reviewHref ? <CardInfoPopover lessonTitle={lesson.title} /> : null}
      </div>
    );
  };

  return (
    <div className={`page ${styles.page}`}>
      <Sidebar navItems={SIDEBAR_NAV} displayName={displayName} onSignOut={handleSignOut} isSigningOut={isSigningOut} />

      <main className={`main ${styles.main}`}>
        <header className={styles.topBar}>
          <BackButton inline fallbackHref="/" />
        </header>

        <section
          className={`${styles.hero} ${courseDescription || courseContacts.length > 0 ? styles.heroWithDetails : styles.heroWithoutDetails}`}
        >
          <div className={styles.heroText}>
            {/* The shared page heading, so the course name reads like every other page's title (issue #261). */}
            <PageHeading
              bare
              fitTitle
              eyebrow={`Welcome back, ${displayName}`}
              title={courseTitle || 'Your course'}
              subtitle={
                courseCode || courseSection ? (
                  <>
                    {courseCode ? (
                      <span className={styles.heroMeta}>
                        <span className={styles.heroMetaLabel}>Course Code:</span>
                        <span className={styles.heroMetaValue}>{courseCode}</span>
                      </span>
                    ) : null}
                    {courseCode && courseSection ? <span className={styles.heroMetaSep}>·</span> : null}
                    {courseSection ? <span className={styles.heroMeta}>Section {courseSection}</span> : null}
                  </>
                ) : undefined
              }
            />
          </div>
          {courseDescription || courseContacts.length > 0 ? (
            <div className={styles.heroDetails}>
              <h2 className={styles.heroDetailsTitle}>About this course</h2>
              {courseDescription ? <p className={styles.heroDetailsText}>{courseDescription}</p> : null}
              {courseContacts.length > 0 ? (
                <ul className={styles.heroContacts}>
                  {courseContacts.map((contact) => (
                    <li key={contact.id} className={styles.heroContactItem}>
                      <span className={styles.contactName}>{contact.name}</span>
                      <span className={styles.contactMeta}>{contact.type}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </section>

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

        {courseArchivedAt ? (
          <>
            <div className={styles.archivedBanner} role="status">
              <strong>
                This course was archived on{' '}
                {new Date(courseArchivedAt).toLocaleDateString('en-US', {
                  month: 'long',
                  day: 'numeric',
                  year: 'numeric',
                })}
                .
              </strong>{' '}
              Lessons and assessments are closed. Your badges from this course are below.
            </div>
            <section className={styles.section} aria-labelledby="archived-badges-title">
              <h2 id="archived-badges-title" className={styles.sectionTitle}>
                Your badges
              </h2>
              {archivedCourseBadges.length === 0 ? (
                <div className={styles.emptyState}>This course had no badges for you.</div>
              ) : (
                <ul className={styles.archivedBadgeList}>
                  {archivedCourseBadges.map((badge) => (
                    <li key={badge.id} className={styles.archivedBadgeItem}>
                      <span className={styles.archivedBadgeImage}>
                        <BadgeImage
                          imageUrl={badge.imageUrl}
                          imagePositionX={badge.imagePositionX}
                          imagePositionY={badge.imagePositionY}
                          imageScale={badge.imageScale}
                          videoUrl={badge.youtubeUrl}
                          alt=""
                        />
                      </span>
                      <span className={styles.archivedBadgeName}>{badge.name}</span>
                      <span className={styles.archivedBadgeStatus} data-earned={badge.status === 'COMPLETED'}>
                        {badge.status === 'COMPLETED' ? 'Earned' : describeBadgeStatus(badge.status)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : (
          <>
            <div className={styles.statRow}>
              <div className={styles.statCard}>
                <span className={styles.statNumber}>{notStartedLessons.length}</span>
                <span className={styles.statLabel}>Not started</span>
              </div>
              <div className={styles.statCard}>
                <span className={styles.statNumber}>{continueLessons.length}</span>
                <span className={styles.statLabel}>In progress</span>
              </div>
              <div className={styles.statCard}>
                <span className={styles.statNumber}>{completedLessons.length}</span>
                <span className={styles.statLabel}>Completed</span>
              </div>
            </div>

            <div className={styles.dashboardGrid}>
              <div className={styles.mainColumn}>
                <section className={styles.section}>
                  <h2 className={styles.sectionTitle}>Not started</h2>
                  {isLoading ? (
                    <div className={styles.emptyState}>Loading lessons…</div>
                  ) : notStartedLessons.length === 0 ? (
                    <div className={styles.emptyState}>No lessons ready to start.</div>
                  ) : (
                    <div className={styles.cardGrid}>{notStartedLessons.map(renderCard)}</div>
                  )}
                </section>

                <section className={styles.section}>
                  <h2 className={styles.sectionTitle}>In progress</h2>
                  {isLoading ? (
                    <div className={styles.emptyState}>Loading your progress…</div>
                  ) : continueLessons.length === 0 ? (
                    <div className={styles.emptyState}>There are no in-progress lessons right now.</div>
                  ) : (
                    <div className={styles.cardGrid}>{continueLessons.map(renderCard)}</div>
                  )}
                </section>

                <section className={styles.section}>
                  <h2 className={styles.sectionTitle}>Completed</h2>
                  {isLoading ? (
                    <div className={styles.emptyState}>Loading your progress…</div>
                  ) : completedLessons.length === 0 ? (
                    <div className={styles.emptyState}>You haven&apos;t completed any lessons yet.</div>
                  ) : (
                    <div className={styles.cardGrid}>{completedLessons.map(renderCard)}</div>
                  )}
                </section>
              </div>
            </div>
          </>
        )}
      </main>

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
          classNames={{
            overlay: styles.surveyOverlay,
            modal: styles.surveyModal,
            close: styles.surveyClose,
            title: styles.surveyTitle,
            question: styles.surveyQuestion,
            options: styles.surveyFaces,
            option: styles.surveyFace,
            selectedOption: styles.surveyFaceSelected,
            optionImage: styles.surveyFaceImage,
            selectedOptionImage: styles.surveyFaceImageSelected,
            submit: styles.surveySubmit,
          }}
        />
      ) : null}

      {assessmentCodeBadge ? (
        <AssessmentCodeModal
          badgeId={assessmentCodeBadge.id}
          badgeName={assessmentCodeBadge.name}
          courseId={courseId ?? studentData?.course?.id}
          studentId={studentData?.student?.id}
          onClose={() => setAssessmentCodeBadge(null)}
        />
      ) : null}
    </div>
  );
}

export default function HomePage() {
  return (
    <Suspense fallback={null}>
      <HomePageContent />
    </Suspense>
  );
}
