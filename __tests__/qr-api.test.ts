/** @jest-environment node */
// Issues: #258 multi-word last names

import { GET, HEAD } from '../app/api/qr/route';
import { ensureCurrentUser } from '../app/api/courses/lib/ensure-user';
import { syncBadgeForStudent } from '../lib/badgeProgress';
import prisma from '../lib/prisma';
import QRCode from 'qrcode';

jest.mock('../app/api/courses/lib/ensure-user', () => ({
  ensureCurrentUser: jest.fn(),
}));

jest.mock('../lib/badgeProgress', () => ({
  syncBadgeForStudent: jest.fn(),
}));

jest.mock('qrcode', () => {
  const toBufferMock = jest.fn(() => Promise.resolve(Buffer.from('qr')));
  return {
    __esModule: true,
    default: { toBuffer: toBufferMock },
    toBuffer: toBufferMock,
  };
});

jest.mock('../lib/prisma', () => {
  const studentBadge = { findUnique: jest.fn() };
  const course = { findFirst: jest.fn() };
  const $transaction = jest.fn(async (callback: (tx: unknown) => unknown) => callback({}));
  return {
    __esModule: true,
    default: { $transaction, studentBadge, course },
  };
});

const buildUrl = (qs: string) => new URL(`http://localhost/api/qr?${qs}`).toString();
const requestLike = (qs: string, ip = '127.0.0.1') => new Request(buildUrl(qs), { headers: { 'x-forwarded-for': ip } });
const expectResponse = (response: Response | undefined): Response => {
  expect(response).toBeDefined();
  return response as Response;
};
const TEST_PUBLIC_ORIGIN = 'https://spark-microcred.example';
const TEST_PUBLIC_HOST = new URL(TEST_PUBLIC_ORIGIN).host;
const originalPublicEnv = {
  APP_URL: process.env.APP_URL,
  NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  RAILWAY_PUBLIC_DOMAIN: process.env.RAILWAY_PUBLIC_DOMAIN,
};

