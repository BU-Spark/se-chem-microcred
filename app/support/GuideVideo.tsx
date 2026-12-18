import { extractYouTubeId } from '@/lib/video';

type GuideVideoProps = {
  src: string;
  title: string;
  className?: string;
};

export default function GuideVideo({ src, title, className }: GuideVideoProps) {
  const youtubeId = extractYouTubeId(src);

  if (youtubeId) {
    return (
      <iframe
        className={className}
        src={`https://www.youtube.com/embed/${encodeURIComponent(youtubeId)}`}
        title={title}
        loading="lazy"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        referrerPolicy="strict-origin-when-cross-origin"
        allowFullScreen
      />
    );
  }

  return <video className={className} src={src} title={title} controls preload="metadata" />;
}
