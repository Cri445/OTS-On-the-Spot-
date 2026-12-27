import { BUILD } from './save';
import { STORAGE_SCOPE } from './storage-scope';

/*
 * A line to the other tabs that show this same copy of the demo. Each tab runs
 * the whole demo by itself, but they share one save; over this line a tab
 * tells the others when it has saved something new (see backend.ts for what
 * they do about it).
 */

interface News {
  /** The build the telling tab runs. Tabs on another build keep their saves apart anyway (see save.ts). */
  build: string;
  /** The stamp of the save that was just written. */
  stamp: string;
}

let line: BroadcastChannel | undefined;
try {
  line = new BroadcastChannel(`ots-demo:${STORAGE_SCOPE}`);
} catch {
  /* an older browser, or a frame that may not talk to anyone: this tab is on its own */
}

/** Tell the other tabs that the save now carries this stamp. */
export function tellOtherTabs(stamp: string): void {
  const news: News = { build: BUILD, stamp };
  line?.postMessage(news);
}

/** Be told the stamp whenever another tab on the same build has saved something new. */
export function hearOtherTabs(listener: (stamp: string) => void): void {
  line?.addEventListener('message', (event: MessageEvent<Partial<News> | null>) => {
    const news = event.data;
    if (news?.build === BUILD && typeof news.stamp === 'string') listener(news.stamp);
  });
}
