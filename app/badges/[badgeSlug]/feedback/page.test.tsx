import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import BadgeFeedbackPage from './page';

const mockBack = jest.fn();
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockUsePathname = jest.fn(() => '/badges/learning-badge/feedback');
const mockSearchParams = jest.fn(() => new URLSearchParams('courseId=course-1'));

// jsdom has no TextEncoder, which the real encoder needs; the modal's own tests cover the QR.
jest.mock('qrcode', () => ({ toDataURL: jest.fn().mockResolvedValue('data:image/png;base64,UVI=') }));

jest.mock('next/navigation', () => ({
  useParams: () => ({ badgeSlug: 'learning-badge' }),
  useRouter: () => ({ back: mockBack, push: mockPush, replace: mockReplace }),
  usePathname: () => mockUsePathname(),
  useSearchParams: () => mockSearchParams(),
}));

const mockUseUser = jest.fn();
const mockUseAuth = jest.fn();
jest.mock('@clerk/nextjs', () => ({
  useUser: () => mockUseUser(),
  useAuth: () => mockUseAuth(),
  useClerk: () => ({ openUserProfile: jest.fn() }),
}));

const mockUseStudentData = jest.fn();
jest.mock('../../../hooks/useStudentData', () => {
  // Stable identity: the component lists this in effect/callback dependency
  // arrays, so a fresh jest.fn() per render would re-fire them every commit.
  const refreshAllStudentData = jest.fn();
  return {
    useStudentData: (...args: unknown[]) => mockUseStudentData(...args),
    useRefreshAllStudentData: () => refreshAllStudentData,
  };
});

type MockImageProps = {
  src: string | { src: string };
  alt: string;
} & Record<string, unknown>;

jest.mock('next/image', () => {
  const MockNextImage = (props: MockImageProps) => {
    const { src, alt, priority, ...rest } = props;
    void priority;
    const resolvedSrc = typeof src === 'string' ? src : src?.src || '';
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={resolvedSrc} alt={alt} {...rest} />;
  };
  MockNextImage.displayName = 'MockNextImage';
  return MockNextImage;
});

function studentData() {
  return {
    student: {
      id: 'student-1',
      name: 'Student Demo',
      email: 'student@example.edu',
    },
    badges: {
      learning: [],
      readyForAssessment: [],
      inReview: [
        {
          id: 'badge-1',
          courseId: 'course-1',
          slug: 'learning-badge',
          name: 'Learning Badge',
          description: 'Needs feedback review',
          status: 'IN_REVIEW' as const,
          awardedAt: null,
          score: 40,
          latestAttemptPassed: false,
          cooldownUntil: null,
          requirements: [{ summary: null, lessonSlug: 'lesson-1', lessonTitle: 'Lesson 1' }],
        },
      ],
      locked: [],
      completed: [],
    },
  };
}

let mockResources: unknown[] = [];

