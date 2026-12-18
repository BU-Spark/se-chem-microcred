import { render, screen } from '@testing-library/react';

import GuideVideo from './GuideVideo';

describe('GuideVideo', () => {
  it('embeds a YouTube watch link with the YouTube player instead of a <video> tag', () => {
    const { container } = render(
      <GuideVideo src="https://www.youtube.com/watch?v=1VDy189AlyE" title="Getting started as a student" />
    );

    const frame = screen.getByTitle('Getting started as a student');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveAttribute('src', 'https://www.youtube.com/embed/1VDy189AlyE');
    expect(container.querySelector('video')).toBeNull();
  });

  it('embeds short youtu.be links too', () => {
    render(<GuideVideo src="https://youtu.be/1VDy189AlyE" title="Guide" />);

    expect(screen.getByTitle('Guide')).toHaveAttribute('src', 'https://www.youtube.com/embed/1VDy189AlyE');
  });

  it('plays a direct video file with a <video> element', () => {
    render(<GuideVideo src="https://cdn.example.com/guides/checker.mp4" title="Checker guide" />);

    const video = screen.getByTitle('Checker guide');
    expect(video.tagName).toBe('VIDEO');
    expect(video).toHaveAttribute('src', 'https://cdn.example.com/guides/checker.mp4');
  });
});
