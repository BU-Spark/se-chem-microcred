import { BadgeRelationType, BadgeStatus, Prisma } from '@prisma/client';

import {
  BadgeEdge,
  RelationDirection,
  formatBadgeNameList,
  isPrerequisiteLocked,
  resolveEarnedThrough,
  validateRelationSet,
} from '@/lib/badgeRelations';

// Relation arrows live between badge family roots (templates). A course never
// stores its own arrows: its copy of B requires (or is earned by) its copy of A
// because both share roots joined by an arrow.
//
// PREREQUISITE invariant, kept by import, wizard save and unassign: a course
// always contains every direct prerequisite of each of its badges. SATISFIES has
// no such invariant: a badge earns its targets only where they share a course.

// PrismaClient is assignable to TransactionClient, so these accept either.
type Db = Prisma.TransactionClient;

export type BadgeRef = { id: string; name: string };

export type CourseMissingPrereqs = {
  courseId: string;
  title: string;
  missing: BadgeRef[];
};

export type PrerequisiteStatus = {
  requires: BadgeRef[];
  unmet: BadgeRef[];
  started: boolean;
  locked: boolean;
};

// The side of the edited badge each relation type is authored from: a badge lists
// its prerequisites (incoming) and the badges it earns (outgoing).
const RELATION_DIRECTION: Record<BadgeRelationType, RelationDirection> = {
  PREREQUISITE: 'incoming',
  SATISFIES: 'outgoing',
};

// Thrown inside a transaction so the whole save rolls back; routes turn it into
// a JSON error with the extra detail (e.g. which courses block the save).
export class BadgeRelationError extends Error {
  status: number;
  details?: Record<string, unknown>;

  constructor(message: string, status: number, details?: Record<string, unknown>) {
    super(message);
    this.name = 'BadgeRelationError';
    this.status = status;
    this.details = details;
  }
}

export function resolveFamilyRootId(badge: { id: string; sourceBadgeId: string | null }) {
  return badge.sourceBadgeId ?? badge.id;
}

export type RelationEdge = BadgeEdge & { type: BadgeRelationType };

export async function loadRelationEdges(db: Db, type?: BadgeRelationType): Promise<RelationEdge[]> {
  return db.badgeRelation.findMany({
    where: type ? { type } : {},
    select: { type: true, fromBadgeId: true, toBadgeId: true },
  });
}

// Each root's related badges of one type, in a stable order: its prerequisites
// for PREREQUISITE, the badges it earns for SATISFIES.
export async function loadRelationsByRoot(db: Db, rootIds: string[], type: BadgeRelationType) {
  const byRoot = new Map<string, BadgeRef[]>();
  if (rootIds.length === 0) return byRoot;

  const incoming = RELATION_DIRECTION[type] === 'incoming';
  const relations = await db.badgeRelation.findMany({
    where: incoming ? { type, toBadgeId: { in: rootIds } } : { type, fromBadgeId: { in: rootIds } },
    orderBy: { createdAt: 'asc' },
    select: {
      fromBadgeId: true,
      toBadgeId: true,
      fromBadge: { select: { id: true, name: true } },
      toBadge: { select: { id: true, name: true } },
    },
  });

  for (const relation of relations) {
    const rootId = incoming ? relation.toBadgeId : relation.fromBadgeId;
    const list = byRoot.get(rootId) ?? [];
    list.push(incoming ? relation.fromBadge : relation.toBadge);
    byRoot.set(rootId, list);
  }
  return byRoot;
}

export type CourseBadge = { badgeId: string; rootId: string; name: string; lessonIds: string[] };

// Each course's badges keyed by family root. Course membership is
// Badge -> BadgeRequirement -> Lesson.courseId, as everywhere else.
export async function loadCourseBadges(db: Db, courseIds: string[]) {
  const byCourse = new Map<string, Map<string, CourseBadge>>();
  if (courseIds.length === 0) return byCourse;

  const requirements = await db.badgeRequirement.findMany({
    where: { lesson: { courseId: { in: courseIds } } },
    select: {
      lessonId: true,
      lesson: { select: { courseId: true } },
      badge: { select: { id: true, name: true, sourceBadgeId: true } },
    },
  });

  for (const requirement of requirements) {
    if (!requirement.lesson || !requirement.lessonId) continue;
    const courseBadges = byCourse.get(requirement.lesson.courseId) ?? new Map<string, CourseBadge>();
    const rootId = resolveFamilyRootId(requirement.badge);
    const existing = courseBadges.get(rootId);
    if (existing) {
      if (!existing.lessonIds.includes(requirement.lessonId)) existing.lessonIds.push(requirement.lessonId);
    } else {
      courseBadges.set(rootId, {
        badgeId: requirement.badge.id,
        rootId,
        name: requirement.badge.name,
        lessonIds: [requirement.lessonId],
      });
    }
    byCourse.set(requirement.lesson.courseId, courseBadges);
  }
  return byCourse;
}