function isBefore(first: Element, second: Element) {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

describe('Badge feedback page', () => {
  let pageFetch: jest.Mock;

  beforeEach(() => {
    mockResources = [];
    jest.clearAllMocks();
    mockUseUser.mockReturnValue({
      isLoaded: true,
      isSignedIn: true,
      user: {
        fullName: 'Student Demo',
        primaryEmailAddress: { emailAddress: 'student@example.edu' },
      },
    });
    mockUseAuth.mockReturnValue({ signOut: jest.fn() });
    mockUseStudentData.mockReturnValue({ data: studentData(), isLoading: false, error: null, refresh: jest.fn() });
    pageFetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          badge: {
            id: 'badge-1',
            slug: 'learning-badge',
            name: 'Learning Badge',
            description: 'Needs feedback review',
            status: 'IN_REVIEW',
            score: 40,
            awardedAt: null,
            cooldownUntil: null,
            cooldownDays: 3,
          },
          rubric: {
            goalId: 'goal-1',
            goalName: 'Operate safely',
            subgoals: [
              {
                id: 'subgoal-1',
                text: 'Wear PPE',
                passThreshold: 2,
                sortOrder: 0,
                tasks: [{ id: 'task-1', text: 'Wears goggles', points: 2, sortOrder: 0 }],
              },
            ],
          },
          latestAttempt: {
            id: 'attempt-1',
            passed: false,
            score: 40,
            pointsEarned: 2,
            pointsPossible: 5,
            feedback: 'Checker override: unsafe flame control.',
            completedAt: '2026-07-02T12:00:00.000Z',
            checkerName: 'Checker Demo',
            responses: [
              {
                id: 'response-1',
                subgoalText: 'Wear PPE',
                taskText: 'Wears goggles',
                points: 2,
                passed: false,
                feedback: 'Goggles were missing.',
                isOverride: false,
                sortOrder: 0,
              },
              {
                id: 'response-override',
                subgoalText: 'Checker override',
                taskText: 'Checker override',
                points: 0,
                passed: false,
                feedback: 'Checker override: unsafe flame control.',
                isOverride: true,
                sortOrder: 1,
              },
            ],
          },
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: 'READY_FOR_ASSESSMENT', cooldownUntil: '2099-01-05T00:00:00.000Z' }),
      });

    // The app shell (sidebar) fetches ambient per-user data on every page.
    // Answer those here so they never consume the queued page responses above.
    global.fetch = ((url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url);
      if (href.includes('/api/messages/unread')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ count: 0 }),
        });
      }
      if (href.includes('/resources')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ resources: mockResources }),
        });
      }
      return pageFetch(url, init);
    }) as unknown as typeof fetch;
  });

  it('lists extra resources: links open externally, PDFs through the file route', async () => {
    mockResources = [
      {
        id: 'r1',
        kind: 'LINK',
        title: 'Flame guide',
        url: 'https://www.chem.org/flames',
        sortOrder: 0,
        fileName: null,
        sizeBytes: null,
      },
      {
        id: 'r2',
        kind: 'FILE',
        title: 'Lab handout',
        url: null,
        sortOrder: 1,
        fileName: 'handout.pdf',
        sizeBytes: 2048,
      },
    ];
    render(<BadgeFeedbackPage />);

    expect(await screen.findByRole('heading', { name: 'Extra Resources' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Flame guide/ });
    expect(link).toHaveAttribute('href', 'https://www.chem.org/flames');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('chem.org')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Lab handout/ })).toHaveAttribute('href', '/api/badge-resources/r2/file');
    expect(screen.getByText('handout.pdf · 2 KB')).toBeInTheDocument();
  });

  it('hides the Extra Resources section when a badge has none', async () => {
    mockResources = [];
    render(<BadgeFeedbackPage />);
    expect(await screen.findByRole('heading', { name: 'Assessment Rubric' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Extra Resources' })).not.toBeInTheDocument();
  });

  it('renders checker rubric feedback read-only and acknowledges failed feedback review', async () => {
    const user = userEvent.setup();
    render(<BadgeFeedbackPage />);

    expect(await screen.findByRole('heading', { name: 'Assessment Rubric' })).toBeInTheDocument();
    expect(await screen.findByText('Operate safely')).toBeInTheDocument();
    expect(screen.getByText('Wear PPE')).toBeInTheDocument();
    // Failed feedback awaiting confirmation, so the rubric sits above the review section.
    expect(
      isBefore(
        screen.getByRole('heading', { name: 'Assessment Rubric' }),
        screen.getByRole('heading', { name: 'Review' })
      )
    ).toBe(true);
    expect(screen.getByText('Goggles were missing.')).toBeInTheDocument();
    expect(screen.getByText('Checker override')).toBeInTheDocument();
    expect(screen.getByText('Checker override: unsafe flame control.')).toBeInTheDocument();
    expect(document.querySelector('.badgeCard')).not.toHaveTextContent('Checker override: unsafe flame control.');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /submit/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Review Lesson/i })).toHaveAttribute(
      'href',
      '/lessons/lesson-1?courseId=course-1'
    );
    expect(mockUseStudentData).toHaveBeenCalledWith('student@example.edu', 'course-1');

    // Viewing the page alone must not acknowledge the feedback.
    const confirmButton = screen.getByRole('button', { name: 'Confirm review' });
    expect(confirmButton).toBeDisabled();
    expect(pageFetch).not.toHaveBeenCalledWith('/api/badges/badge-1/feedback', { method: 'POST' });

    await user.click(screen.getByRole('checkbox', { name: 'I have reviewed my feedback' }));
    expect(confirmButton).toBeEnabled();
    await user.click(confirmButton);

    await waitFor(() => {
      expect(pageFetch).toHaveBeenCalledWith('/api/badges/badge-1/feedback', { method: 'POST' });
    });
    expect(await screen.findByText(/ready for reassessment/i)).toBeInTheDocument();
    // Once confirmed there's nothing left to do on the rubric, so it drops back to the bottom.
    expect(
      isBefore(
        screen.getByRole('heading', { name: 'Review' }),
        screen.getByRole('heading', { name: 'Assessment Rubric' })
      )
    ).toBe(true);
    expect(screen.queryByRole('checkbox', { name: 'I have reviewed my feedback' })).not.toBeInTheDocument();

    // Cooldown comes from the acknowledge response.
    expect(await screen.findByText('Cooldown')).toBeInTheDocument();
    expect(
      isBefore(screen.getByRole('heading', { name: 'Review' }), screen.getByRole('heading', { name: 'Cooldown' }))
    ).toBe(true);
    expect(
      isBefore(
        screen.getByRole('heading', { name: 'Cooldown' }),
        screen.getByRole('heading', { name: 'Assessment Rubric' })
      )
    ).toBe(true);
    expect(screen.getByText(/remaining/i)).toBeInTheDocument();
    // Next-attempt window = the returned cooldownUntil (Jan 5, 2099).
    expect(screen.getByText(/2099/)).toBeInTheDocument();
    expect(screen.queryByText('TBD')).not.toBeInTheDocument();
  });

  it('requires the review checkbox before a passing student can finalize', async () => {
    const passedStudentData = studentData();
    passedStudentData.badges.inReview[0].latestAttemptPassed = true;
    mockUseStudentData.mockReturnValue({ data: passedStudentData, isLoading: false, error: null, refresh: jest.fn() });

    pageFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        badge: {
          id: 'badge-1',
          slug: 'learning-badge',
          name: 'Learning Badge',
          description: 'Passed',
          status: 'IN_REVIEW',
          score: 95,
          awardedAt: null,
          cooldownUntil: null,
          cooldownDays: 3,
        },
        rubric: null,
        latestAttempt: {
          id: 'attempt-1',
          passed: true,
          score: 95,
          pointsEarned: 5,
          pointsPossible: 5,
          feedback: null,
          completedAt: '2026-07-02T12:00:00.000Z',
          checkerName: 'Checker Demo',
          responses: [],
        },
      }),
    }));

    const user = userEvent.setup();
    render(<BadgeFeedbackPage />);

    const finalizeButton = await screen.findByRole('button', { name: 'Finalize badge' });
    expect(finalizeButton).toBeDisabled();
    // Ready to finalize, so the rubric moves up above the review section.
    expect(
      isBefore(
        screen.getByRole('heading', { name: 'Assessment Rubric' }),
        screen.getByRole('heading', { name: 'Review' })
      )
    ).toBe(true);
    expect(screen.queryByRole('button', { name: 'Confirm review' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'I have reviewed my feedback' }));
    expect(finalizeButton).toBeEnabled();
    await user.click(finalizeButton);

    expect(await screen.findByText(/Rate your experience earning the Learning Badge badge/)).toBeInTheDocument();
    expect(pageFetch).not.toHaveBeenCalledWith('/api/badges/badge-1/feedback', { method: 'POST' });
  });

  it('lets a student who is ready for assessment view the QR and short code', async () => {
    const readyStudentData = studentData();
    const readyBadge = {
      ...readyStudentData.badges.inReview[0],
      status: 'READY_FOR_ASSESSMENT' as const,
      description: 'Ready for the skill check',
      latestAttemptPassed: null,
    };
    readyStudentData.badges.inReview = [];
    (readyStudentData.badges.readyForAssessment as unknown as Array<typeof readyBadge>).push(readyBadge);
    mockUseStudentData.mockReturnValue({ data: readyStudentData, isLoading: false, error: null, refresh: jest.fn() });

    pageFetch = jest.fn(async (url: RequestInfo | URL) => {
      const href = String(url);
      if (href === '/api/badges/badge-1/feedback') {
        return {
          ok: true,
          json: async () => ({
            badge: {
              id: 'badge-1',
              slug: 'learning-badge',
              name: 'Learning Badge',
              description: 'Ready for the skill check',
              status: 'READY_FOR_ASSESSMENT',
              score: null,
              awardedAt: null,
              cooldownUntil: null,
              cooldownDays: 0,
            },
            rubric: null,
            latestAttempt: null,
          }),
        };
      }
      if (href === '/api/assessment-codes') {
        return { ok: true, json: async () => ({ code: 'ABCD-2345' }) };
      }
      return { ok: false, json: async () => ({ error: 'Unexpected request' }) };
    });

    const user = userEvent.setup();
    render(<BadgeFeedbackPage />);

    await user.click(await screen.findByRole('button', { name: 'View code' }));

    expect(await screen.findByAltText('Learning Badge QR code')).toBeInTheDocument();
    expect(await screen.findByText('ABCD-2345')).toBeInTheDocument();
    expect(pageFetch).toHaveBeenCalledWith('/api/assessment-codes', expect.objectContaining({ method: 'POST' }));
  });

  it('hides the rubric wording and keeps it last while the student is still learning', async () => {
    const learningStudentData = studentData();
    const learningBadge = {
      ...learningStudentData.badges.inReview[0],
      status: 'LEARNING' as const,
      latestAttemptPassed: null,
    };
    learningStudentData.badges.inReview = [];
    (learningStudentData.badges.learning as unknown as Array<typeof learningBadge>).push(learningBadge);
    mockUseStudentData.mockReturnValue({
      data: learningStudentData,
      isLoading: false,
      error: null,
      refresh: jest.fn(),
    });
    mockResources = [{ id: 'res-1', kind: 'LINK', title: 'Flame safety', url: 'https://example.com/flame' }];

    pageFetch = jest.fn(async () => ({
      ok: true,
      json: async () => ({
        badge: {
          id: 'badge-1',
          slug: 'learning-badge',
          name: 'Learning Badge',
          description: 'Still learning',
          status: 'LEARNING',
          score: null,
          awardedAt: null,
          cooldownUntil: null,
          cooldownDays: 0,
        },
        rubric: {
          goalId: 'goal-1',
          goalName: '',
          isRedacted: true,
          subgoals: [
            {
              id: 'subgoal-1',
              text: '',
              passThreshold: 2,
              sortOrder: 0,
              tasks: [{ id: 'task-1', text: '', points: 2, sortOrder: 0 }],
            },
          ],
        },
        latestAttempt: null,
      }),
    }));

    render(<BadgeFeedbackPage />);

    expect(await screen.findByText(/rubric unlocks once you're ready for assessment/i)).toBeInTheDocument();
    expect(screen.getByTestId('redacted-rubric')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByText('Not assessed')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Read-only assessment rubric')).not.toBeInTheDocument();

    const rubricHeading = screen.getByRole('heading', { name: 'Assessment Rubric' });
    expect(isBefore(screen.getByRole('heading', { name: 'Review' }), rubricHeading)).toBe(true);
    expect(isBefore(await screen.findByRole('heading', { name: 'Extra Resources' }), rubricHeading)).toBe(true);
  });
});
