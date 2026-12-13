import { searchVideo } from './lib/search';
import { InfoOptions, pickVideoFormat } from './lib/tube.service';

export { InfoOptions };

export const Name = (name: string) => `Hello ${name}`;

export function info(videoId: string, options?: InfoOptions) {
  return searchVideo(videoId, 'video', options);
}

export function sortByType(videoId: string, type: string, options?: InfoOptions) {
  return searchVideo(videoId, type, options);
}

/**
 * Picks another video quality from info.formats afterwards, without a new request.
 * Video only mp4/avc1, merge it with info.audio.
 */
export function pickVideo(formats: any[], maxHeight = 720) {
  return pickVideoFormat(formats, maxHeight);
}
