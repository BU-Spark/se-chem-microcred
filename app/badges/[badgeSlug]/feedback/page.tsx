'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useUser } from '@clerk/nextjs';
import { useSignOut } from '@/app/hooks/useSignOut';
import { useStudentData, useRefreshAllStudentData, type BadgeRecord } from '../../../hooks/useStudentData';
import Sidebar, { SIDEBAR_NAV } from '@/app/components/Navigation/Sidebar';
import SurveyModal from '@/app/components/SurveyModal/SurveyModal';
import AssessmentCodeModal from '@/app/components/AssessmentCodeModal/AssessmentCodeModal';
import { surveyFaceOptions } from '@/app/components/SurveyModal/faces';
import styles from './page.module.css';
import { toTitleCase } from '@/lib/utils';
import { BADGE_STATUS_LABEL } from '@/lib/badgeStatusLabels';
import { formatFileSize, type ResourceDto } from '@/app/badge_creation/lib/resources';

function hostnameOf(url: string | null) {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

function formatDate(iso: string | null) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// Derive the cooldown panel from real data: the last attempt time, the cooldown
// end (now < cooldownUntil == blocked), and a fill fraction across the window.
function describeCooldown({
  cooldownUntil,
  lastCompletedAt,
  now = Date.now(),
}: {
  cooldownUntil: string | null;
  lastCompletedAt: string | null;
  now?: number;
}) {
  const lastLabel = formatDate(lastCompletedAt) ?? 'N/A';
  const until = cooldownUntil ? new Date(cooldownUntil).getTime() : null;
  const active = until !== null && !Number.isNaN(until) && now < until;

  if (!active || until === null) {
    return { active: false, lastLabel, remainingLabel: 'Available now', nextLabel: 'Now', progressPercent: 100 };
  }

  const msRemaining = until - now;
  const dayMs = 24 * 60 * 60 * 1000;
  const daysRemaining = Math.ceil(msRemaining / dayMs);
  const remainingLabel =
    daysRemaining > 1
      ? `${daysRemaining} day${daysRemaining === 1 ? '' : 's'} remaining`
      : `${Math.max(1, Math.ceil(msRemaining / (60 * 60 * 1000)))} hour${msRemaining <= 60 * 60 * 1000 ? '' : 's'} remaining`;

  const start = lastCompletedAt ? new Date(lastCompletedAt).getTime() : null;
  const progressPercent =
    start !== null && !Number.isNaN(start) && until > start
      ? Math.min(100, Math.max(0, Math.round(((now - start) / (until - start)) * 100)))
      : 0;

  return { active: true, lastLabel, remainingLabel, nextLabel: formatDate(cooldownUntil) ?? 'TBD', progressPercent };
}

type FeedbackDetail = {
  badge: {
    id: string;
    slug: string;
    name: string;
    description: string | null;
    status: BadgeRecord['status'];
    score: number | null;
    awardedAt: string | null;
    cooldownUntil: string | null;
    cooldownDays: number;
  };
  rubric: {
    goalId: string;
    goalName: string;
    subgoals: Array<{
      id: string;
      text: string;
      passThreshold: number;
      sortOrder: number;
      tasks: Array<{
        id: string;
        text: string;
        points: number;
        sortOrder: number;
      }>;
    }>;
    // True while the badge is still LEARNING: the API blanks every rubric text.
    isRedacted?: boolean;
  } | null;
  latestAttempt: {
    id: string;
    passed: boolean;
    score: number | null;
    pointsEarned: number | null;
    pointsPossible: number | null;
    feedback: string | null;
    completedAt: string | null;
    checkerName: string | null;
    responses: Array<{
      id: string;
      subgoalText: string;
      taskText: string;
      points: number;
      passed: boolean;
      feedback: string | null;
      isOverride: boolean;
      sortOrder: number;
    }>;
  } | null;
};

export default function BadgeFeedbackPage() {
  const params = useParams<{ badgeSlug: string }>();
  const { isLoaded, isSignedIn, user } = useUser();
  const signOut = useSignOut();
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedCourseId = searchParams.get('courseId')?.trim() || null;
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [feedbackDetail, setFeedbackDetail] = useState<FeedbackDetail | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  // The rubric's position depends on the loaded attempt; hold it back until the
  // feedback request settles so it doesn't render at the bottom and then jump up.
  const [isFeedbackSettled, setIsFeedbackSettled] = useState(false);
  const [reviewedStatus, setReviewedStatus] = useState<BadgeRecord['status'] | null>(null);
  const [reviewedCooldownUntil, setReviewedCooldownUntil] = useState<string | null | undefined>(undefined);
  const [reviewRequestState, setReviewRequestState] = useState<'idle' | 'pending' | 'done' | 'error'>('idle');
  const [hasConfirmedReview, setHasConfirmedReview] = useState(false);
  // Pass-path finalization (0–5 rating survey shown inline on the review page).
  const [isSurveyOpen, setIsSurveyOpen] = useState(false);
  const [surveyRating, setSurveyRating] = useState(3);
  const [finalizeState, setFinalizeState] = useState<'idle' | 'submitting' | 'done' | 'error'>('idle');
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  const [isAssessmentCodeOpen, setIsAssessmentCodeOpen] = useState(false);
  const [resources, setResources] = useState<ResourceDto[]>([]);
  const refreshAllStudentData = useRefreshAllStudentData();
  const { data: studentData } = useStudentData(user?.primaryEmailAddress?.emailAddress, requestedCourseId);

  const allBadges = useMemo<BadgeRecord[]>(() => {
    if (!studentData) {
      return [];
    }
    return [
      ...studentData.badges.learning,
      ...studentData.badges.readyForAssessment,
      ...studentData.badges.inReview,
      ...studentData.badges.locked,
      ...studentData.badges.completed,
    ];
  }, [studentData]);

  const badge = allBadges.find((entry) => entry.slug === params.badgeSlug);
  const content = useMemo(() => {
    if (!badge) return null;
    return {
      title: badge.name,
      feedback: badge.description ?? 'We are still preparing detailed feedback for this badge.',
      lessonSummary:
        'We are preparing detailed review points for this badge. In the meantime, revisit your lesson checkpoints.',
      checkpoints: [] as Array<{ title: string; image: string; subtitle: string; duration: string }>,
    };
  }, [badge]);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !studentData) {
      return;
    }

    if (!allBadges.some((entry) => entry.slug === params.badgeSlug)) {
      router.replace('/badges');
    }
  }, [allBadges, isLoaded, isSignedIn, params.badgeSlug, router, studentData]);

  useEffect(() => {
    if (!badge) {
      setFeedbackDetail(null);
      setFeedbackError(null);
      setIsFeedbackSettled(false);
      setReviewedStatus(null);
      setReviewedCooldownUntil(undefined);
      setReviewRequestState('idle');
      setHasConfirmedReview(false);
      return;
    }

    let isCancelled = false;
    setFeedbackDetail(null);
    setFeedbackError(null);
    setIsFeedbackSettled(false);
    setReviewedStatus(null);
    setReviewedCooldownUntil(undefined);
    setReviewRequestState('idle');
    setHasConfirmedReview(false);

    fetch(`/api/badges/${badge.id}/feedback`)
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        // No StudentBadge row yet (badge not started): nothing assessed, not an error.
        if (response.status === 404) {
          return;
        }
        if (!response.ok) {
          throw new Error(payload.error ?? 'Unable to load badge feedback.');
        }
        if (!isCancelled) {
          setFeedbackDetail(payload as FeedbackDetail);
        }
      })
      .catch((error) => {
        if (!isCancelled) {
          setFeedbackError(error instanceof Error ? error.message : 'Unable to load badge feedback.');
        }
      })
      .finally(() => {
        if (!isCancelled) {
          setIsFeedbackSettled(true);
        }
      });

    return () => {
      isCancelled = true;
    };
  }, [badge]);

  const badgeId = badge?.id ?? null;
  useEffect(() => {
    setResources([]);
    if (!badgeId) return;

    let isCancelled = false;
    fetch(`/api/badges/${encodeURIComponent(badgeId)}/resources`)
      .then(async (response) => {
        if (!response.ok) return;
        const payload = (await response.json().catch(() => ({}))) as { resources?: ResourceDto[] };
        if (!isCancelled) setResources(payload.resources ?? []);
      })
      .catch(() => {
        // Resources are optional extras; the rest of the page still works without them.
      });

    return () => {
      isCancelled = true;
    };
  }, [badgeId]);

  if (!isLoaded || !isSignedIn) {
    return null;
  }

  if (!badge) {
    return null;
  }

  const displayName = studentData?.student.name || user?.fullName || 'Student Demo';

  const handleBackToBadges = () => {
    if (window.history.length > 1) {
      router.back();
      return;
    }

    router.push(requestedCourseId ? `/course_dashboard?courseId=${encodeURIComponent(requestedCourseId)}` : '/badges');
  };

  const handleSignOut = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      await signOut();
      router.replace('/splash');
    } catch (error) {
      console.error('Sign out failed', error);
      setIsSigningOut(false);
    }
  };

  const handleSubmitFinalize = async () => {
    const email = user?.primaryEmailAddress?.emailAddress ?? studentData?.student.email;
    if (!badge || !email || finalizeState === 'submitting') {
      return;
    }

    setFinalizeState('submitting');
    setFinalizeError(null);

    try {
      const response = await fetch(`/api/badges/${badge.id}/survey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, rating: surveyRating }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error ?? 'Unable to finalize this badge.');
      }
      setReviewedStatus('COMPLETED');
      setFinalizeState('done');
      setIsSurveyOpen(false);
      refreshAllStudentData();
    } catch (error) {
      setFinalizeError(error instanceof Error ? error.message : 'Unable to finalize this badge.');
      setFinalizeState('error');
    }
  };

  const handleAcknowledgeReview = async () => {
    if (!badge || !hasConfirmedReview || reviewRequestState === 'pending') {
      return;
    }

    setReviewRequestState('pending');
    setFeedbackError(null);

    try {
      const response = await fetch(`/api/badges/${badge.id}/feedback`, { method: 'POST' });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error ?? 'Unable to mark feedback as reviewed.');
      }
      setReviewedStatus(payload.status as BadgeRecord['status']);
      setReviewedCooldownUntil((payload.cooldownUntil as string | null) ?? null);
      setReviewRequestState('done');
      // Invalidate every student-data key so the dashboard picks up the new status.
      refreshAllStudentData();
    } catch (error) {
      setFeedbackError(error instanceof Error ? error.message : 'Unable to mark feedback as reviewed.');
      setReviewRequestState('error');
    }
  };

  if (!content) {
    return (
      <div className="page">
        <Sidebar
          navItems={SIDEBAR_NAV}
          displayName={displayName}
          onSignOut={handleSignOut}
          isSigningOut={isSigningOut}
        />

        <main className="main">
          <div className={styles.pageContent}>
            <div className={styles.headerRow}>
              <h1 className={styles.title}>{badge.name}</h1>
            </div>

            <div className={styles.badgeCard}>
              <h2>Feedback content not yet available</h2>
              <p>We&apos;re still preparing feedback for this badge. Please check back later.</p>
              <button type="button" className={styles.primaryButton} onClick={handleBackToBadges}>
                Back to badges
              </button>
            </div>
          </div>
        </main>
      </div>
    );
  }

  const lessonSlug = badge.requirements.find((req) => req.lessonSlug)?.lessonSlug;
  const lessonCourseId = badge.courseId ?? studentData?.course?.id ?? requestedCourseId;
  const lessonHref = lessonSlug
    ? lessonCourseId
      ? `/lessons/${lessonSlug}?courseId=${encodeURIComponent(lessonCourseId)}`
      : `/lessons/${lessonSlug}`
    : null;
  const displayedStatus = reviewedStatus ?? feedbackDetail?.badge.status ?? badge.status;
  const latestAttempt = feedbackDetail?.latestAttempt ?? null;
  const rubric = feedbackDetail?.rubric ?? null;
  // Prefer the acknowledge POST's cooldown, then the feedback GET, then student data.
  const cooldownUntil =
    reviewedCooldownUntil !== undefined
      ? reviewedCooldownUntil
      : (feedbackDetail?.badge.cooldownUntil ?? badge.cooldownUntil ?? null);
  const cooldown = describeCooldown({
    cooldownUntil,
    lastCompletedAt: latestAttempt?.completedAt ?? null,
  });
  const responseByKey = new Map(
    latestAttempt?.responses.map((response) => [`${response.subgoalText}::${response.taskText}`, response]) ?? []
  );
  const canFinalize = displayedStatus === 'IN_REVIEW' && latestAttempt?.passed === true;
  // IN_REVIEW attempts stay put until the student confirms they've read the feedback.
  const needsReviewAcknowledgement = displayedStatus === 'IN_REVIEW' && latestAttempt?.passed === false;
  const isConfirmPending = reviewRequestState === 'pending' || finalizeState === 'submitting';

  // The rubric sits last (after review, cooldown, resources) unless the student
  // has an action to take on it — finalizing a pass or confirming a failed
  // attempt's feedback — when it moves up under the status card.
  const showRubricFirst = canFinalize || needsReviewAcknowledgement;
  const rubricSection = (
    <div className={styles.section}>
      <h3>Assessment Rubric</h3>
      {latestAttempt ? (
        <div className={styles.assessmentSummary}>
          <span>Outcome: {latestAttempt.passed ? 'Passed' : 'Needs reassessment'}</span>
          {latestAttempt.checkerName ? <span>Checker: {latestAttempt.checkerName}</span> : null}
        </div>
      ) : null}
      {rubric?.isRedacted ? (
        <>
          <p>The rubric unlocks once you&apos;re ready for assessment. Finish the lesson first.</p>
          <div className={styles.rubricTable} aria-hidden="true" data-testid="redacted-rubric">
            <div className={styles.rubricHeader}>
              <span className={styles.redactedBar} style={{ width: '60%' }} />
            </div>
            {rubric.subgoals.map((subgoal) => (
              <div key={subgoal.id}>
                <div className={styles.rubricSubHeader}>
                  <span className={styles.redactedBar} style={{ width: '45%' }} />
                </div>
                {subgoal.tasks.map((task, index) => (
                  <div key={task.id} className={styles.rubricRow}>
                    <span className={styles.redactedBar} style={{ width: `${70 - (index % 3) * 15}%` }} />
                    <span className={styles.redactedBar} style={{ width: `${85 - (index % 2) * 20}%` }} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      ) : rubric ? (
        <div className={styles.rubricTable} aria-label="Read-only assessment rubric">
          <div className={styles.rubricHeader}>
            <strong>{rubric.goalName}</strong>
          </div>
          {rubric.subgoals.map((subgoal) => (
            <div key={subgoal.id}>
              <div className={styles.rubricSubHeader}>
                <strong>{subgoal.text}</strong>
              </div>
              {subgoal.tasks.map((task) => {
                const response = responseByKey.get(`${subgoal.text}::${task.text}`);
                return (
                  <div key={task.id} className={styles.rubricRow}>
                    <strong>{toTitleCase(task.text)}</strong>
                    <div>
                      <span className={response?.passed ? styles.rubricPassed : styles.rubricNeedsWork}>
                        {response ? (response.passed ? 'Passed' : 'Needs work') : 'Not assessed'}
                      </span>
                      <p>{response?.feedback || 'No task feedback recorded.'}</p>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
          {latestAttempt?.responses
            .filter((response) => response.isOverride)
            .map((response) => (
              <div key={response.id} className={styles.rubricRow}>
                <div>
                  <strong>{response.subgoalText}</strong>
                  <p>Checker decision</p>
                </div>
                <div>
                  <span className={response.passed ? styles.rubricPassed : styles.rubricNeedsWork}>
                    {response.passed ? 'Passed' : 'Needs work'}
                  </span>
                  <p>{response.feedback || 'No override feedback recorded.'}</p>
                </div>
              </div>
            ))}
        </div>
      ) : (
        <p>No rubric has been recorded for this badge yet.</p>
      )}

      {needsReviewAcknowledgement || canFinalize ? (
        <div className={styles.acknowledgeBox}>
          <label className={styles.acknowledgeLabel}>
            <input
              type="checkbox"
              checked={hasConfirmedReview}
              onChange={(event) => setHasConfirmedReview(event.target.checked)}
              disabled={isConfirmPending}
            />
            I have reviewed my feedback
          </label>
          {canFinalize ? (
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => {
                setFinalizeError(null);
                setIsSurveyOpen(true);
              }}
              disabled={!hasConfirmedReview || isConfirmPending}
            >
              Finalize badge
            </button>
          ) : (
            <button
              type="button"
              className={styles.primaryButton}
              onClick={handleAcknowledgeReview}
              disabled={!hasConfirmedReview || isConfirmPending}
            >
              {reviewRequestState === 'pending' ? 'Confirming…' : 'Confirm review'}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="page">
      <Sidebar navItems={SIDEBAR_NAV} displayName={displayName} onSignOut={handleSignOut} isSigningOut={isSigningOut} />

      <main className="main">
        <div className={styles.pageContent}>
          <button type="button" className={styles.backLink} onClick={handleBackToBadges}>
            ← Back to badges
          </button>
          <div className={styles.headerRow}>
            <h1 className={styles.title}>{content.title}</h1>
          </div>

          <div className={styles.badgeCard}>
            <h2>
              Status: <span style={{ color: '#f3f27a' }}>{BADGE_STATUS_LABEL[displayedStatus] ?? 'Status'}</span>
            </h2>
            <p>{content.feedback}</p>
            {reviewRequestState === 'done' ? (
              <p>
                {reviewedStatus === 'LOCKED'
                  ? "Your feedback has been reviewed. You've used every assessment attempt for this badge."
                  : 'Your feedback has been reviewed. This badge is ready for reassessment.'}
              </p>
            ) : null}
            {feedbackError ? <p>{feedbackError}</p> : null}

            {canFinalize ? (
              <p>
                You passed! Review your assessment below, then confirm at the bottom to add this badge to your completed
                list.
              </p>
            ) : null}

            {finalizeState === 'done' && displayedStatus === 'COMPLETED' ? (
              <p>This badge is finalized and added to your completed list. Great work!</p>
            ) : null}
            {finalizeError && !isSurveyOpen ? <p>{finalizeError}</p> : null}

            {displayedStatus === 'READY_FOR_ASSESSMENT' && !cooldown.active ? (
              <button type="button" className={styles.primaryButton} onClick={() => setIsAssessmentCodeOpen(true)}>
                View code
              </button>
            ) : null}
          </div>

          {isFeedbackSettled && showRubricFirst ? rubricSection : null}

          <div className={styles.section}>
            <h3>Review</h3>
            <p>{content.lessonSummary}</p>
            <div className={styles.timeline}>
              {content.checkpoints.map((checkpoint) => (
                <div key={checkpoint.title} className={styles.timelineItem}>
                  <Image src={checkpoint.image} alt={checkpoint.title} width={320} height={180} />
                  <strong>{checkpoint.title}</strong>
                  <div>{checkpoint.subtitle}</div>
                  <div style={{ opacity: 0.75 }}>{checkpoint.duration}</div>
                </div>
              ))}
            </div>
            {lessonHref ? (
              <Link href={lessonHref} className={styles.primaryButton}>
                Review Lesson
              </Link>
            ) : null}
          </div>

          {displayedStatus === 'READY_FOR_ASSESSMENT' ? (
            <div className={styles.cooldown}>
              <h3>Cooldown</h3>
              <div className={styles.cooldownBar}>
                <div className={styles.cooldownBarFill} style={{ width: `${cooldown.progressPercent}%` }} />
              </div>
              <div className={styles.cooldownMeta}>
                <div>
                  <div style={{ fontWeight: 600 }}>{cooldown.lastLabel}</div>
                  <div style={{ opacity: 0.7, fontSize: '0.9rem' }}>Last assessment</div>
                </div>
                <div style={{ textAlign: 'center' }}>{cooldown.remainingLabel}</div>
                <div>
                  <div style={{ fontWeight: 600 }}>{cooldown.nextLabel}</div>
                  <div style={{ opacity: 0.7, fontSize: '0.9rem' }}>Next attempt window</div>
                </div>
              </div>
            </div>
          ) : null}

          {resources.length > 0 ? (
            <div className={styles.section}>
              <h3>Extra Resources</h3>
              <ul className={styles.resourceList}>
                {resources.map((resource) => {
                  const href =
                    resource.kind === 'LINK'
                      ? resource.url
                      : `/api/badge-resources/${encodeURIComponent(resource.id)}/file`;
                  if (!href) return null;
                  return (
                    <li key={resource.id}>
                      <a href={href} target="_blank" rel="noopener noreferrer" className={styles.resourceItem}>
                        <span className={styles.resourceKind}>{resource.kind === 'LINK' ? 'Link' : 'PDF'}</span>
                        <span className={styles.resourceText}>
                          <strong>{resource.title}</strong>
                          <span className={styles.resourceMeta}>
                            {resource.kind === 'LINK'
                              ? hostnameOf(resource.url)
                              : `${resource.fileName ?? 'PDF'}${resource.sizeBytes ? ` · ${formatFileSize(resource.sizeBytes)}` : ''}`}
                          </span>
                        </span>
                        <span aria-hidden="true">↗</span>
                        <span className={styles.srOnly}>(opens in a new tab)</span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}

          {isFeedbackSettled && !showRubricFirst ? rubricSection : null}
        </div>
      </main>

      {isSurveyOpen ? (
        <SurveyModal
          title="Tell us about your experience."
          question={`Rate your experience earning the ${content.title} badge.`}
          options={surveyFaceOptions()}
          value={surveyRating}
          onChange={setSurveyRating}
          onSubmit={handleSubmitFinalize}
          onClose={() => setIsSurveyOpen(false)}
          submitLabel="Finalize badge"
          submittingLabel="Finalizing…"
          isSubmitting={finalizeState === 'submitting'}
          error={finalizeError}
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

      {isAssessmentCodeOpen ? (
        <AssessmentCodeModal
          badgeId={badge.id}
          badgeName={badge.name}
          courseId={lessonCourseId}
          studentId={studentData?.student.id}
          onClose={() => setIsAssessmentCodeOpen(false)}
        />
      ) : null}
    </div>
  );
}