// A course's badges plus the SATISFIES arrows between them (root ids, oldest
// first). Arrows reaching outside the course are dropped: a badge only earns its
// targets where they share a course.
export async function loadCourseSatisfiesEdges(db: Db, courseId: string) {
  const courseBadges = (await loadCourseBadges(db, [courseId])).get(courseId) ?? new Map<string, CourseBadge>();
  const roots = [...courseBadges.keys()];
  const edges: BadgeEdge[] =
    roots.length > 0
      ? await db.badgeRelation.findMany({
          where: { type: BadgeRelationType.SATISFIES, fromBadgeId: { in: roots }, toBadgeId: { in: roots } },
          orderBy: { createdAt: 'asc' },
          select: { fromBadgeId: true, toBadgeId: true },
        })
      : [];
  return { courseBadges, edges };
}

// Issue #318: how each student holds badgeId when another badge in the course can
// earn it: "Self", or the name of the badge they completed. Null when nothing in
// the course earns badgeId, so callers can leave the column out.
export async function loadEarnedVia(
  db: Db,
  { courseId, badgeId, studentIds }: { courseId: string; badgeId: string; studentIds: string[] }
) {
  const { courseBadges, edges } = await loadCourseSatisfiesEdges(db, courseId);
  const rootId = [...courseBadges.values()].find((badge) => badge.badgeId === badgeId)?.rootId;
  if (!rootId || !edges.some((edge) => edge.toBadgeId === rootId)) return null;

  const earnedVia = new Map<string, string>();
  if (studentIds.length === 0) return earnedVia;

  const awards = await db.studentBadge.findMany({
    where: {
      studentId: { in: studentIds },
      badgeId: { in: [...courseBadges.values()].map((badge) => badge.badgeId) },
      satisfiedByBadgeId: { not: null },
    },
    select: { studentId: true, badgeId: true, satisfiedByBadgeId: true, satisfiedBy: { select: { name: true } } },
  });
  const awardedBy = new Map(awards.map((award) => [`${award.studentId}:${award.badgeId}`, award.satisfiedByBadgeId]));
  const nameById = new Map(
    awards.flatMap((award) =>
      award.satisfiedByBadgeId && award.satisfiedBy ? [[award.satisfiedByBadgeId, award.satisfiedBy.name] as const] : []
    )
  );

  for (const studentId of studentIds) {
    const sourceId = resolveEarnedThrough(badgeId, (id) => awardedBy.get(`${studentId}:${id}`));
    earnedVia.set(studentId, sourceId === badgeId ? 'Self' : (nameById.get(sourceId) ?? ''));
  }
  return earnedVia;
}

// Prerequisites of rootId that the course does not contain. Import uses this to
// refuse adding a badge before its prerequisites.
export async function findMissingPrereqsForCourse(db: Db, courseId: string, rootId: string) {
  const prereqs = (await loadRelationsByRoot(db, [rootId], BadgeRelationType.PREREQUISITE)).get(rootId) ?? [];
  if (prereqs.length === 0) return [];

  const courseBadges = (await loadCourseBadges(db, [courseId])).get(courseId) ?? new Map();
  return prereqs.filter((prereq) => !courseBadges.has(prereq.id));
}

// Courses that already contain a copy of rootId but lack one of prereqRootIds.
// The wizard refuses a save that would leave students in those courses locked.
export async function findCoursesMissingPrereqs(
  db: Db,
  rootId: string,
  prereqs: BadgeRef[]
): Promise<CourseMissingPrereqs[]> {
  if (prereqs.length === 0) return [];

  // Archived courses are read-only (issue #309): nobody there can start a badge,
  // so a missing prerequisite can't lock anyone out.
  const placements = await db.badgeRequirement.findMany({
    where: {
      badge: { OR: [{ id: rootId }, { sourceBadgeId: rootId }] },
      lesson: { is: { course: { archivedAt: null } } },
    },
    select: { lesson: { select: { course: { select: { id: true, title: true } } } } },
  });

  const courses = new Map<string, string>();
  for (const placement of placements) {
    if (placement.lesson) courses.set(placement.lesson.course.id, placement.lesson.course.title);
  }
  if (courses.size === 0) return [];

  const courseBadges = await loadCourseBadges(db, [...courses.keys()]);
  const result: CourseMissingPrereqs[] = [];
  for (const [courseId, title] of courses) {
    const present = courseBadges.get(courseId) ?? new Map();
    const missing = prereqs.filter((prereq) => !present.has(prereq.id));
    if (missing.length > 0) result.push({ courseId, title, missing });
  }
  return result;
}

