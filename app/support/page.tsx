'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useUser } from '@clerk/nextjs';
import { useSignOut } from '@/app/hooks/useSignOut';
import PageShell from '@/app/components/PageShell/PageShell';
import PageHeading from '@/app/components/PageHeading/PageHeading';
import {
  ATTACHMENT_ACCEPT,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_DESCRIPTION_LENGTH,
  MIN_DESCRIPTION_LENGTH,
  SUPPORT_CATEGORIES,
  courseCreationRequestMessage,
} from '@/lib/support/ticketRules';
import shellStyles from '../page.module.css';
import styles from './page.module.css';

type Submitted = { ticketId: string; confirmationEmailSent: boolean };

type GuideVideo = { audience: string; title: string; description: string; src: string | null };

// Set src to the video file's URL once each guide is recorded; until then the card shows a placeholder.
const GUIDE_VIDEOS: GuideVideo[] = [
  {
    audience: 'Students',
    title: 'Getting started as a student',
    description: 'Joining a course, watching lessons and earning badges.',
    src: 'https://www.youtube.com/watch?v=1VDy189AlyE',
  },
  {
    audience: 'Checkers',
    title: 'Checking student work',
    description: 'Running assessments and recording results.',
    src: null,
  },
  {
    audience: 'Instructors',
    title: 'Running your course',
    description: 'Setting up a course, managing checkers and tracking progress.',
    src: null,
  },
];

// Checked here for a fast answer; the server checks again (and sniffs the bytes).
function fileProblem(files: File[]) {
  if (files.length > MAX_ATTACHMENTS) return `Attach at most ${MAX_ATTACHMENTS} files.`;
  const tooBig = files.find((file) => file.size > MAX_ATTACHMENT_BYTES);
  return tooBig ? `"${tooBig.name}" is larger than 2 MB.` : '';
}

function formatSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function SupportPage() {
  const router = useRouter();
  const { isLoaded, isSignedIn, user } = useUser();
  const signOut = useSignOut();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<Submitted | null>(null);
  const [fromPage, setFromPage] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isLoaded && !isSignedIn && !isSigningOut) router.replace('/sign-in');
  }, [isLoaded, isSignedIn, isSigningOut, router]);

  // The sidebar link passes the page the student was on, for context in the issue.
  useEffect(() => {
    setFromPage(new URLSearchParams(window.location.search).get('from'));
  }, []);

  if (!isLoaded || !isSignedIn) return null;

  const accountEmail = user?.primaryEmailAddress?.emailAddress ?? 'your account email';
  // Course creation requests send a fixed message; the server fills in the email.
  const isCourseRequest = category === 'COURSE_CREATION';

  const handleSignOut = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      await signOut();
      router.replace('/splash');
    } catch (err) {
      console.error('Failed to sign out', err);
      setIsSigningOut(false);
    }
  };

  const chooseFiles = (list: FileList | null) => {
    const chosen = Array.from(list ?? []);
    const problem = fileProblem(chosen);
    setError(problem);
    setFiles(problem ? [] : chosen);
    if (problem && fileInput.current) fileInput.current.value = '';
  };

  const clearFiles = () => {
    setFiles([]);
    if (fileInput.current) fileInput.current.value = '';
  };

  const resetForm = () => {
    setCategory('');
    setDescription('');
    clearFiles();
    setError('');
    setSubmitted(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;
    if (!category) return setError('Choose what kind of problem this is.');
    if (!isCourseRequest && description.trim().length < MIN_DESCRIPTION_LENGTH) {
      return setError('Describe the problem in a little more detail.');
    }
    const problem = isCourseRequest ? '' : fileProblem(files);
    if (problem) return setError(problem);

    const body = new FormData();
    body.set('category', category);
    if (!isCourseRequest) {
      body.set('description', description);
      files.forEach((file) => body.append('attachments', file));
    }
    if (fromPage) body.set('page', fromPage);

    setIsSubmitting(true);
    setError('');
    try {
      const response = await fetch('/api/support', { method: 'POST', body });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error ?? 'Could not send your ticket. Please try again.');
      setSubmitted({ ticketId: payload.ticketId, confirmationEmailSent: Boolean(payload.confirmationEmailSent) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send your ticket. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <PageShell
      displayName={user?.fullName ?? ''}
      onSignOut={handleSignOut}
      isSigningOut={isSigningOut}
      pageClassName={shellStyles.page}
    >
      <PageHeading title="Support" subtitle="Report a problem with Checkd. We'll get back to you by email." />

      <div className={styles.layout}>
        {submitted ? (
          <section className={styles.card} role="status">
            <h2 className={styles.successTitle}>Thanks, your ticket was sent</h2>
            <p className={styles.text}>
              Your ticket number is <strong>{submitted.ticketId}</strong>.{' '}
              {submitted.confirmationEmailSent
                ? `A confirmation is on its way to ${user?.primaryEmailAddress?.emailAddress ?? 'your email'}.`
                : 'Keep this number in case you need to follow up.'}
            </p>
            <button type="button" className={styles.secondaryButton} onClick={resetForm}>
              Report another problem
            </button>
          </section>
        ) : (
          <form className={styles.card} onSubmit={handleSubmit} noValidate>
            <fieldset className={styles.field}>
              <legend className={styles.label}>
                What do you need help with? <span className={styles.required}>*</span>
              </legend>
              <div className={styles.options}>
                {SUPPORT_CATEGORIES.map((option) => (
                  <label
                    key={option.value}
                    className={`${styles.option} ${category === option.value ? styles.optionSelected : ''}`}
                  >
                    <input
                      type="radio"
                      name="category"
                      value={option.value}
                      checked={category === option.value}
                      onChange={() => setCategory(option.value)}
                    />
                    <span>
                      <span className={styles.optionLabel}>{option.label}</span>
                      <span className={styles.optionHint}>{option.hint}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>

            {isCourseRequest ? (
              <div className={styles.field}>
                <p className={styles.label}>Message</p>
                <p className={styles.hint}>
                  This request is sent as written. Course creation is granted to the email on the account you are signed
                  in with.
                </p>
                <pre className={styles.fixedMessage} data-testid="course-request-message">
                  {courseCreationRequestMessage(accountEmail)}
                </pre>
              </div>
            ) : (
              <>
                <div className={styles.field}>
                  <label htmlFor="support-description" className={styles.label}>
                    Describe the problem in as much detail as possible <span className={styles.required}>*</span>
                  </label>
                  <p className={styles.hint}>What were you doing, what did you expect, and what happened instead?</p>
                  <textarea
                    id="support-description"
                    className={styles.textarea}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    maxLength={MAX_DESCRIPTION_LENGTH}
                    rows={8}
                  />
                  <p className={styles.counter}>
                    {description.length} / {MAX_DESCRIPTION_LENGTH}
                  </p>
                </div>

                <div className={styles.field}>
                  <label htmlFor="support-attachments" className={styles.label}>
                    Attachments <span className={styles.optional}>(optional)</span>
                  </label>
                  <p className={styles.hint}>
                    Up to {MAX_ATTACHMENTS} files, 2 MB each: PNG, JPG, GIF, WEBP, PDF or TXT. Screenshots help a lot.
                  </p>
                  <input
                    id="support-attachments"
                    ref={fileInput}
                    type="file"
                    multiple
                    accept={ATTACHMENT_ACCEPT}
                    className={styles.fileInput}
                    onChange={(event) => chooseFiles(event.target.files)}
                  />
                  {files.length > 0 ? (
                    <ul className={styles.fileList}>
                      {files.map((file) => (
                        <li key={`${file.name}-${file.size}`}>
                          {file.name} <span className={styles.fileSize}>({formatSize(file.size)})</span>
                        </li>
                      ))}
                      <li>
                        <button type="button" className={styles.linkButton} onClick={clearFiles}>
                          Remove files
                        </button>
                      </li>
                    </ul>
                  ) : null}
                </div>
              </>
            )}

            {error ? (
              <p className={styles.error} role="alert">
                {error}
              </p>
            ) : null}

            <button type="submit" className={styles.primaryButton} disabled={isSubmitting}>
              {isSubmitting ? 'Sending…' : isCourseRequest ? 'Send request' : 'Submit ticket'}
            </button>
          </form>
        )}

        <aside className={styles.guides} aria-labelledby="support-guides-heading">
          <h2 id="support-guides-heading" className={styles.guidesTitle}>
            Video guides
          </h2>
          <p className={styles.hint}>Short walkthroughs of how to use Checkd.</p>
          <ul className={styles.guideList}>
            {GUIDE_VIDEOS.map((video) => (
              <li key={video.audience} className={styles.guideCard}>
                {video.src ? (
                  <video className={styles.guideMedia} src={video.src} controls preload="metadata" />
                ) : (
                  <div className={`${styles.guideMedia} ${styles.guidePlaceholder}`} aria-hidden="true">
                    <span className={styles.playIcon} />
                    <span className={styles.comingSoon}>Coming soon</span>
                  </div>
                )}
                <div className={styles.guideBody}>
                  <span className={styles.guideAudience}>For {video.audience.toLowerCase()}</span>
                  <h3 className={styles.guideTitle}>{video.title}</h3>
                  <p className={styles.guideDescription}>{video.description}</p>
                </div>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </PageShell>
  );
}
