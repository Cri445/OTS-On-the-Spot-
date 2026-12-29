import { createRoot } from 'react-dom/client';
import { useConnection, usePressed } from '../lib/use-connection';
import { LoadingDial } from './Logo';

/**
 * How the tiles of a map are doing, as far as a visitor has to be told: `slow` while tiles that are on show have
 * been awaited for longer than a second, `offline` while the offline map stands in for the street map, and
 * `trying` while the street map is being fetched again behind it.
 */
export type MapTiles = 'good' | 'slow' | 'offline' | 'trying';

/**
 * What a map says about its tiles, in the words the rest of the app uses for the connection. As there, the
 * words do not change while the street map is tried again: the dial shows the try.
 */
export function mapWords(tiles: MapTiles): string | null {
  if (tiles === 'slow') return 'Still loading the map. The connection is slow.';
  if (tiles === 'offline' || tiles === 'trying') return "Offline map. The street map can't be reached.";
  return null;
}

/**
 * The same notice as for the connection to OTS (ConnectionNotice), on the map and about the map: its tiles come
 * from a server of their own, which can be slow or out of reach when OTS itself answers at once. When the app
 * is already saying that the connection is slow or gone, that is the reason for the map as well, and this stays
 * away: it is said once.
 */
function MapNote({ tiles, onAgain }: { tiles: MapTiles; onAgain: () => void }) {
  const appSaysIt = useConnection().reach !== 'good';
  const [pressed, press] = usePressed();
  const words = mapWords(tiles);
  return (
    <div className="mapnote__live" role="status">
      {words && !appSaysIt && (
        <div className="connection mapnote__pill">
          <LoadingDial size={18} resting={tiles === 'offline' && !pressed} />
          <span>{words}</span>
          {tiles !== 'slow' && (
            <button
              type="button"
              className="connection__again"
              onClick={() => {
                press();
                onAgain();
              }}
            >
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Put the notice on a map. Leaflet builds the map outside React, so the notice gets a small root of its own in
 * the map's element. Answers with how to change what it says and how to take it away again.
 */
export function mountMapNote(mapElement: HTMLElement, onAgain: () => void): { element: HTMLElement; say(tiles: MapTiles): void; remove(): void } {
  const holder = document.createElement('div');
  holder.className = 'mapnote';
  mapElement.append(holder);
  const root = createRoot(holder);
  let said: MapTiles | null = null;
  const say = (tiles: MapTiles): void => {
    if (tiles === said) return;
    said = tiles;
    root.render(<MapNote tiles={tiles} onAgain={onAgain} />);
  };
  // The live region is there before it has anything to say, so that what it says later is read out.
  say('good');
  return {
    element: holder,
    say,
    remove() {
      // The map can be taken away while React is at work on the page around it; a root may not be unmounted in the middle of that.
      setTimeout(() => {
        root.unmount();
        holder.remove();
      }, 0);
    },
  };
}