// Badges in the course that require the given root. Unassign refuses to remove a
// badge while one of these is still in the course.
export async function findCourseDependents(db: Db, courseId: string, rootId: string) {
  const relations = await db.badgeRelation.findMany({
    where: { type: BadgeRelationType.PREREQUISITE, fromBadgeId: rootId },
    select: { toBadgeId: true },
  });
  if (relations.length === 0) return [];

  const courseBadges = (await loadCourseBadges(db, [courseId])).get(courseId) ?? new Map<string, CourseBadge>();
  return relations
    .map((relation) => courseBadges.get(relation.toBadgeId))
    .filter((badge): badge is CourseBadge => Boolean(badge))
    .map((badge) => ({ id: badge.badgeId, name: badge.name }));
}

const RELATION_COPY: Record<
  BadgeRelationType,
  { missing: string; library: string; self: string; cycle: (name: string) => string }
> = {
  PREREQUISITE: {
    missing: 'One of the selected prerequisite badges no longer exists.',
    library: 'You can only require badges from your badge library.',
    self: 'A badge cannot be its own prerequisite.',
    cycle: (name) =>
      `${name} already requires this badge, directly or through another badge, so it cannot also be its prerequisite.`,
  },
  SATISFIES: {
    missing: 'One of the selected badges to earn no longer exists.',
    library: 'You can only award badges from your badge library.',
    self: 'A badge cannot earn itself.',
    cycle: (name) =>
      `${name} already earns this badge, directly or through another badge, so this badge cannot also earn it.`,
  },
};

// Replaces rootId's relations of one type with ids (any family member's id is
// accepted and resolved to its root). undefined means "leave untouched". Returns
// the roots added and removed so callers can react (e.g. re-award SATISFIES).
export async function syncBadgeRelations(
  db: Db,
  {
    rootId,
    editorId,
    type,
    ids,
  }: { rootId: string; editorId: string; type: BadgeRelationType; ids: string[] | undefined }
) {
  if (ids === undefined) return { added: [] as string[], removed: [] as string[] };

  const copy = RELATION_COPY[type];
  const direction = RELATION_DIRECTION[type];
  const requested = ids.length
    ? await db.badge.findMany({
        where: { id: { in: ids } },
        select: { id: true, sourceBadgeId: true },
      })
    : [];
  if (requested.length !== new Set(ids).size) {
    throw new BadgeRelationError(copy.missing, 400);
  }

  const nextRootIds = [...new Set(requested.map(resolveFamilyRootId))];
  const roots = nextRootIds.length
    ? await db.badge.findMany({
        where: { id: { in: nextRootIds }, sourceBadgeId: null, OR: [{ createdById: editorId }, { createdById: null }] },
        select: { id: true, name: true },
      })
    : [];
  if (roots.length !== nextRootIds.length) {
    throw new BadgeRelationError(copy.library, 400);
  }
  const nameById = new Map(roots.map((root) => [root.id, root.name]));

  const validation = validateRelationSet(await loadRelationEdges(db, type), rootId, nextRootIds, direction);
  if (!validation.ok) {
    const name = nameById.get(validation.badgeId) ?? 'That badge';
    const message =
      validation.reason === 'CYCLE'
        ? copy.cycle(name)
        : validation.reason === 'SELF'
          ? copy.self
          : `${name} is listed more than once.`;
    throw new BadgeRelationError(message, 400);
  }

  // The other end of each of rootId's existing arrows on the edited side.
  const otherEnd = (relation: { fromBadgeId: string; toBadgeId: string }) =>
    direction === 'incoming' ? relation.fromBadgeId : relation.toBadgeId;
  const current = await db.badgeRelation.findMany({
    where: direction === 'incoming' ? { type, toBadgeId: rootId } : { type, fromBadgeId: rootId },
    select: { fromBadgeId: true, toBadgeId: true },
  });
  const currentIds = new Set(current.map(otherEnd));
  const added = nextRootIds.filter((id) => !currentIds.has(id));
  const removed = [...currentIds].filter((id) => !nextRootIds.includes(id));

  if (type === BadgeRelationType.PREREQUISITE) {
    const blocked = await findCoursesMissingPrereqs(
      db,
      rootId,
      added.map((id) => ({ id, name: nameById.get(id) ?? '' }))
    );
    if (blocked.length > 0) {
      const first = blocked[0];
      const more = blocked.length > 1 ? ` (and ${blocked.length - 1} more course${blocked.length > 2 ? 's' : ''})` : '';
      throw new BadgeRelationError(
        `Add ${formatBadgeNameList(first.missing.map((badge) => badge.name))} to ${first.title}${more} before requiring it, or students there would be locked out of this badge.`,
        409,
        { courses: blocked }
      );
    }
  }

  const edge = (otherId: string) =>
    direction === 'incoming'
      ? { fromBadgeId: otherId, toBadgeId: rootId }
      : { fromBadgeId: rootId, toBadgeId: otherId };
  if (removed.length > 0) {
    await db.badgeRelation.deleteMany({
      where:
        direction === 'incoming'
          ? { type, toBadgeId: rootId, fromBadgeId: { in: removed } }
          : { type, fromBadgeId: rootId, toBadgeId: { in: removed } },
    });
  }
  if (added.length > 0) {
    await db.badgeRelation.createMany({
      data: added.map((otherId) => ({ type, ...edge(otherId) })),
      skipDuplicates: true,
    });
  }

  return { added, removed };
}

