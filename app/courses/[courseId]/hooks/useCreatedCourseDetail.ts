'use client';

import { useCallback, useEffect, useState } from 'react';

type CourseContact = {
  id: string;
  type: 'INSTRUCTOR' | 'CHECKER';
  name: string;
  email: string;
  avatarUrl: string | null;
  avatarBase: string | null;
};

type EnrollmentSummary = {
  id: string;
  role: 'STUDENT' | 'INSTRUCTOR' | 'CHECKER';
  status: 'PENDING' | 'ACTIVE';
  sections: string[];
  student: {
    id: string;
    name: string | null;
    // Issue #258: discrete name parts, preferred over re-splitting `name`.
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    externalId: string | null;
  };
};

export type CourseBadge = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  imageUrl: string | null;
  imagePositionX: number;
  imagePositionY: number;
  imageScale: number;
  availableOn: string | null;
  closesOn: string | null;
  neverCloses: boolean | null;
  createdAt: string;
  // Template ids; inCourse false means students here are locked out of this badge.
  prerequisites?: Array<{ id: string; name: string; inCourse: boolean }>;
  // Badges completing this one also earns; only those inCourse are awarded here.
  satisfies?: Array<{ id: string; name: string; inCourse: boolean }>;
  sourceBadgeId?: string | null;
};

type CourseLesson = {
  id: string;
  slug: string;
  title: string;
  summary: string;
  thumbnailUrl: string | null;
  sortOrder: number;
  segments?: Array<{ videoUrl: string | null }>;
  badgeRequirements: Array<{
    id: string;
    summary: string | null;
    badge: CourseBadge;
  }>;
};

type CourseDetail = {
  id: string;
  code: string | null;
  checkerCode: string | null;
  title: string;
  description: string | null;
  sectionCount: number;
  createdAt: string;
  // Issue #309: set when the course is archived (read-only).
  archivedAt?: string | null;
  createdBy: {
    id: string;
    name: string | null;
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    externalId: string | null;
    avatarBase: string | null;
  } | null;
  settings: {
    allowCooldownOverride: boolean;
    allowCheckerMessages: boolean;
    allowCrossSectionView: boolean;
  } | null;
  contacts: CourseContact[];
  enrollments: EnrollmentSummary[];
  lessons: CourseLesson[];
};

type CourseDetailResponse = {
  viewerRole: 'STUDENT' | 'INSTRUCTOR' | 'CHECKER';
  course: CourseDetail;
};

export function useCreatedCourseDetail(courseId?: string | null, email?: string | null) {
  const [data, setData] = useState<CourseDetailResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    if (!courseId || !email) {
      setData(null);
      setError(null);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch(`/api/courses/${encodeURIComponent(courseId)}?email=${encodeURIComponent(email)}`, {
        headers: { Accept: 'application/json' },
      });

      const payload = await response.json().catch(() => ({
        error: `Request failed: ${response.status}`,
      }));

      if (!response.ok) {
        throw new Error(payload.error ?? 'Unable to load course details.');
      }

      setData(payload);
    } catch (err) {
      setData(null);
      setError(err instanceof Error ? err.message : 'Unable to load course details.');
    } finally {
      setIsLoading(false);
    }
  }, [courseId, email]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  return { data, isLoading, error, refresh: fetchData };
}
