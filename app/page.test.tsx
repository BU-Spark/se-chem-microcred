/* eslint-disable @next/next/no-img-element */
import type { ImgHTMLAttributes } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import CoursesPage from './page';

// Isolate the SWR cache per render so cached /api/courses/mine data does not
// bleed between tests.
function renderCourses() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <CoursesPage />
    </SWRConfig>
  );
}

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockUsePathname = jest.fn();
const mockUseUser = jest.fn();
const mockUseAuth = jest.fn();
const mockUseStudentData = jest.fn();
const mockUseSearchParams = jest.fn();
const mockFetch = jest.fn();

// The app shell (sidebar) fetches ambient per-user data on every page. Answer
// those here so they never consume this suite's queued page responses.
function withShellFetch(pageFetch: jest.Mock) {
  return ((url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes('/api/messages/unread')) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ count: 0 }),
      });
    }
    return pageFetch(url, init);
  }) as unknown as typeof fetch;
}

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush }),
  usePathname: () => mockUsePathname(),
  useSearchParams: () => mockUseSearchParams(),
}));

jest.mock('@clerk/nextjs', () => ({
  useUser: () => mockUseUser(),
  useAuth: () => mockUseAuth(),
}));

jest.mock('next/image', () => ({
  __esModule: true,
  default: (nextImageProps: ImgHTMLAttributes<HTMLImageElement> & { fill?: boolean; priority?: boolean }) => {
    const { fill, priority, ...props } = nextImageProps;
    void fill;
    void priority;
    return <img {...props} alt={props.alt} />;
  },
}));

jest.mock('./hooks/useStudentData', () => ({
  useStudentData: () => mockUseStudentData(),
}));

function createClerkState(overrides = {}) {
  return {
    isLoaded: true,
    isSignedIn: true,
    user: {
      fullName: 'Student Demo',
      primaryEmailAddress: { emailAddress: 'student@example.edu' },
      createdAt: '2024-01-01T00:00:00.000Z',
    },
    ...overrides,
  };
}

function createAuthState(overrides = {}) {
  return {
    isLoaded: true,
    isSignedIn: true,
    signOut: jest.fn(),
    ...overrides,
  };
}

