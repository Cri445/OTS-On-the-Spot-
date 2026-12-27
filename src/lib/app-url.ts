// The app normally keeps the current screen in the address path (/a/12). The
// static demo can't — a plain file host has no page at that path — so it is
// built to keep the screen after a "#", or in memory only.

export type RouterKind = 'browser' | 'hash' | 'memory';

function builtWith(): RouterKind {
  if (import.meta.env.VITE_STATIC_DEMO !== '1') return 'browser';
  return import.meta.env.VITE_DEMO_ROUTER === 'memory' ? 'memory' : 'hash';
}

/** How this build keeps track of the current screen. */
export const routerKind: RouterKind = builtWith();

/**
 * The in-memory build is made for hosts that show the page inside a sandboxed
 * frame. Such a frame refuses downloads, the visitor's location and the share
 * sheet, so buttons for those are left out rather than shown doing nothing.
 */
export const sandboxed = routerKind === 'memory';

/**
 * In the static demo everything lives in the visitor's own browser: an invite
 * link, a shared activity or a ticket's QR code opens there and nowhere else.
 * Screens that offer such links say so instead of suggesting to send them.
 */
export const linksStayInThisBrowser = routerKind !== 'browser';

/**
 * The full address of a screen, for links that leave the app: invites to
 * share, QR codes to scan. `path` is the in-app path, such as "/g/ABCD".
 */
export function appUrl(path: string): string {
  switch (routerKind) {
    case 'hash':
      return `${window.location.origin}${window.location.pathname}#${path}`;
    case 'memory':
      // The address bar says nothing about the screen, so there is no address to give — only the path.
      return path;
    default:
      return `${window.location.origin}${path}`;
  }
}
