/** @jest-environment node */

import { NextRequest } from 'next/server';
import { currentUser } from '@clerk/nextjs/server';

jest.mock('@clerk/nextjs/server', () => ({
  currentUser: jest.fn(),
}));

const mockTx = {
  course: { findFirst: jest.fn() },
  badge: { create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), findMany: jest.fn() },
  lesson: { create: jest.fn(), updateMany: jest.fn() },
  lessonSkill: { createMany: jest.fn(), deleteMany: jest.fn() },
  lessonSegment: { create: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  lessonCheckpoint: { createMany: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  checkpointQuestion: { createMany: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
  badgeRequirement: {
    create: jest.fn(),
    findFirst: jest.fn(),
    findMany: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn(),
  },
  surveyPrompt: { create: jest.fn() },
  studentBadge: { createMany: jest.fn() },
  rubricGoal: { upsert: jest.fn(), deleteMany: jest.fn() },
  rubricSubgoal: {
    findMany: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    createMany: jest.fn(),
    deleteMany: jest.fn(),
  },
};

const mockPrisma = {
  user: { findUnique: jest.fn() },
  badge: { findMany: jest.fn() },
  badgeRequirement: { findFirst: async () => null },
  badgeRelation: { findMany: jest.fn(async (): Promise<unknown[]> => []) },
  $transaction: jest.fn((callback) => callback(mockTx)),
  __tx: mockTx,
};

jest.mock(
  '@/lib/prisma',
  () => ({
    __esModule: true,
    default: mockPrisma,
  }),
  { virtual: true }
);

jest.mock('../lib/prisma', () => ({
  __esModule: true,
  default: mockPrisma,
}));

const mockCurrentUser = currentUser as jest.MockedFunction<typeof currentUser>;

// Issue #309: copies used by an archived course are excluded from family sync.
const FROZEN_COPY = {
  requirements: { some: { lesson: { is: { course: { archivedAt: { not: null } } } } } },
};

function buildRequest(body: unknown) {
  return new NextRequest('http://localhost/api/badges', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function postBadge(body: unknown) {
  const { POST } = await import('../app/api/badges/route');
  return (await POST(buildRequest(body))) as Response;
}

async function patchBadge(body: unknown) {
  const { PATCH } = await import('../app/api/badges/route');
  return (await PATCH(buildRequest(body))) as Response;
}

async function getBadges() {
  const { GET } = await import('../app/api/badges/route');
  return (await GET(new NextRequest('http://localhost/api/badges'))) as Response;
}

describe('badge creation API', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser.mockResolvedValue({
      id: 'clerk-1',
      emailAddresses: [{ emailAddress: 'prof@example.edu' }],
    } as Awaited<ReturnType<typeof currentUser>>);
    mockPrisma.user.findUnique.mockResolvedValue({ id: 'instructor-1' });
    mockPrisma.__tx.course.findFirst.mockResolvedValue({
      id: 'course-1',
      lessons: [{ sortOrder: 2 }],
      enrollments: [{ studentId: 'student-1' }, { studentId: 'student-2' }],
    });
    mockPrisma.__tx.badge.create.mockResolvedValue({
      id: 'source-badge-1',
      slug: 'bunsen-burner-source',
      name: 'Bunsen Burner',
      description: 'Burner safety',
    });
    mockPrisma.__tx.lesson.create.mockResolvedValue({
      id: 'lesson-1',
      slug: 'bunsen-burner-abc12345-lesson',
      title: 'Burner lesson',
    });
    mockPrisma.__tx.lessonSkill.createMany.mockResolvedValue({ count: 2 });
    mockPrisma.__tx.lessonSkill.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.__tx.lessonSegment.create.mockResolvedValue({ id: 'segment-1' });
    mockPrisma.__tx.lessonSegment.findMany.mockResolvedValue([]);
    mockPrisma.__tx.lessonCheckpoint.createMany.mockResolvedValue({ count: 2 });
    mockPrisma.__tx.lessonCheckpoint.findMany.mockResolvedValue([
      { id: 'checkpoint-1', lessonId: 'lesson-1', sortOrder: 0 },
      { id: 'checkpoint-2', lessonId: 'lesson-1', sortOrder: 1 },
    ]);
    mockPrisma.__tx.lessonCheckpoint.updateMany.mockResolvedValue({ count: 1 });
    mockPrisma.__tx.checkpointQuestion.createMany.mockResolvedValue({ count: 2 });
    mockPrisma.__tx.checkpointQuestion.findMany.mockResolvedValue([]);
    mockPrisma.__tx.checkpointQuestion.updateMany.mockResolvedValue({ count: 0 });
    mockPrisma.__tx.badgeRequirement.create.mockResolvedValue({ id: 'requirement-1' });
    mockPrisma.__tx.badge.update.mockResolvedValue({
      id: 'badge-1',
      slug: 'updated-badge',
      name: 'Updated Badge',
      description: 'Updated description',
    });
    mockPrisma.__tx.badgeRequirement.findFirst.mockResolvedValue({
      id: 'requirement-1',
      lesson: { title: 'Existing lesson' },
    });
    mockPrisma.__tx.badgeRequirement.findMany.mockResolvedValue([{ lessonId: 'lesson-1' }]);
    mockPrisma.__tx.badge.findMany.mockResolvedValue([]);
    mockPrisma.__tx.rubricGoal.upsert.mockResolvedValue({ id: 'goal-1' });
    mockPrisma.__tx.rubricGoal.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.__tx.rubricSubgoal.findMany.mockResolvedValue([]);
    mockPrisma.__tx.rubricSubgoal.create.mockResolvedValue({ id: 'subgoal-1' });
    mockPrisma.__tx.rubricSubgoal.update.mockResolvedValue({ id: 'subgoal-1' });
    mockPrisma.__tx.rubricSubgoal.createMany.mockResolvedValue({ count: 1 });
    mockPrisma.__tx.rubricSubgoal.deleteMany.mockResolvedValue({ count: 0 });
  });

  it('creates badge, lesson, checkpoint question, and student badge rows for the course', async () => {
    mockPrisma.__tx.badge.create
      .mockResolvedValueOnce({
        id: 'source-badge-1',
        slug: 'bunsen-burner-source',
        name: 'Bunsen Burner',
        description: 'Burner safety',
      })
      .mockResolvedValueOnce({
        id: 'course-badge-1',
        slug: 'bunsen-burner-course',
        name: 'Bunsen Burner',
        description: 'Burner safety',
      });

    const response = await postBadge({
      courseId: 'course-1',
      badgeName: 'Bunsen Burner',
      badgeDescription: 'Burner safety',

      youtubeUrl: 'https://www.youtube.com/shorts/abc123def45',
      videoTitle: 'Burner lesson',
      videoLength: '00:20:00',
      skills: ['Inspect setup', 'Control flame'],
      checkpoints: [
        {
          title: 'Checkpoint 1',
          time: '00:03:00',
          points: 5,
          question: 'What should you check first?',
          options: ['Gas off', 'Gas on'],
          correctIndices: [0, 1],
          questions: [
            {
              question: 'What should you check first?',
              options: ['Gas off', 'Gas on'],
              correctIndices: [0, 1],
            },
            {
              question: 'What color should a steady flame be?',
              options: ['Orange', 'Blue', 'Yellow'],
              correctIndices: [1],
            },
          ],
          segmentLabel: 'Segment 1 Starts 00:00:00',
        },
        {
          title: 'Checkpoint 2',
          time: '00:05:00',
          points: 5,
          questionType: 'shortAnswer',
          question: 'What temperature range is acceptable?',
          numericAnswer: '42',
          numericRangeMin: '40',
          numericRangeMax: '45',
          segmentLabel: 'Segment 1 Starts 00:00:00',
        },
      ],
      rubricGoal: {
        name: 'Operate the burner safely',
        subgoals: [
          { text: 'Safe setup', passThreshold: 2, tasks: [{ text: 'Check the gas line', points: 2 }] },
          { text: 'Safe shutdown', passThreshold: 2, tasks: [{ text: 'Close the gas valve', points: 2 }] },
        ],
      },
    });

    expect(response.status).toBe(201);
    expect(mockPrisma.__tx.rubricGoal.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { badgeId: 'source-badge-1' },
        create: {
          badgeId: 'source-badge-1',
          name: 'Operate the burner safely',
          instructions: null,
        },
      })
    );
    expect(mockPrisma.__tx.rubricGoal.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { badgeId: 'course-badge-1' },
        create: {
          badgeId: 'course-badge-1',
          name: 'Operate the burner safely',
          instructions: null,
        },
      })
    );
    expect(mockPrisma.__tx.rubricSubgoal.deleteMany).toHaveBeenCalledWith({ where: { goalId: 'goal-1' } });
    expect(mockPrisma.__tx.rubricSubgoal.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          text: 'Safe setup',
          passThreshold: 2,
          sortOrder: 0,
          goalId: 'goal-1',
          tasks: { create: [expect.objectContaining({ text: 'Check the gas line', points: 2, sortOrder: 0 })] },
        }),
      })
    );
    expect(mockPrisma.__tx.rubricSubgoal.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          text: 'Safe shutdown',
          passThreshold: 2,
          sortOrder: 1,
          goalId: 'goal-1',
          tasks: { create: [expect.objectContaining({ text: 'Close the gas valve', points: 2, sortOrder: 0 })] },
        }),
      })
    );
    expect(mockPrisma.__tx.course.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'course-1', createdById: 'instructor-1' },
      })
    );
    expect(mockPrisma.__tx.badge.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Bunsen Burner',
          description: 'Burner safety',

          createdById: 'instructor-1',
        }),
      })
    );
    expect(mockPrisma.__tx.badge.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Bunsen Burner',
          sourceBadgeId: 'source-badge-1',
          createdById: 'instructor-1',
        }),
      })
    );
    expect(mockPrisma.__tx.lessonCheckpoint.createMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.__tx.lesson.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          title: 'Bunsen Burner',
        }),
      })
    );
    expect(mockPrisma.__tx.lessonSegment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          title: 'Burner lesson',
          videoUrl: 'https://www.youtube.com/shorts/abc123def45',
          thumbnailUrl: 'https://i.ytimg.com/vi/abc123def45/hqdefault.jpg',
        }),
      })
    );
    expect(mockPrisma.__tx.lessonSkill.createMany).toHaveBeenCalledWith({
      data: [
        { lessonId: 'lesson-1', sortOrder: 0, text: 'Inspect setup' },
        { lessonId: 'lesson-1', sortOrder: 1, text: 'Control flame' },
      ],
    });
    expect(mockPrisma.__tx.lessonCheckpoint.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          label: 'Checkpoint',
          meta: '2 questions',
          questionCount: 2,
        }),
      ]),
    });
    expect(mockPrisma.__tx.checkpointQuestion.createMany).toHaveBeenCalledTimes(1);
    const questionData = mockPrisma.__tx.checkpointQuestion.createMany.mock.calls[0][0].data as Array<{
      checkpointId: string;
      prompt: string;
      options: unknown;
      correctIndex: number | null;
    }>;
    expect(questionData).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkpointId: 'checkpoint-1',
          prompt: '<p>What should you check first?</p>',
          options: {
            type: 'multipleChoice',
            options: ['<p>Gas off</p>', '<p>Gas on</p>'],
            correctIndices: [0, 1],
          },
          correctIndex: 0,
        }),
        expect.objectContaining({
          checkpointId: 'checkpoint-1',
          sortOrder: 1,
          prompt: '<p>What color should a steady flame be?</p>',
          options: {
            type: 'multipleChoice',
            options: ['<p>Orange</p>', '<p>Blue</p>', '<p>Yellow</p>'],
            correctIndices: [1],
          },
          correctIndex: 1,
        }),
        expect.objectContaining({
          checkpointId: 'checkpoint-2',
          prompt: '<p>What temperature range is acceptable?</p>',
          options: {
            type: 'shortAnswer',
            expectedAnswer: 42,
            acceptedRange: { min: 40, max: 45 },
          },
          correctIndex: null,
        }),
      ])
    );
    expect(mockPrisma.__tx.studentBadge.createMany).toHaveBeenCalledWith({
      data: [
        { studentId: 'student-1', badgeId: 'course-badge-1', status: 'LEARNING' },
        { studentId: 'student-2', badgeId: 'course-badge-1', status: 'LEARNING' },
      ],
      skipDuplicates: true,
    });

    const body = await response.json();
    expect(body).toEqual(
      expect.objectContaining({
        message: 'Badge created successfully.',
        sourceBadgeId: 'source-badge-1',
        courseBadge: expect.objectContaining({ id: 'course-badge-1' }),
        studentBadgeCount: 2,
      })
    );
  });

  it('persists a custom passing threshold to the lesson row and the requirement summary', async () => {
    mockPrisma.__tx.badge.create
      .mockResolvedValueOnce({ id: 'source-badge-1', slug: 's', name: 'B', description: null })
      .mockResolvedValueOnce({ id: 'course-badge-1', slug: 'c', name: 'B', description: null });

    const response = await postBadge({
      courseId: 'course-1',
      badgeName: 'Threshold Badge',
      passingPercent: 55,
      rubricGoal: { name: 'Goal', subgoals: [{ text: 'Does the thing', points: 1 }] },
    });

    expect(response.status).toBe(201);
    // The lesson row (course copy) gets the chosen threshold instead of the schema default of 70.
    expect(mockPrisma.__tx.lesson.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ passingPercent: 55 }) })
    );
    // The source badge has no lesson row, so the threshold must round-trip via the summary JSON.
    const sourceSummary = JSON.parse(mockPrisma.__tx.badgeRequirement.create.mock.calls[0][0].data.summary);
    expect(sourceSummary.passingPercent).toBe(55);
  });

  it('clamps and defaults the passing threshold server-side', async () => {
    mockPrisma.__tx.badge.create
      .mockResolvedValueOnce({ id: 'source-badge-1', slug: 's', name: 'B', description: null })
      .mockResolvedValueOnce({ id: 'course-badge-1', slug: 'c', name: 'B', description: null });

    // Out-of-range value is clamped to 100; an omitted value would default to 70.
    const response = await postBadge({
      courseId: 'course-1',
      badgeName: 'Threshold Badge',
      passingPercent: 250,
      rubricGoal: { name: 'Goal', subgoals: [{ text: 'Does the thing', points: 1 }] },
    });

    expect(response.status).toBe(201);
    expect(mockPrisma.__tx.lesson.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ passingPercent: 100 }) })
    );
  });

  it('creates an independent badge when course id is missing', async () => {
    const response = await postBadge({
      badgeName: 'Independent Badge',
      badgeDescription: 'Reusable credential',
      rubricGoal: {
        name: 'Demonstrate the skill',
        subgoals: [{ text: 'Student demonstrates the skill.', points: 1 }],
      },
    });

    expect(response.status).toBe(201);
    expect(mockPrisma.__tx.course.findFirst).not.toHaveBeenCalled();
    expect(mockPrisma.__tx.lesson.create).not.toHaveBeenCalled();
    expect(mockPrisma.__tx.badge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          createdById: 'instructor-1',
        }),
      })
    );
    expect(mockPrisma.__tx.studentBadge.createMany).not.toHaveBeenCalled();

    const body = await response.json();
    expect(body).toEqual(
      expect.objectContaining({
        message: 'Badge created successfully.',
        lesson: null,
        courseBadge: null,
        sourceBadgeId: 'source-badge-1',
        assignedToCourseId: null,
        studentBadgeCount: 0,
      })
    );
  });

  it('persists the authored assessment policy onto the badge, clamped', async () => {
    const response = await postBadge({
      badgeName: 'Policy Badge',
      badgeDescription: 'Has a reassessment policy',
      reassessmentLimit: 2,
      // Out of the 0–14 range: server clamps to 14.
      cooldownDays: 30,
      reassessmentRequired: true,
      rubricGoal: {
        name: 'Demonstrate the skill',
        subgoals: [{ text: 'Student demonstrates the skill.', points: 1 }],
      },
    });

    expect(response.status).toBe(201);
    expect(mockPrisma.__tx.badge.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reassessmentLimit: 2,
          cooldownDays: 14,
          reassessmentRequired: true,
        }),
      })
    );
  });

  it('omits policy fields the author left unset (so they inherit the system default)', async () => {
    const response = await postBadge({
      badgeName: 'No Policy Badge',
      rubricGoal: {
        name: 'Demonstrate the skill',
        subgoals: [{ text: 'Student demonstrates the skill.', points: 1 }],
      },
    });

    expect(response.status).toBe(201);
    const createData = mockPrisma.__tx.badge.create.mock.calls[0][0].data;
    expect(createData).not.toHaveProperty('reassessmentLimit');
    expect(createData).not.toHaveProperty('cooldownDays');
    expect(createData).not.toHaveProperty('reassessmentRequired');
  });

  it('returns all badges for the badges tab', async () => {
    mockPrisma.badge.findMany.mockResolvedValue([
      {
        id: 'badge-1',
        slug: 'bunsen-burner-badge',
        name: 'Bunsen Burner Badge',
        description: 'Prove safe usage and understanding of flame control.',

        createdAt: new Date('2025-02-20T17:00:00.000Z'),
        rubricGoal: {
          id: 'goal-1',
          name: 'Use the burner safely.',
          subgoals: [
            {
              id: 'subgoal-1',
              text: 'Light the burner correctly.',
              passThreshold: 4,
              sortOrder: 0,
              tasks: [{ id: 'task-1', text: 'Ignite on the first try.', points: 4, sortOrder: 0 }],
            },
          ],
        },
        requirements: [
          {
            id: 'requirement-1',
            summary: JSON.stringify({
              skills: [],
            }),
            lesson: {
              id: 'lesson-1',
              title: 'Bunsen Burners',
              course: {
                id: 'course-1',
                title: 'Chem 101: Safety Foundations',
              },
            },
          },
        ],
        _count: {
          studentProgress: 2,
        },
      },
    ]);

    const response = await getBadges();

    expect(response.status).toBe(200);
    expect(mockPrisma.badge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          sourceBadgeId: null,
          OR: [{ createdById: 'instructor-1' }, { createdById: null }],
        },
        orderBy: { createdAt: 'desc' },
      })
    );

    const body = await response.json();
    expect(body).toEqual({
      count: 1,
      relationEdges: [],
      badges: [
        expect.objectContaining({
          id: 'badge-1',
          name: 'Bunsen Burner Badge',
          assignedStudentCount: 2,
          createdAt: '2025-02-20T17:00:00.000Z',
          rubricGoal: expect.objectContaining({
            name: 'Use the burner safely.',
            subgoals: [
              expect.objectContaining({
                text: 'Light the burner correctly.',
                passThreshold: 4,
                tasks: [expect.objectContaining({ text: 'Ignite on the first try.', points: 4 })],
              }),
            ],
          }),
          requirements: [
            expect.objectContaining({
              displayText: 'Use the burner safely.',
            }),
          ],
        }),
      ],
    });
  });

  it('returns the authored assessment policy so the editor rehydrates it (not defaults)', async () => {
    // Regression: the GET fetch/select dropped these fields, so the editor loaded
    // 0/0/false and a subsequent save overwrote the stored policy in the DB.
    mockPrisma.badge.findMany.mockResolvedValue([
      {
        id: 'badge-1',
        slug: 'bunsen-burner-badge',
        name: 'Bunsen Burner Badge',
        description: null,
        reassessmentLimit: 3,
        cooldownDays: 7,
        reassessmentRequired: true,
        createdAt: new Date('2025-02-20T17:00:00.000Z'),
        rubricGoal: null,
        requirements: [],
        _count: { studentProgress: 0 },
      },
    ]);

    const response = await getBadges();
    expect(response.status).toBe(200);

    // The Prisma select must actually request the policy columns.
    expect(mockPrisma.badge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          reassessmentLimit: true,
          cooldownDays: true,
          reassessmentRequired: true,
        }),
      })
    );

    const body = await response.json();
    expect(body.badges[0]).toEqual(
      expect.objectContaining({
        reassessmentLimit: 3,
        cooldownDays: 7,
        reassessmentRequired: true,
      })
    );
  });

  it('updates badge details and stores clean rubric metadata', async () => {
    const response = await patchBadge({
      id: 'badge-1',
      badgeName: 'Updated Badge',
      badgeDescription: 'Updated description',

      skills: ['Updated skill'],
      passingPercent: 65,
      rubricGoal: {
        name: 'Updated goal',
        subgoals: [
          { text: 'First subgoal', passThreshold: 1, tasks: [{ text: 'First task', points: 1 }] },
          { text: 'Second subgoal', passThreshold: 2, tasks: [{ text: 'Second task', points: 2 }] },
        ],
      },
      checkpoints: [
        {
          title: 'Checkpoint 1',
          question: null,
          options: ['', '', '', ''],
          correctIndices: [0],
        },
      ],
    });

    expect(response.status).toBe(200);
    expect(mockPrisma.__tx.badge.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'badge-1', createdById: 'instructor-1' },
        data: expect.objectContaining({
          name: 'Updated Badge',
          description: 'Updated description',
        }),
      })
    );
    expect(mockPrisma.__tx.badge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ id: 'badge-1' }, { sourceBadgeId: 'badge-1' }],
          NOT: [{ id: 'badge-1' }, FROZEN_COPY],
        },
        data: expect.objectContaining({
          name: 'Updated Badge',
          description: 'Updated description',
        }),
      })
    );
    expect(mockPrisma.__tx.badgeRequirement.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'requirement-1' },
        data: {
          summary: expect.any(String),
        },
      })
    );

    const updateCall = mockPrisma.__tx.badgeRequirement.update.mock.calls[0][0];
    const storedSummary = JSON.parse(updateCall.data.summary);
    expect(storedSummary.lessonTitle).toBe('Updated Badge');
    // The edited threshold round-trips through the summary and updates the lesson row.
    expect(storedSummary.passingPercent).toBe(65);
    // The rubric moved to the RubricGoal/RubricSubgoal tables in version 3.
    expect(storedSummary.version).toBe(3);
    expect(storedSummary.rubricItems).toBeUndefined();
    expect(storedSummary.gradingCriteria).toBeUndefined();
    expect(storedSummary.checkpoints).toEqual([]);
    expect(mockPrisma.__tx.rubricGoal.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { badgeId: 'badge-1' },
        update: { name: 'Updated goal', instructions: null },
      })
    );
    expect(mockPrisma.__tx.rubricSubgoal.deleteMany).toHaveBeenCalledWith({ where: { goalId: 'goal-1' } });
    expect(mockPrisma.__tx.rubricSubgoal.create).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({
          text: 'First subgoal',
          passThreshold: 1,
          sortOrder: 0,
          goalId: 'goal-1',
          tasks: { create: [expect.objectContaining({ text: 'First task', points: 1, sortOrder: 0 })] },
        }),
      })
    );
    expect(mockPrisma.__tx.rubricSubgoal.create).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({
          text: 'Second subgoal',
          passThreshold: 2,
          sortOrder: 1,
          goalId: 'goal-1',
          tasks: { create: [expect.objectContaining({ text: 'Second task', points: 2, sortOrder: 0 })] },
        }),
      })
    );
    expect(mockPrisma.__tx.lesson.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          title: 'Updated Badge',
          passingPercent: 65,
        }),
      })
    );
    expect(mockPrisma.__tx.lessonSkill.deleteMany).toHaveBeenCalledWith({
      where: { lessonId: { in: ['lesson-1'] } },
    });
    expect(mockPrisma.__tx.lessonSkill.createMany).toHaveBeenCalledWith({
      data: [{ lessonId: 'lesson-1', sortOrder: 0, text: 'Updated skill' }],
    });
  });

  it('syncs a course copy owned by a different instructor when the source badge is edited', async () => {
    // badge-1 is the source badge being edited; course-copy-1 is a copy of it
    // imported into another instructor's course (createdById differs from the editor).
    mockPrisma.__tx.badge.findMany.mockResolvedValue([{ id: 'course-copy-1' }]);
    mockPrisma.__tx.badgeRequirement.findMany.mockResolvedValue([{ lessonId: 'lesson-1' }, { lessonId: 'lesson-2' }]);

    const response = await patchBadge({
      id: 'badge-1',
      badgeName: 'Updated Badge',
      badgeDescription: 'Updated description',
    });

    expect(response.status).toBe(200);
    expect(mockPrisma.__tx.badge.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ id: 'badge-1' }, { sourceBadgeId: 'badge-1' }],
          NOT: [{ id: 'badge-1' }, FROZEN_COPY],
        },
      })
    );
    expect(mockPrisma.__tx.badge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [{ id: 'badge-1' }, { sourceBadgeId: 'badge-1' }],
          NOT: [{ id: 'badge-1' }, FROZEN_COPY],
        },
      })
    );
    expect(mockPrisma.__tx.badgeRequirement.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { badgeId: { in: ['course-copy-1'] } },
      })
    );
    // No rubricGoal in the payload => the rubric is removed across the family.
    expect(mockPrisma.__tx.rubricGoal.deleteMany).toHaveBeenCalledWith({ where: { badgeId: 'badge-1' } });
    expect(mockPrisma.__tx.rubricGoal.deleteMany).toHaveBeenCalledWith({ where: { badgeId: 'course-copy-1' } });
  });

  it('keeps checkpoint/question sync round-trips independent of family size', async () => {
    // Regression for the timeout a large course-copy family used to trigger: the
    // sync used to upsert once per (lesson x checkpoint x question), sequentially.
    // With 25 lessons in the family it should still take one round-trip per
    // checkpoint/question, not one per lesson.
    const lessonIds = Array.from({ length: 25 }, (_, i) => `lesson-${i}`);
    mockPrisma.__tx.badgeRequirement.findMany.mockResolvedValue(lessonIds.map((lessonId) => ({ lessonId })));
    mockPrisma.__tx.lessonCheckpoint.findMany.mockImplementation(({ where }) =>
      Promise.resolve(
        where.lessonId.in.flatMap((lessonId: string) =>
          where.sortOrder.in.map((sortOrder: number) => ({ id: `${lessonId}-cp${sortOrder}`, lessonId, sortOrder }))
        )
      )
    );
    mockPrisma.__tx.checkpointQuestion.findMany.mockImplementation(({ where }) =>
      Promise.resolve(
        where.checkpointId.in.flatMap((checkpointId: string) =>
          where.sortOrder.in.map((sortOrder: number) => ({ checkpointId, sortOrder }))
        )
      )
    );

    const response = await patchBadge({
      id: 'badge-1',
      badgeName: 'Updated Badge',
      checkpoints: [
        { title: 'Checkpoint 1', questions: [{ question: 'Q1?', options: ['A', 'B'], correctIndices: [0] }] },
        { title: 'Checkpoint 2', questions: [{ question: 'Q2?', options: ['C', 'D'], correctIndices: [1] }] },
      ],
    });

    expect(response.status).toBe(200);
    // Every checkpoint/question already exists for every lesson, so nothing new is created.
    expect(mockPrisma.__tx.lessonCheckpoint.createMany).not.toHaveBeenCalled();
    expect(mockPrisma.__tx.checkpointQuestion.createMany).not.toHaveBeenCalled();
    // One updateMany per checkpoint (2), not per (lesson x checkpoint) (would be 50).
    expect(mockPrisma.__tx.lessonCheckpoint.updateMany).toHaveBeenCalledTimes(2);
    // One updateMany per (checkpoint x question) (2), not per (lesson x checkpoint x question) (50).
    expect(mockPrisma.__tx.checkpointQuestion.updateMany).toHaveBeenCalledTimes(2);
  });

  it('syncs edited checkpoint questions into lesson question rows', async () => {
    const response = await patchBadge({
      id: 'badge-1',
      badgeName: 'Updated Badge',
      badgeDescription: 'Updated description',
      checkpoints: [
        {
          title: 'Checkpoint 1',
          time: '00:02:00',
          questions: [
            {
              question: 'First question?',
              questionType: 'multipleChoice',
              options: ['One', 'Two'],
              correctIndices: [0],
            },
            {
              question: 'Second question?',
              questionType: 'multipleChoice',
              options: ['Red', 'Blue'],
              correctIndices: [1],
            },
          ],
        },
      ],
    });

    expect(response.status).toBe(200);
    // The checkpoint row already exists (default findMany mock), so it's synced via
    // a batched updateMany rather than a per-lesson upsert.
    expect(mockPrisma.__tx.lessonCheckpoint.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { lessonId: { in: ['lesson-1'] }, sortOrder: 0 },
        data: expect.objectContaining({
          questionCount: 2,
          meta: '2 questions',
        }),
      })
    );
    // No existing questions (default findMany mock returns []), so both are batch-created...
    expect(mockPrisma.__tx.checkpointQuestion.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          checkpointId: 'checkpoint-1',
          sortOrder: 1,
          prompt: '<p>Second question?</p>',
          options: {
            type: 'multipleChoice',
            options: ['<p>Red</p>', '<p>Blue</p>'],
            correctIndices: [1],
          },
          correctIndex: 1,
        }),
      ]),
    });
    // ...and then also synced via the batched per-question updateMany (harmless on a fresh
    // row, and what keeps a family of course copies in sync on subsequent edits).
    expect(mockPrisma.__tx.checkpointQuestion.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { checkpointId: { in: ['checkpoint-1'] }, sortOrder: 1 },
        data: expect.objectContaining({
          prompt: '<p>Second question?</p>',
          correctIndex: 1,
        }),
      })
    );
  });
});