describe('Courses Page', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockReplace.mockClear();
    mockUsePathname.mockReset();
    mockUsePathname.mockReturnValue('/');
    mockPush.mockClear();
    mockUseSearchParams.mockReset();
    mockUseSearchParams.mockReturnValue(new URLSearchParams());

    mockUseUser.mockReset();
    mockUseUser.mockImplementation(() => createClerkState());

    mockUseAuth.mockReset();
    mockUseAuth.mockImplementation(() => createAuthState());

    mockUseStudentData.mockReset();
    mockUseStudentData.mockReturnValue({
      data: {
        student: {
          name: 'Student Demo',
          email: 'student@example.edu',
        },
        badges: {
          completed: [],
          readyForAssessment: [],
          inReview: [],
          learning: [],
          locked: [],
        },
        analytics: {
          hoursLearning: 12,
          badgesCompleted: 4,
          badgesReadyForAssessment: 2,
          badgesNotAttempted: 1,
          questionsAnswered: 30,
          averageAssessmentScore: 88,
          highestAssessmentScore: 96,
        },
        surveys: {
          lesson: [],
          badge: [],
          pendingBadge: [],
        },
      },
      isLoading: false,
      error: null,
      refresh: jest.fn(),
    });

    mockFetch.mockReset();
    mockFetch.mockImplementation(async (input: string | URL | Request) => {
      const url = String(input);

      if (url === '/api/dashboard/analytics') {
        return {
          ok: true,
          json: async () => ({
            instructor: {
              readyForAssessment: 7,
              awaitingStudentReview: 3,
              pendingCheckerRequests: 1,
              upcomingDeadlines: 2,
            },
            student: {
              lessonsNotStarted: 5,
              lessonsInProgress: 2,
              lessonsCompleted: 2,
              readyForAssessment: 1,
              upcomingDeadlines: 3,
              overdueLessons: 1,
            },
            checker: { readyForAssessment: 4, awaitingStudentReview: 2, upcomingDeadlines: 1 },
            byCourse: {
              instructor: {
                'created-course-1': { students: 18, checkers: 3, activeBadges: 4 },
                'created-course-2': { students: 0, checkers: 0, activeBadges: 1 },
              },
              student: {
                'course-1': { lessonsNotStarted: 2, lessonsInProgress: 1, lessonsCompleted: 3 },
                'course-2': { lessonsNotStarted: 3, lessonsInProgress: 1, lessonsCompleted: 2 },
              },
              checker: {
                'checker-course-1': {
                  sections: 1,
                  studentsToAssess: 3,
                  activeBadges: 2,
                  readyForAssessment: 4,
                  awaitingStudentReview: 2,
                  upcomingDeadlines: 1,
                },
              },
            },
            windowDays: 14,
          }),
        };
      }

      if (url === '/api/courses/mine') {
        return {
          ok: true,
          json: async () => ({
            user: { name: 'Student Demo', email: 'student@example.edu' },
            canCreateCourse: true,
            created: {
              count: 2,
              courses: [
                {
                  id: 'created-course-1',
                  title: 'Created Course 1',
                  description: null,
                  section: null,
                  sectionCount: 2,
                  createdAt: '2026-03-30T18:35:48.000Z',
                  lessons: [],
                  enrollments: [{ id: 'enrollment-1', role: 'INSTRUCTOR' }],
                },
                {
                  id: 'created-course-2',
                  title: 'Created Course 2',
                  description: null,
                  section: null,
                  sectionCount: 1,
                  createdAt: '2026-03-29T18:35:48.000Z',
                  lessons: [],
                  enrollments: [{ id: 'enrollment-2', role: 'INSTRUCTOR' }],
                },
              ],
            },
            enrolled: {
              count: 2,
              enrollments: [
                {
                  id: 'student-enrollment-1',
                  role: 'STUDENT',
                  course: {
                    id: 'course-1',
                    code: 'CAS CH 101',
                    section: 'A1',
                    title: 'General Chemistry',
                    description: 'Foundations of chemistry',
                    contacts: [
                      {
                        id: 'contact-1',
                        type: 'INSTRUCTOR',
                        name: 'Prof. Curie',
                        email: 'curie@example.edu',
                      },
                    ],
                    lessons: [{ thumbnailUrl: null, segments: [] }],
                  },
                },
                {
                  id: 'student-enrollment-2',
                  role: 'STUDENT',
                  course: {
                    id: 'course-2',
                    code: 'CAS CH 102',
                    section: 'B2',
                    title: 'Organic Chemistry',
                    description: 'Carbon compounds',
                    contacts: [
                      {
                        id: 'contact-2',
                        type: 'INSTRUCTOR',
                        name: 'Prof. Dalton',
                        email: 'dalton@example.edu',
                      },
                    ],
                    lessons: [{ thumbnailUrl: null, segments: [] }],
                  },
                },
              ],
            },
            checker: {
              count: 1,
              enrollments: [
                {
                  id: 'checker-enrollment-1',
                  role: 'CHECKER',
                  sections: ['K1'],
                  course: {
                    id: 'checker-course-1',
                    title: 'Checker Course 1',
                    description: null,
                    section: null,
                    sectionCount: 1,
                    createdAt: '2026-03-28T18:35:48.000Z',
                    lessons: [],
                    enrollments: [{ id: 'checker-enrollment-1', role: 'CHECKER' }],
                  },
                },
              ],
            },
          }),
        };
      }

      if (url === '/api/courses/join') {
        return {
          ok: true,
          json: async () => ({
            message: 'You joined Analytical Chemistry.',
            course: { id: 'course-joined', title: 'Analytical Chemistry', code: 'CHEM202' },
            enrollment: { id: 'enrollment-joined', role: 'STUDENT' },
            alreadyEnrolled: false,
          }),
        };
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    global.fetch = withShellFetch(mockFetch);
  });

  it('separates instructor, enrolled, and checker courses into tabs', async () => {
    renderCourses();

    expect(screen.getByText('Student Demo')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    const courseTabs = screen.getAllByRole('tab');
    expect(courseTabs[0]).toHaveTextContent('Student');
    expect(courseTabs[1]).toHaveTextContent('Checker');
    expect(courseTabs[2]).toHaveTextContent('Instructor');
    expect(screen.getByRole('tab', { name: /Instructor/ })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: /Student/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Checker/ })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('button', { name: 'Sign off' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Dashboard' })).toBeInTheDocument();

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith('/api/courses/mine', {
        headers: { Accept: 'application/json' },
        credentials: 'include',
      });
    });

    // The three per-role fetches are consolidated into a single request.
    expect(mockFetch).toHaveBeenCalledTimes(2);

    expect(await screen.findByText('General Chemistry')).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Student2', 'Checker1', 'Instructor2']);
    fireEvent.click(screen.getByRole('tab', { name: /Instructor/ }));
    expect(await screen.findByText('Created Course 1')).toBeInTheDocument();
    expect(screen.getByText('Created Course 2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create course' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Created Course 1' })).toHaveAttribute(
      'href',
      '/courses/created-course-1'
    );
    expect(screen.getByRole('link', { name: 'Open Created Course 2' })).toHaveAttribute(
      'href',
      '/courses/created-course-2'
    );
    expect(screen.queryByText('Checker Course 1')).not.toBeInTheDocument();
    // Created dates render in the viewer's timezone.
    const createdLabel = new Date('2026-03-30T18:35:48.000Z').toLocaleDateString('en-US', {
      month: '2-digit',
      day: '2-digit',
      year: '2-digit',
    });
    expect(screen.getByLabelText('Created Course 1 analytics')).toHaveTextContent(
      `18Students enrolled3Checkers enrolled4Badges active${createdLabel}Date created`
    );

    fireEvent.click(screen.getByRole('tab', { name: /Checker/ }));
    expect(screen.getByLabelText('Checker Course 1 analytics')).toHaveTextContent(
      '1Assigned sections3Students to assess2Badges active'
    );
    expect(screen.getByText('Checker Course 1')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Checker Course 1' })).toHaveAttribute(
      'href',
      '/courses/checker-course-1?view=checker'
    );

    fireEvent.click(screen.getByRole('tab', { name: /Student/ }));
    expect(screen.getByLabelText('General Chemistry analytics')).toHaveTextContent(
      '2Not started1In progress3Completed'
    );
    expect(screen.getByText('General Chemistry')).toBeInTheDocument();
    expect(screen.getByText('Organic Chemistry')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open General Chemistry' })).toHaveAttribute(
      'href',
      '/course_dashboard?courseId=course-1'
    );
    expect(screen.getByRole('link', { name: 'Open Organic Chemistry' })).toHaveAttribute(
      'href',
      '/course_dashboard?courseId=course-2'
    );

    expect(screen.getAllByTestId('enrolled-course-card')).toHaveLength(2);

    expect(screen.getByRole('button', { name: 'Join course' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Instructor/ }));
    expect(screen.getByRole('button', { name: 'Duplicate' })).toBeInTheDocument();
    expect(screen.getAllByTestId('course-card')).toHaveLength(2);
  });

  it('does not show a create-course modal when the user has no courses', async () => {
    mockFetch.mockImplementation(async (input: string | URL | Request) => {
      const url = String(input);

      if (url === '/api/dashboard/analytics') {
        return {
          ok: true,
          json: async () => ({
            instructor: {
              readyForAssessment: 0,
              awaitingStudentReview: 0,
              pendingCheckerRequests: 0,
              upcomingDeadlines: 0,
            },
            student: {
              lessonsNotStarted: 0,
              lessonsInProgress: 0,
              readyForAssessment: 0,
              upcomingDeadlines: 0,
              overdueLessons: 0,
            },
            checker: { readyForAssessment: 0, awaitingStudentReview: 0, upcomingDeadlines: 0 },
            windowDays: 14,
          }),
        };
      }

      if (url === '/api/courses/mine') {
        return {
          ok: true,
          json: async () => ({
            user: { name: 'Student Demo', email: 'student@example.edu' },
            canCreateCourse: true,
            created: { count: 0, courses: [] },
            enrolled: { count: 0, enrollments: [] },
            checker: { count: 0, enrollments: [] },
          }),
        };
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderCourses();

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith('/api/courses/mine', {
        headers: { Accept: 'application/json' },
        credentials: 'include',
      });
    });

    fireEvent.click(screen.getByRole('tab', { name: /Instructor/ }));
    expect(screen.getByRole('link', { name: 'Create course' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Welcome' })).not.toBeInTheDocument();
    expect(screen.queryByText('Create Course')).not.toBeInTheDocument();
  });

  it('highlights the active navigation item based on the current pathname', async () => {
    mockUsePathname.mockReturnValue('/profile');

    renderCourses();

    await screen.findByText('General Chemistry');

    const profileLink = screen.getByRole('link', { name: 'My Profile' });
    const coursesLink = screen.getByRole('link', { name: 'Dashboard' });

    expect(profileLink.className).toContain('navItemActive');
    expect(coursesLink.className).not.toContain('navItemActive');
  });

  it.each(['/courses/created-course-1', '/course_dashboard'])(
    'keeps Courses active for course workspace route %s',
    async (pathname) => {
      mockUsePathname.mockReturnValue(pathname);

      renderCourses();

      await screen.findByText('General Chemistry');

      const coursesLink = screen.getByRole('link', { name: 'Dashboard' });

      expect(coursesLink.className).toContain('navItemActive');
    }
  );

  it('redirects to sign-in when the user is not authenticated after loading', async () => {
    mockUseUser.mockImplementation(() =>
      createClerkState({
        isSignedIn: false,
        user: null,
      })
    );
    mockUseAuth.mockImplementation(() =>
      createAuthState({
        isSignedIn: false,
      })
    );

    const { container } = renderCourses();

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith('/splash');
    });
    expect(container.firstChild).toBeNull();
  });

  it('signs off when the button is pressed', async () => {
    const signOutMock = jest.fn().mockResolvedValue(undefined);
    mockUseAuth.mockImplementation(() =>
      createAuthState({
        signOut: signOutMock,
      })
    );

    renderCourses();

    await screen.findByText('General Chemistry');

    const button = screen.getByRole('button', { name: 'Sign off' });
    fireEvent.click(button);

    expect(signOutMock).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Signing off…' })).toBeInTheDocument();

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith('/splash');
    });
  });

  it('reopens on the course tab last selected, across a remount', async () => {
    const { unmount } = renderCourses();
    await screen.findByText('General Chemistry');

    fireEvent.click(screen.getByRole('tab', { name: /Instructor/ }));
    expect(screen.getByRole('tab', { name: /Instructor/ })).toHaveAttribute('aria-selected', 'true');
    unmount();

    renderCourses();

    expect(await screen.findByRole('tab', { name: /Instructor/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Student/ })).toHaveAttribute('aria-selected', 'false');
  });

  it('joins a course by course code and refreshes the course list', async () => {
    renderCourses();

    await screen.findByText('General Chemistry');

    fireEvent.click(screen.getByTestId('join-course-card'));
    expect(await screen.findByRole('heading', { name: 'Join a course' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Course code'), {
      target: { value: 'chem-202' },
    });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Join course' }));

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith('/api/courses/join', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ code: 'chem-202' }),
      });
    });

    expect(await screen.findByText('You joined Analytical Chemistry.')).toBeInTheDocument();
    expect(mockFetch).toHaveBeenCalledWith('/api/courses/mine', {
      headers: { Accept: 'application/json' },
      credentials: 'include',
    });
  });
  it('hides create and duplicate controls when the account is not a course creator', async () => {
    const base = mockFetch.getMockImplementation()!;
    mockFetch.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const response = await base(input, init);
      if (String(input) !== '/api/courses/mine') return response;
      const body = await response.json();
      return { ok: true, json: async () => ({ ...body, canCreateCourse: false }) };
    });
    renderCourses();

    fireEvent.click(screen.getByRole('tab', { name: /Instructor/ }));
    expect(await screen.findByText('Created Course 1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create course' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Duplicate' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Created Course 1' }));
    const menu = screen.getByRole('menu', { name: 'Actions for Created Course 1' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent)
    ).toEqual(['Edit', 'Archive', 'Delete']);
  });

  describe('archived courses (issue #309)', () => {
    const ARCHIVED_AT = '2026-12-01T12:00:00.000Z';

    // Wrap the default fetch mock: archive some courses in /api/courses/mine and
    // answer the archive/delete endpoints.
    function withArchivedCourses(handlers: Record<string, () => unknown> = {}) {
      const base = mockFetch.getMockImplementation()!;
      mockFetch.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const key = `${init?.method ?? 'GET'} ${url}`;
        if (handlers[key]) return handlers[key]();
        const response = await base(input, init);
        if (url !== '/api/courses/mine') return response;
        const body = await response.json();
        body.created.courses[1].archivedAt = ARCHIVED_AT;
        body.enrolled.enrollments[1].course.archivedAt = ARCHIVED_AT;
        return { ok: true, json: async () => body };
      });
    }

    it('moves archived courses out of the role tabs into a greyed Archived tab', async () => {
      withArchivedCourses();
      renderCourses();

      expect(await screen.findByText('General Chemistry')).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
          'Student1',
          'Checker1',
          'Instructor1',
          'Archived2',
        ])
      );
      expect(screen.queryByText('Organic Chemistry')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: /Instructor/ }));
      expect(screen.getByText('Created Course 1')).toBeInTheDocument();
      expect(screen.queryByText('Created Course 2')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: /Archived/ }));
      expect(screen.getByRole('heading', { name: 'Archived courses' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open Created Course 2 (archived)' })).toHaveAttribute(
        'href',
        '/courses/created-course-2'
      );
      expect(screen.getByRole('link', { name: 'Open Organic Chemistry (archived)' })).toHaveAttribute(
        'href',
        '/course_dashboard?courseId=course-2'
      );
      expect(screen.getAllByText('Archived Dec 2026')).toHaveLength(2);
      expect(screen.queryByRole('button', { name: 'Join course' })).not.toBeInTheDocument();
    });

    it('hides the Archived tab when nothing is archived', async () => {
      renderCourses();

      expect(await screen.findByText('General Chemistry')).toBeInTheDocument();
      expect(screen.queryByRole('tab', { name: /Archived/ })).not.toBeInTheDocument();
    });

    it('archives a course from its card menu after confirming', async () => {
      const archive = jest.fn(() => ({ ok: true, status: 200, json: async () => ({ course: {} }) }));
      withArchivedCourses({ 'POST /api/courses/created-course-1/archive': archive });
      renderCourses();

      fireEvent.click(screen.getByRole('tab', { name: /Instructor/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Actions for Created Course 1' }));
      const menu = screen.getByRole('menu', { name: 'Actions for Created Course 1' });
      expect(
        within(menu)
          .getAllByRole('menuitem')
          .map((item) => item.textContent)
      ).toEqual(['Edit', 'Duplicate', 'Archive', 'Delete']);
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Archive' }));

      const dialog = screen.getByRole('dialog', { name: 'Archive Created Course 1?' });
      expect(dialog).toHaveTextContent('18 students keep their badges');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Archive course' }));

      await waitFor(() => expect(archive).toHaveBeenCalled());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('offers Archive when deleting a course that has student progress', async () => {
      const del = jest.fn(() => ({ ok: false, status: 409, json: async () => ({ error: 'has_progress' }) }));
      withArchivedCourses({ 'DELETE /api/courses/created-course-1': del });
      renderCourses();

      fireEvent.click(screen.getByRole('tab', { name: /Instructor/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Actions for Created Course 1' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
      fireEvent.click(
        within(screen.getByRole('dialog', { name: 'Delete Created Course 1?' })).getByRole('button', {
          name: 'Delete course',
        })
      );

      expect(await screen.findByRole('dialog', { name: 'Archive course instead?' })).toBeInTheDocument();
      expect(del).toHaveBeenCalledTimes(1);
    });

    it('unarchives from an archived card menu without a dialog', async () => {
      const unarchive = jest.fn(() => ({ ok: true, status: 200, json: async () => ({ course: {} }) }));
      withArchivedCourses({ 'DELETE /api/courses/created-course-2/archive': unarchive });
      renderCourses();

      await waitFor(() => expect(screen.getByRole('tab', { name: /Archived/ })).toBeInTheDocument());
      fireEvent.click(screen.getByRole('tab', { name: /Archived/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Actions for Created Course 2' }));
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Unarchive', 'Duplicate']);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Unarchive' }));

      await waitFor(() => expect(unarchive).toHaveBeenCalled());
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