function restorePublicEnv() {
  for (const [key, value] of Object.entries(originalPublicEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function clearPublicEnv() {
  delete process.env.APP_URL;
  delete process.env.NEXT_PUBLIC_APP_URL;
  delete process.env.RAILWAY_PUBLIC_DOMAIN;
}

const mockEnsureCurrentUser = ensureCurrentUser as jest.MockedFunction<typeof ensureCurrentUser>;
const mockSyncBadgeForStudent = syncBadgeForStudent as jest.MockedFunction<typeof syncBadgeForStudent>;
const mockPrisma = prisma as unknown as {
  $transaction: jest.Mock;
  studentBadge: { findUnique: jest.Mock };
  course: { findFirst: jest.Mock };
};

describe('QR API', () => {
  const studentId = 'student-123';
  const badgeId = 'badge-abc';
  const payload = `student:${studentId}|badge:${badgeId}`;

  beforeEach(() => {
    jest.clearAllMocks();
    clearPublicEnv();
    const store = (globalThis as { __qrRateLimit?: Map<string, unknown> }).__qrRateLimit;
    store?.clear?.();
    mockEnsureCurrentUser.mockResolvedValue({
      id: studentId,
      email: 'student@example.edu',
      name: 'Student Example',
      externalId: null,
      firstName: null,
      lastName: null,
      avatar: null,
    });
    mockSyncBadgeForStudent.mockResolvedValue({ readyForAssessment: false });
    mockPrisma.studentBadge.findUnique.mockResolvedValue({ id: 'student-badge-1', status: 'READY_FOR_ASSESSMENT' });
    mockPrisma.course.findFirst.mockResolvedValue({ id: 'course-1' });
  });

  afterEach(() => {
    restorePublicEnv();
  });

  it('returns a PNG with content length when user owns the badge', async () => {
    const res = expectResponse(await GET(requestLike(`data=${encodeURIComponent(payload)}&size=180`)));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');

    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.byteLength).toBeGreaterThan(0);
    expect(res.headers.get('content-length')).toBe(String(buf.byteLength));
  });

  it('allows QR generation for an internal assessment resolver URL', async () => {
    const assessmentUrl = `http://localhost/qr/assessment?courseId=course-1&studentId=${studentId}&badgeId=${badgeId}`;
    const res = expectResponse(await GET(requestLike(`data=${encodeURIComponent(assessmentUrl)}&size=180`)));

    expect(res.status).toBe(200);
    expect(mockPrisma.course.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'course-1',
        }),
      })
    );
    expect(mockSyncBadgeForStudent).toHaveBeenCalledTimes(1);
    expect(mockSyncBadgeForStudent).toHaveBeenCalledWith(expect.anything(), { studentId, badgeId });
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it('allows public assessment URLs when the server receives an internal proxy host', async () => {
    const assessmentUrl = `${TEST_PUBLIC_ORIGIN}/qr/assessment?courseId=course-1&studentId=${studentId}&badgeId=${badgeId}`;
    const request = new Request(`http://localhost:8080/api/qr?data=${encodeURIComponent(assessmentUrl)}&size=180`, {
      headers: {
        host: 'localhost:8080',
        'x-forwarded-host': TEST_PUBLIC_HOST,
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '127.0.0.3',
      },
    });

    const res = expectResponse(await GET(request));

    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
  });

  it('rebuilds assessment QR data from the configured public app URL instead of the request payload origin', async () => {
    process.env.APP_URL = TEST_PUBLIC_ORIGIN;
    const assessmentUrl = `http://localhost:8080/qr/assessment?courseId=course-1&studentId=${studentId}&badgeId=${badgeId}`;
    const request = new Request(`http://localhost:8080/api/qr?data=${encodeURIComponent(assessmentUrl)}&size=180`, {
      headers: {
        host: 'localhost:8080',
        'x-forwarded-for': '127.0.0.4',
      },
    });

    const res = expectResponse(await GET(request));

    expect(res.status).toBe(200);
    expect(QRCode.toBuffer).toHaveBeenCalledWith(
      `${TEST_PUBLIC_ORIGIN}/qr/assessment?courseId=course-1&studentId=${studentId}&badgeId=${badgeId}`,
      expect.objectContaining({ width: 180 })
    );
  });

  it('rejects assessment QR generation when the badge is not ready for assessment', async () => {
    mockPrisma.studentBadge.findUnique.mockResolvedValue({ id: 'student-badge-1', status: 'LEARNING' });
    const assessmentUrl = `http://localhost/qr/assessment?courseId=course-1&studentId=${studentId}&badgeId=${badgeId}`;
    const res = expectResponse(await GET(requestLike(`data=${encodeURIComponent(assessmentUrl)}`)));

    expect(res.status).toBe(409);
  });

  it('handles HEAD requests with correct headers', async () => {
    const res = expectResponse(await HEAD(requestLike(`data=${encodeURIComponent(payload)}&size=180`, '127.0.0.2')));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-length')).toBeNull();
    const body = await res.arrayBuffer();
    expect(body.byteLength).toBe(0);
  });

  it('returns 401 when not authenticated', async () => {
    mockEnsureCurrentUser.mockResolvedValue(null);
    const res = expectResponse(await GET(requestLike(`data=${encodeURIComponent(payload)}`)));
    expect(res.status).toBe(401);
  });

  it('rejects QR generation for a different student', async () => {
    mockEnsureCurrentUser.mockResolvedValue({
      id: 'other-student',
      email: 'other@example.edu',
      name: 'Other Student',
      externalId: null,
      firstName: null,
      lastName: null,
      avatar: null,
    });
    const res = expectResponse(await GET(requestLike(`data=${encodeURIComponent(payload)}`)));
    expect(res.status).toBe(403);
  });

  it('rejects QR generation when badge is not owned', async () => {
    mockPrisma.studentBadge.findUnique.mockResolvedValue(null);
    const res = expectResponse(await GET(requestLike(`data=${encodeURIComponent(payload)}`)));
    expect(res.status).toBe(403);
  });

  it('returns 400 for invalid payload format', async () => {
    const res = expectResponse(await GET(requestLike('data=just-text')));
    expect(res.status).toBe(400);
  });

  it('enforces rate limiting per IP', async () => {
    const ip = '192.168.0.10';
    // First 30 requests should be allowed
    for (let i = 0; i < 30; i += 1) {
      const res = expectResponse(await GET(requestLike(`data=${encodeURIComponent(payload)}`, ip)));
      expect(res.status).toBe(200);
    }
    // 31st request should be blocked
    const blocked = expectResponse(await GET(requestLike(`data=${encodeURIComponent(payload)}`, ip)));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).not.toBeNull();
  });
});
