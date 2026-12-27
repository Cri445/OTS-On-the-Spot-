import { useSyncExternalStore } from 'react';

/*
 * Putting the app on the home screen.
 *
 * Browsers that can install a web page as an app say so with an event, once,
 * shortly after the page has loaded, and only that event can open their
 * "Install?" question. So it is caught here as soon as this file is loaded and
 * kept for whenever the visitor asks. Safari on an iPhone has no such event:
 * there the visitor adds the page by hand from the Share menu, and all the app
 * can do is say how.
 */

/** What the browser hands over when the page can be installed (Chrome, Edge, Android browsers). */
interface InstallQuestion extends Event {
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallState =
  /** Already running from the home screen. */
  | 'installed'
  /** The browser will ask the visitor when `install()` is called. */
  | 'offer'
  /** An iPhone or iPad: by hand, through the Share menu. */
  | 'by-hand-ios'
  /** Any other browser: by hand, through its menu, if it can at all. */
  | 'by-hand'
  /** This copy cannot be installed: it has no install manifest (the one-file copy, a sandboxed frame). */
  | 'unavailable';

let question: InstallQuestion | null = null;
let installedNow = false;
const watchers = new Set<() => void>();
const tell = () => watchers.forEach((watcher) => watcher());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    // Without this some browsers show a banner of their own at a moment of their choosing.
    event.preventDefault();
    question = event as InstallQuestion;
    tell();
  });
  window.addEventListener('appinstalled', () => {
    question = null;
    installedNow = true;
    tell();
  });
}

function current(): InstallState {
  if (typeof window === 'undefined' || !document.querySelector('link[rel="manifest"]')) return 'unavailable';
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
  if (installedNow || standalone) return 'installed';
  if (question) return 'offer';
  // iPads call themselves a Mac; the touch screen gives them away.
  const apple = /iphone|ipad|ipod/i.test(navigator.userAgent) || (/macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return apple ? 'by-hand-ios' : 'by-hand';
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

/** Open the browser's "Install?" question. Says whether the visitor agreed; false as well when there is nothing to ask. */
export async function install(): Promise<boolean> {
  const asking = question;
  if (!asking) return false;
  // A question can be asked once.
  question = null;
  tell();
  await asking.prompt();
  const { outcome } = await asking.userChoice;
  return outcome === 'accepted';
}

/** Whether, and how, this copy of the app can be put on the home screen. Follows the browser as that changes. */
export function useInstallState(): InstallState {
  return useSyncExternalStore(watch, current, () => 'unavailable');
}
