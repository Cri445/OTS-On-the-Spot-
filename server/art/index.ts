import { C, frame } from './kit';
import { scenesA } from './scenes-a';
import { scenesB } from './scenes-b';

export { avatarSvg } from './avatars';

/** Every illustrated venue scene, by id. */
export const SCENES: Record<string, string> = { ...scenesA, ...scenesB };

/** The ids scenes are expected under. Sample activities refer to these. */
export const SCENE_IDS = [
  // scenes-a: evenings and indoors
  'rooftop-party', 'techno-courtyard', 'karaoke', 'jam-session', 'pub-quiz',
  'board-games', 'pasta-dinner', 'language-cafe', 'life-drawing', 'cinema-night',
  // scenes-b: sport and outdoors
  'tennis', 'bowling', 'beach-volleyball', 'football', 'run-club', 'bouldering',
  'picnic', 'scooter-ride', 'yoga-park', 'kayak', 'street-food',
] as const;

export type SceneId = (typeof SCENE_IDS)[number];

/** The picture for a scene. Unknown ids get a plain brand-coloured card rather than a broken image. */
export function scene(id: string): string {
  return (
    SCENES[id] ??
    frame(`<circle cx="600" cy="400" r="210" fill="${C.brand}"/><circle cx="600" cy="400" r="118" fill="${C.navy}"/>`, C.navy)
  );
}