// Per-student lock state for course badges (by course copy id). Computed live,
// never stored, so resetting A re-locks B for anyone who has not started B.
export async function getPrerequisiteStatusForStudent(
  db: Db,
  { studentId, courseId, badgeIds }: { studentId: string; courseId: string; badgeIds: string[] }
) {
  const statuses = new Map<string, PrerequisiteStatus>();
  if (badgeIds.length === 0) return statuses;

  const courseBadges = (await loadCourseBadges(db, [courseId])).get(courseId) ?? new Map<string, CourseBadge>();
  const requested = [...courseBadges.values()].filter((badge) => badgeIds.includes(badge.badgeId));
  const prereqsByRoot = await loadRelationsByRoot(
    db,
    requested.map((badge) => badge.rootId),
    BadgeRelationType.PREREQUISITE
  );

  const withPrereqs = requested.filter((badge) => (prereqsByRoot.get(badge.rootId) ?? []).length > 0);
  if (withPrereqs.length === 0) {
    for (const badge of requested) {
      statuses.set(badge.badgeId, { requires: [], unmet: [], started: false, locked: false });
    }
    return statuses;
  }

  const prereqCopyIds = withPrereqs.flatMap((badge) =>
    (prereqsByRoot.get(badge.rootId) ?? [])
      .map((prereq) => courseBadges.get(prereq.id)?.badgeId)
      .filter((id): id is string => Boolean(id))
  );
  const [studentBadges, progress] = await Promise.all([
    db.studentBadge.findMany({
      where: { studentId, badgeId: { in: [...new Set([...prereqCopyIds, ...withPrereqs.map((b) => b.badgeId)])] } },
      select: { badgeId: true, status: true, qevWaivedAt: true },
    }),
    db.lessonProgress.findMany({
      where: { studentId, lessonId: { in: withPrereqs.flatMap((badge) => badge.lessonIds) } },
      select: { lessonId: true },
    }),
  ]);
  const studentBadgeById = new Map(studentBadges.map((row) => [row.badgeId, row]));
  const startedLessons = new Set(progress.map((row) => row.lessonId));

  for (const badge of requested) {
    // Show the course copy's name; a prerequisite missing from the course (should
    // not happen, see invariant) stays unmet so the lock errs on the strict side.
    const requires = (prereqsByRoot.get(badge.rootId) ?? []).map((prereq) => {
      const copy = courseBadges.get(prereq.id);
      return copy ? { id: copy.badgeId, name: copy.name } : prereq;
    });
    const unmet = requires.filter((prereq) => studentBadgeById.get(prereq.id)?.status !== BadgeStatus.COMPLETED);
    const own = studentBadgeById.get(badge.badgeId);
    const started =
      badge.lessonIds.some((lessonId) => startedLessons.has(lessonId)) ||
      (own !== undefined && (own.status !== BadgeStatus.LEARNING || own.qevWaivedAt !== null));

    statuses.set(badge.badgeId, {
      requires,
      unmet,
      started,
      locked: isPrerequisiteLocked({ unmetCount: unmet.length, started }),
    });
  }
  return statuses;
}

// Server gate for the student lesson routes: returns the badges still needed when
// the lesson's badge is locked behind a prerequisite, otherwise null.
export async function findLessonPrerequisiteLock(
  db: Db,
  { studentId, lessonId }: { studentId: string; lessonId: string }
) {
  const lesson = await db.lesson.findUnique({
    where: { id: lessonId },
    select: { courseId: true, badgeRequirements: { select: { badgeId: true } } },
  });
  if (!lesson || lesson.badgeRequirements.length === 0) return null;

  const statuses = await getPrerequisiteStatusForStudent(db, {
    studentId,
    courseId: lesson.courseId,
    badgeIds: lesson.badgeRequirements.map((requirement) => requirement.badgeId),
  });
  for (const status of statuses.values()) {
    if (status.locked) return status.unmet;
  }
  return null;
}

export function prerequisiteLockResponseBody(unmet: BadgeRef[]) {
  return {
    error: `Complete ${formatBadgeNameList(unmet.map((badge) => badge.name))} first.`,
    requires: unmet,
  };
}
