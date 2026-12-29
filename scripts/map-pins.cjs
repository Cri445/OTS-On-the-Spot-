/*
 * What the browser checks need to know about the marks on the Explore map:
 * the pin of every activity that stands by itself, whether it shows its price
 * or stands as a dot, the round mark of every group of activities that stand
 * too close together to tell apart, where each of them is, and which part of
 * the map is free for them. Used by demo-smoke.cjs and ui-check.cjs.
 */

/** What lies over the map: the bar with the search field and the filters, the round buttons, the button to the list, the tab bar. */
const OVER_THE_MAP = ['.explore__filters', '.citypick', '.mapbtn', '.viewtoggle', '.tabbar', '.explore__map .leaflet-control-zoom'];
/** How far a price pin may reach into another mark, in pixels: PIN_OVERLAP in src/components/maps.tsx, and one more for rounding. */
const MAY_OVERLAP = 5;
/**
 * How far apart the rims of two round marks (dots, groups) are at the least, in pixels. The map keeps 6 between
 * them (APART in src/components/maps.tsx less the two dots); each mark is then put on a whole pixel, which can
 * take up to 1.5 off the distance between two of them.
 */
const CLEAR = 4.5;

/**
 * The marks of the map in a page or frame.
 *
 * `pins`: every activity that stands by itself, with the name it is announced by, its title, whether it stands
 * as a dot, the box it is seen in and the box its price needs when it is shown. `groups`: every round mark that
 * stands for several, with the ids of its activities, the number written on it, what it is announced as and
 * whether a press opens the list of its places (`asList`) or flies in to them. `ids` are the activities all
 * marks stand for and `count` how many those are; `idsInView` and `inView` the same for the marks whose middle
 * is on the map as it is seen.
 *
 * With them: every mark that is not wholly in the free part of the map (`hidden`, and the activities those
 * stand for in `hiddenIds`), every two that lie on each other, or of round ones closer than they may come
 * (`stacked`), every dot or group whose middle takes a press for something else (`taken`), and the zoom of the map.
 */
