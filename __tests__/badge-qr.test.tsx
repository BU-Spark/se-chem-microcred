import { render, screen, waitFor } from '@testing-library/react';
import QRCode from 'qrcode';

import AssessmentCodeModal from '@/app/components/AssessmentCodeModal/AssessmentCodeModal';

jest.mock('qrcode', () => ({ toDataURL: jest.fn() }));

const mockToDataURL = QRCode.toDataURL as unknown as jest.Mock;
const QR_DATA_URL = 'data:image/png;base64,UVI=';

// The URL handed to the in-browser QR encoder for the most recent render.
function encodedUrl() {
  return new URL(mockToDataURL.mock.calls[mockToDataURL.mock.calls.length - 1][0] as string);
}

/**
 * These cases used to drive the QR through the Badge Passport (/badges), which
 * hosted every badge state. The passport is now a completed-only record and no
 * longer opens an assessment QR, so the regression that matters — the code must
 * be scoped to the BADGE's course, not whichever enrollment the caller happens
 * to be looking at — is asserted on the modal itself.
 */
describe('Assessment QR scoping', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockToDataURL.mockResolvedValue(QR_DATA_URL);
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: 'ABCD-2345', expiresAt: '2026-06-30T12:30:00.000Z' }),
    }) as unknown as typeof fetch;
  });

  it('encodes the badge, student and course into the scanned URL', async () => {
    render(
      <AssessmentCodeModal
        badgeId="badge-assess-1"
        badgeName="Assessment Badge"
        courseId="course-1"
        studentId="student-1"
        onClose={jest.fn()}
      />
    );

    const qrImage = (await screen.findByAltText(/Assessment Badge QR code/i)) as HTMLImageElement;
    expect(qrImage.src).toBe(QR_DATA_URL);
    const url = encodedUrl();
    expect(url.pathname).toBe('/qr/assessment');
    expect(url.searchParams.get('courseId')).toBe('course-1');
    expect(url.searchParams.get('studentId')).toBe('student-1');
    expect(url.searchParams.get('badgeId')).toBe('badge-assess-1');
    expect(mockToDataURL).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ width: 360 }));
    expect(await screen.findByText('ABCD-2345')).toBeInTheDocument();
  });

  it('uses the caller-supplied course for the short code, not a default enrollment', async () => {
    render(
      <AssessmentCodeModal
        badgeId="badge-assess-1"
        badgeName="Assessment Badge"
        courseId="course-2"
        studentId="student-1"
        onClose={jest.fn()}
      />
    );

    await screen.findByAltText(/Assessment Badge QR code/i);
    expect(encodedUrl().searchParams.get('courseId')).toBe('course-2');

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith('/api/assessment-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courseId: 'course-2', badgeId: 'badge-assess-1' }),
      });
    });
  });
});
