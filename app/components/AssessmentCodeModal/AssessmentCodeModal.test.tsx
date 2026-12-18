import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import QRCode from 'qrcode';

import AssessmentCodeModal from './AssessmentCodeModal';

jest.mock('qrcode', () => ({ toDataURL: jest.fn() }));

const mockToDataURL = QRCode.toDataURL as unknown as jest.Mock;
const QR_DATA_URL = 'data:image/png;base64,UVI=';

function encodedUrl() {
  return new URL(mockToDataURL.mock.calls[mockToDataURL.mock.calls.length - 1][0] as string);
}

describe('AssessmentCodeModal', () => {
  beforeEach(() => {
    mockToDataURL.mockReset().mockResolvedValue(QR_DATA_URL);
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ code: 'ABCD-2345' }) });
  });

  it('builds the assessment QR URL and requests a short code', async () => {
    render(
      <AssessmentCodeModal
        badgeId="badge-1"
        badgeName="Lab Safety"
        courseId="course-1"
        studentId="student-1"
        onClose={jest.fn()}
      />
    );

    const image = (await screen.findByAltText('Lab Safety QR code')) as HTMLImageElement;
    expect(image.src).toBe(QR_DATA_URL);
    const url = encodedUrl();
    expect(url.searchParams.get('courseId')).toBe('course-1');
    expect(url.searchParams.get('studentId')).toBe('student-1');
    expect(url.searchParams.get('badgeId')).toBe('badge-1');
    expect(await screen.findByText('ABCD-2345')).toBeInTheDocument();
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/api/assessment-codes', expect.any(Object)));
  });

  it('draws the QR without calling the server QR endpoint', async () => {
    render(
      <AssessmentCodeModal
        badgeId="badge-1"
        badgeName="Lab Safety"
        courseId="course-1"
        studentId="student-1"
        onClose={jest.fn()}
      />
    );

    await screen.findByAltText('Lab Safety QR code');
    const requested = (global.fetch as jest.Mock).mock.calls.map(([url]) => String(url));
    expect(requested.some((url) => url.includes('/api/qr'))).toBe(false);
  });

  it('shows an error instead of a blank frame when the QR cannot be drawn', async () => {
    mockToDataURL.mockRejectedValue(new Error('too long'));
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <AssessmentCodeModal
        badgeId="badge-1"
        badgeName="Lab Safety"
        courseId="course-1"
        studentId="student-1"
        onClose={jest.fn()}
      />
    );

    expect(await screen.findByText(/could not build the assessment QR code/i)).toBeInTheDocument();
    expect(screen.queryByAltText('Lab Safety QR code')).not.toBeInTheDocument();
    consoleError.mockRestore();
  });

  it('closes from the close button and Escape', async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    render(
      <AssessmentCodeModal
        badgeId="badge-1"
        badgeName="Lab Safety"
        courseId="course-1"
        studentId="student-1"
        onClose={onClose}
      />
    );

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