function pinsOnMap(scope) {
  return scope.evaluate(
    ({ covers, mayOverlap, clear }) => {
      const round = (box) => `${Math.round(box.left)},${Math.round(box.top)} ${Math.round(box.right - box.left)}x${Math.round(box.bottom - box.top)}`;
      const meet = (a, b) => Math.min(Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      const map = document.querySelector('.explore__map');
      const edge = map.getBoundingClientRect();
      // What is on screen of the map: it may reach under the edge of the window.
      const free = { left: Math.max(0, edge.left), top: Math.max(0, edge.top), right: Math.min(window.innerWidth, edge.right), bottom: Math.min(window.innerHeight, edge.bottom) };
      const covered = [];
      for (const selector of covers) {
        const el = document.querySelector(selector);
        const box = el?.getBoundingClientRect();
        if (box && box.width > 0 && box.height > 0 && meet(box, free) > 0) covered.push({ selector, left: box.left, top: box.top, right: box.right, bottom: box.bottom });
      }
      // The selected pin and the pin the keyboard is on are drawn over everything else, with their price also where
      // they stood as a dot (styles.css). So does a pin under the pointer, which the checks keep off the map.
      const raised = '.pin-anchor.is-selected, .pin-anchor:focus-visible';
      const pins = [...map.querySelectorAll('.leaflet-marker-icon.pin-anchor')].map((anchor) => {
        const at = anchor.getBoundingClientRect();
        const label = anchor.querySelector('.pin');
        const dot = anchor.classList.contains('is-mini');
        // The price label hangs above the point the pin stands on; as a dot the pin is a small disc around that point.
        const wide = label.offsetWidth;
        const price = { left: at.left - wide / 2, top: at.top - 7 - label.offsetHeight, right: at.left + wide / 2, bottom: at.top - 7 };
        const disc = { left: at.left - 9, top: at.top - 9, right: at.left + 9, bottom: at.top + 9 };
        const press = anchor.querySelector('.pin-mini')?.getBoundingClientRect();
        return {
          kind: dot ? 'dot' : 'price',
          id: Number(anchor.dataset.id),
          ids: [Number(anchor.dataset.id)],
          count: 1,
          title: anchor.title,
          what: `"${anchor.title}"`,
          name: anchor.getAttribute('aria-label'),
          role: anchor.getAttribute('role'),
          tabIndex: anchor.tabIndex,
          dot,
          selected: anchor.classList.contains('is-selected'),
          x: at.left,
          y: at.top,
          radius: dot ? 9 : null,
          seen: dot ? disc : label.getBoundingClientRect().toJSON(),
          price,
          // What can be seen of it at all: the label of a price pin, or the disc of a dot.
          shows: dot ? Boolean(press && press.width > 0) : getComputedStyle(label).visibility === 'visible',
          pressable: dot && press ? Math.min(press.width, press.height) : null,
          // Whether a press on the middle of the dot goes to this pin, or else to a pin that is drawn over everything (see `raised`).
          own: dot ? anchor.contains(document.elementFromPoint(at.left, at.top)) : null,
          underRaised: dot ? Boolean(document.elementFromPoint(at.left, at.top)?.closest(raised)) : false,
        };
      });
      const groups = [...map.querySelectorAll('.leaflet-marker-icon.pin-group')].map((mark) => {
        const box = mark.getBoundingClientRect();
        const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
        const written = mark.querySelector('b')?.textContent ?? '';
        const ids = (mark.dataset.ids ?? '').split(' ').filter(Boolean).map(Number);
        // The room that takes a press reaches a little beyond the rim (styles.css): by as much as its edge stands outside the mark.
        const beyond = -(parseFloat(getComputedStyle(mark, '::before').top) || 0);
        return {
          kind: 'group',
          ids,
          count: Number(written),
          written,
          title: mark.title,
          what: `the group of ${written}`,
          name: mark.getAttribute('aria-label'),
          role: mark.getAttribute('role'),
          tabIndex: mark.tabIndex,
          asList: mark.getAttribute('aria-haspopup') === 'dialog',
          featured: mark.classList.contains('has-featured'),
          lit: mark.classList.contains('is-hover'),
          dot: false,
          selected: false,
          x,
          y,
          radius: box.width / 2,
          seen: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
          shows: box.width > 0 && getComputedStyle(mark).visibility === 'visible',
          open: mark.getAttribute('aria-expanded') === 'true',
          pressable: Math.min(box.width, box.height) + 2 * beyond,
          own: mark.contains(document.elementFromPoint(x, y)),
          underRaised: Boolean(document.elementFromPoint(x, y)?.closest(raised)),
        };
      });
      const marks = [...pins, ...groups];
      const rounds = marks.filter((mark) => mark.radius !== null);
      // How far it is from each round mark to the next one, rim to rim: marks that stand close together share the room that takes a press.
      for (const mark of rounds) mark.next = Math.min(...rounds.filter((other) => other !== mark).map((other) => Math.hypot(other.x - mark.x, other.y - mark.y) - other.radius - mark.radius));
      for (const pin of pins) if (!pin.dot) pin.next = null;
      // A press can only be meant for a mark whose middle is on show: on the part of the map that is on screen, with no bar or
      // button over it (a mark that is not, is told of in `hidden`) and not under the line that says whose map it is. A
      // press on a raised pin where it lies on a round mark is its own.
      const credits = map.querySelector('.leaflet-control-attribution')?.getBoundingClientRect();
      const over = credits ? [...covered, credits] : covered;
      const onShow = (mark) => mark.x > free.left && mark.x < free.right && mark.y > free.top && mark.y < free.bottom && !over.some((cover) => mark.x >= cover.left && mark.x <= cover.right && mark.y >= cover.top && mark.y <= cover.bottom);
      const taken = rounds.filter((mark) => onShow(mark) && !mark.own && !mark.underRaised).map((mark) => `${mark.what} (${Math.round(mark.x)},${Math.round(mark.y)})`);
      const hidden = [];
      const hiddenIds = [];
      for (const mark of marks) {
        // The price has to fit as well where the pin stands as a dot: it grows back into a price pin when it is chosen.
        const box = mark.price ? { left: Math.min(mark.seen.left, mark.price.left), top: Math.min(mark.seen.top, mark.price.top), right: Math.max(mark.seen.right, mark.price.right), bottom: Math.max(mark.seen.bottom, mark.price.bottom) } : mark.seen;
        const off = box.left < free.left - 1 || box.top < free.top - 1 || box.right > free.right + 1 || box.bottom > free.bottom + 1;
        const under = covered.filter((cover) => meet(box, cover) > 1).map((cover) => cover.selector);
        if (!off && !under.length && mark.shows) continue;
        hidden.push(`${mark.what} (${round(box)})${!mark.shows ? ' shows nothing' : ''}${off ? ' is cut by the edge of the map' : ''}${under.length ? ` is under ${under.join(' and ')}` : ''}`);
        hiddenIds.push(...mark.ids);
      }
      const stacked = [];
      for (let i = 0; i < marks.length; i++) {
        for (let j = i + 1; j < marks.length; j++) {
          const [a, b] = [marks[i], marks[j]];
          // The selected pin is drawn over everything else, larger than the others, and may lie on them.
          if (a.selected || b.selected) continue;
          if (a.radius !== null && b.radius !== null) {
            // Two round marks keep clear of each other altogether.
            const apart = Math.hypot(a.x - b.x, a.y - b.y) - a.radius - b.radius;
            if (apart < clear) stacked.push(`${a.what} (${a.kind}, ${round(a.seen)}) and ${b.what} (${b.kind}, ${round(b.seen)}) are ${apart.toFixed(1)} px apart`);
            continue;
          }
          // A price may neither lie on another price nor on a dot or a group.
          const by = meet(a.seen, b.seen);
          if (by > mayOverlap) stacked.push(`${a.what} (${a.kind}, ${round(a.seen)}) and ${b.what} (${b.kind}, ${round(b.seen)}) by ${Math.round(by)} px`);
        }
      }
      const found = /scale\(([-+\d.e]+)\)/.exec(map.querySelector('.leaflet-proxy')?.style.transform ?? '');
      const within = (mark) => mark.x >= edge.left && mark.x <= edge.right && mark.y >= edge.top && mark.y <= edge.bottom;
      return {
        pins,
        groups,
        // Which activities have a mark at all, each as often as it has one: once, if the map has it right.
        ids: marks.flatMap((mark) => mark.ids),
        count: marks.reduce((sum, mark) => sum + mark.count, 0),
        inView: marks.filter(within).reduce((sum, mark) => sum + mark.count, 0),
        idsInView: marks.filter(within).flatMap((mark) => mark.ids),
        hidden,
        hiddenIds,
        stacked,
        taken,
        zoom: found ? Math.log2(Number(found[1])) + 1 : null,
        covered: covered.map((cover) => `${cover.selector} (${round(cover)})`),
      };
    },
    { covers: OVER_THE_MAP, mayOverlap: MAY_OVERLAP, clear: CLEAR },
  );
}

module.exports = { pinsOnMap };
