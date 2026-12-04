export interface VideoInfo {
  id: string;
  title: string;
  src: string;
  credit: string;
}

// All clips are served by the sync server from /media (see README for licences).
export const VIDEOS: VideoInfo[] = [
  {
    id: 'bbb',
    title: 'Big Buck Bunny',
    src: '/media/bbb_60.mp4',
    credit: '(c) Blender Foundation, CC BY 3.0',
  },
  {
    id: 'sintel',
    title: 'Sintel',
    src: '/media/sintel_60.mp4',
    credit: '(c) Blender Foundation, CC BY 3.0',
  },
  {
    id: 'flower',
    title: 'Flower (MDN sample)',
    src: '/media/flower_60.mp4',
    credit: 'MDN interactive examples, CC0',
  },
];

export function findVideo(id: string): VideoInfo | undefined {
  return VIDEOS.find((v) => v.id === id);
}
