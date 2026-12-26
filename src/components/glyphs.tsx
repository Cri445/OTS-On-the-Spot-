import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Dices, GraduationCap, Leaf, Music, Palette, PartyPopper, Shapes, Sparkles, Trees, Utensils, Volleyball, Zap, type LucideIcon } from 'lucide-react';
import { CATEGORIES, categoryOf, vibeOf, type CategoryId, type VibeId } from '../../shared/catalog';

/*
 * The icon that stands for each vibe and each category, everywhere they show:
 * filter chips, cards, the host form, and the pins on the map.
 */

export const VIBE_ICONS: Record<VibeId, LucideIcon> = {
  calm: Leaf,
  lively: Sparkles,
  active: Zap,
};

export const CATEGORY_ICONS: Record<CategoryId, LucideIcon> = {
  party: PartyPopper,
  sports: Volleyball,
  games: Dices,
  food: Utensils,
  music: Music,
  outdoors: Trees,
  arts: Palette,
  learning: GraduationCap,
  other: Shapes,
};

export function VibeGlyph({ id, size = 16 }: { id: string; size?: number }) {
  const Icon = VIBE_ICONS[vibeOf(id).id];
  return <Icon size={size} aria-hidden />;
}

export function CategoryGlyph({ id, size = 16 }: { id: string; size?: number }) {
  const Icon = CATEGORY_ICONS[categoryOf(id).id];
  return <Icon size={size} aria-hidden />;
}

/*
 * Leaflet builds a pin from a piece of HTML, not through React, so the pins
 * need each category icon as SVG text. They are drawn once, here, while the
 * file loads — before the app renders anything, which is the only time React
 * can be asked to draw something on the spot.
 */
function asMarkup(Icon: LucideIcon): string {
  const holder = document.createElement('span');
  const root = createRoot(holder);
  flushSync(() => root.render(<Icon size={15} strokeWidth={2.25} aria-hidden />));
  const markup = holder.innerHTML;
  root.unmount();
  return markup;
}

const PIN_GLYPHS = Object.fromEntries(CATEGORIES.map((c) => [c.id, asMarkup(CATEGORY_ICONS[c.id])])) as Record<CategoryId, string>;

/** The category's icon as SVG text, for a map pin. */
export const categoryGlyphMarkup = (id: string): string => PIN_GLYPHS[categoryOf(id).id];
