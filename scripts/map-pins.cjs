/*
 * What the browser checks need to know about the pins on the Explore map:
 * where each one is, whether it shows its price or stands as a dot, and which
 * part of the map is free for them. Used by demo-smoke.cjs and ui-check.cjs.
 */

/** What lies over the map: the bar with the search field and the filters, the round buttons, the button to the list, the tab bar. */
const OVER_THE_MAP = ['.explore__filters', '.citypick', '.mapbtn', '.viewtoggle', '.tabbar', '.explore__map .leaflet-control-zoom'];
/** How far two price pins may reach into each other, in pixels: PIN_OVERLAP in src/components/maps.tsx, and one more for rounding. */
const MAY_OVERLAP = 5;
/** Of two pins that stand closer together than this, one lies on the middle of the other: little more than the 9 pixels a dot reaches from its own. */
const TOO_CLOSE = 11;

/**
 * The pins of the map in a page or frame, each with the name it is announced by, its title, whether it stands
 * as a dot, the box it is seen in and the box its price needs when it is shown. With them: every pin that is
 * not wholly in the free part of the map (`hidden`), every two that lie on each other (`stacked`), every dot
 * whose middle belongs to something else although no other pin stands right on it (`taken`), and the zoom of
 * the map.
 */
function pinsOnMap(scope) {
  return scope.evaluate(
    ({ covers, mayOverlap, tooClose }) => {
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
      const pins = [...map.querySelectorAll('.leaflet-marker-icon')].map((anchor) => {
        const at = anchor.getBoundingClientRect();
        const label = anchor.querySelector('.pin');
        const dot = anchor.classList.contains('is-mini');
        // The price label hangs above the point the pin stands on; as a dot the pin is a small disc around that point.
        const wide = label.offsetWidth;
        const price = { left: at.left - wide / 2, top: at.top - 7 - label.offsetHeight, right: at.left + wide / 2, bottom: at.top - 7 };
        const disc = { left: at.left - 9, top: at.top - 9, right: at.left + 9, bottom: at.top + 9 };
        const press = anchor.querySelector('.pin-mini')?.getBoundingClientRect();
        return {
          title: anchor.title,
          name: anchor.getAttribute('aria-label'),
          role: anchor.getAttribute('role'),
          tabIndex: anchor.tabIndex,
          dot,
          selected: anchor.classList.contains('is-selected'),
          x: at.left,
          y: at.top,
          seen: dot ? disc : label.getBoundingClientRect().toJSON(),
          price,
          // What can be seen of it at all: the label of a price pin, or the disc of a dot.
          shows: dot ? Boolean(press && press.width > 0) : getComputedStyle(label).visibility === 'visible',
          pressable: dot && press ? Math.min(press.width, press.height) : null,
          // Whether a press on the middle of the dot goes to this pin.
          own: dot ? anchor.contains(document.elementFromPoint(at.left, at.top)) : null,
        };
      });
      // How far it is from each dot to the next one: dots that stand close together share the room that takes a press.
      for (const pin of pins) pin.next = pin.dot ? Math.min(...pins.filter((other) => other !== pin && other.dot).map((other) => Math.hypot(other.x - pin.x, other.y - pin.y))) : null;
      const taken = pins
        .filter((pin) => pin.dot && !pin.own && !pins.some((other) => other !== pin && Math.hypot(other.x - pin.x, other.y - pin.y) < tooClose))
        .map((pin) => `"${pin.title}" (${Math.round(pin.x)},${Math.round(pin.y)})`);
      const hidden = [];
      for (const pin of pins) {
        // The price has to fit as well where the pin stands as a dot: it grows back into a price pin when it is chosen.
        const box = { left: Math.min(pin.seen.left, pin.price.left), top: Math.min(pin.seen.top, pin.price.top), right: Math.max(pin.seen.right, pin.price.right), bottom: Math.max(pin.seen.bottom, pin.price.bottom) };
        const off = box.left < free.left - 1 || box.top < free.top - 1 || box.right > free.right + 1 || box.bottom > free.bottom + 1;
        const under = covered.filter((cover) => meet(box, cover) > 1).map((cover) => cover.selector);
        if (off || under.length || !pin.shows) hidden.push(`"${pin.title}" (${round(box)})${!pin.shows ? ' shows nothing' : ''}${off ? ' is cut by the edge of the map' : ''}${under.length ? ` is under ${under.join(' and ')}` : ''}`);
      }
      const stacked = [];
      for (let i = 0; i < pins.length; i++) {
        for (let j = i + 1; j < pins.length; j++) {
          const [a, b] = [pins[i], pins[j]];
          // Two dots may touch; a price may neither lie on another price nor on a dot.
          if (a.dot && b.dot) continue;
          const by = meet(a.seen, b.seen);
          if (by > mayOverlap && !a.selected && !b.selected) stacked.push(`"${a.title}" (${a.dot ? 'dot' : 'price'}, ${round(a.seen)}) and "${b.title}" (${b.dot ? 'dot' : 'price'}, ${round(b.seen)}) by ${Math.round(by)} px`);
        }
      }
      const found = /scale\(([-+\d.e]+)\)/.exec(map.querySelector('.leaflet-proxy')?.style.transform ?? '');
      return { pins, hidden, stacked, taken, zoom: found ? Math.log2(Number(found[1])) + 1 : null, covered: covered.map((cover) => `${cover.selector} (${round(cover)})`) };
    },
    { covers: OVER_THE_MAP, mayOverlap: MAY_OVERLAP, tooClose: TOO_CLOSE },
  );
}

module.exports = { pinsOnMap };
