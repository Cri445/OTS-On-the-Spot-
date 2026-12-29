import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatMoney } from '../shared/money';
import type { AppConfig, Me } from '../shared/types';
import { useLocation, useNavigate } from 'react-router';
import { api, errorMessage, onAuthLost, post } from './api';
import { ConnectionNotice } from './components/ConnectionNotice';
import { Intro, LogoMark, shouldPlayIntro } from './components/Logo';
import { Waiting } from './components/ui';
import { connection } from './lib/connection';
import { takeDemoWelcome } from './lib/demo-welcome';
import { dropAllDrafts } from './lib/drafts';

type ToastKind = 'ok' | 'error' | 'info';
/** What a visitor reads when their session ended behind their back. */
const LOGGED_OUT = 'You were logged out. Log in to carry on.';
interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

interface AppState {
  config: AppConfig;
  user: Me | null;
  setUser: (user: Me | null) => void;
  logout: () => Promise<void>;
  toast: (text: string, kind?: ToastKind) => void;
  /**
   * Write an amount, given in the smallest unit of its currency, the way that currency is written: "$12",
   * "CHF 12", "¥1,800". The currency always has to be said: an activity is priced in the money of the
   * country its pin is in, and no two amounts on a screen need be in the same one.
   */
  money: (cents: number, currency: string) => string;
  /** Play the opening animation again. */
  playIntro: () => void;
  /** Changes whenever every screen should load its data afresh (the demo's clock was moved). */
  epoch: number;
  refreshAll: () => void;
  demoGuideOpen: boolean;
  setDemoGuideOpen: (open: boolean) => void;
}

/** The static demo logs first-time visitors in as the Demo persona, so nothing is locked on arrival. */
async function welcomeDemoVisitor(): Promise<Me | null> {
  if (import.meta.env.VITE_STATIC_DEMO !== '1' || !takeDemoWelcome()) return null;
  try {
    return (await post<{ user: Me }>('/demo/login-as', { persona: 'you' })).user;
  } catch {
    return null;
  }
}

const AppContext = createContext<AppState | null>(null);

export function useApp(): AppState {
  const state = useContext(AppContext);
  if (!state) throw new Error('useApp must be used inside <AppProvider>');
  return state;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [user, setUserState] = useState<Me | null>(null);
  // Counts the times this tab itself changed who is logged in, so a slower answer about the old state can be told apart.
  const identity = useRef(0);
  const setUser = useCallback((next: Me | null) => {
    identity.current++;
    setUserState(next);
  }, []);
  const [failed, setFailed] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [intro, setIntro] = useState(shouldPlayIntro);
  const endIntro = useCallback(() => setIntro(false), []);
  const playIntro = useCallback(() => setIntro(true), []);
  const [epoch, setEpoch] = useState(0);
  const refreshAll = useCallback(() => setEpoch((n) => n + 1), []);
  const [demoGuideOpen, setDemoGuideOpen] = useState(false);
  const nextId = useRef(1);

  // With no connection these two wait and are asked again by themselves when it is back (see send in api.ts); the
  // screen below says so meanwhile. What fails here is something else: a server that answers with an error.
  useEffect(() => {
    Promise.all([api<AppConfig>('/config'), api<{ user: Me | null }>('/me')])
      .then(async ([c, me]) => {
        const visitor = me.user ?? (await welcomeDemoVisitor());
        setConfig(c);
        setUser(visitor);
      })
      .catch((err) => setFailed(errorMessage(err)));
  }, []);

  const toast = useCallback((text: string, kind: ToastKind = 'ok') => {
    const id = nextId.current++;
    // The screen whose call the server refused reports these words too (see onAuthLost). Once on screen is enough.
    setToasts((list) => (text === LOGGED_OUT && list.some((t) => t.text === text) ? list : [...list.slice(-2), { id, kind, text }]));
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), 4500);
  }, []);

  const logout = useCallback(async () => {
    await post('/auth/logout');
    // Whoever logs out on purpose is done here; what they left half typed is not for the next person at this tab.
    dropAllDrafts();
    setUser(null);
  }, [setUser]);

  // The session can end behind this tab's back: it runs out, or someone logs out in another tab. The first
  // call the server then refuses sends the visitor to log in, and from there back to the screen they were on.
  const navigate = useNavigate();
  const location = useLocation();
  const latest = useRef({ user, navigate, here: '' });
  latest.current = { user, navigate, here: location.pathname + location.search };
  // From the moment the session is found gone until somebody is logged in again.
  const sessionLost = useRef(false);
  if (user) sessionLost.current = false;
  useEffect(() => {
    onAuthLost(() => {
      const now = latest.current;
      // Several calls can be refused at once; the first one does the work, and all of them are told the same words.
      if (!now.user) return sessionLost.current ? LOGGED_OUT : undefined;
      now.user = null;
      sessionLost.current = true;
      setUser(null);
      toast(LOGGED_OUT, 'info');
      now.navigate(`/login?next=${encodeURIComponent(now.here)}`, { replace: true });
      return LOGGED_OUT;
    });
    return () => onAuthLost(null);
  }, [setUser, toast]);

  // Another tab may have logged in as someone else meanwhile. When this tab is looked at again, ask who is logged in now.
  const loaded = config !== null;
  useEffect(() => {
    if (!loaded) return;
    let asking = false;
    const ask = async () => {
      if (asking || document.visibilityState !== 'visible') return;
      asking = true;
      const before = identity.current;
      try {
        // Nobody is waiting for this one: it never shows as a slow connection.
        const me = await api<{ user: Me | null }>('/me', { quiet: true });
        // A new account id gives the screen a new key (see App.tsx), so it loads again as that person.
        if (before === identity.current) setUserState((current) => ((current?.id ?? null) === (me.user?.id ?? null) ? current : me.user));
      } catch {
        /* not reachable just now: keep what we know */
      } finally {
        asking = false;
      }
    };
    window.addEventListener('focus', ask);
    document.addEventListener('visibilitychange', ask);
    return () => {
      window.removeEventListener('focus', ask);
      document.removeEventListener('visibilitychange', ask);
    };
  }, [loaded]);

  // The notice that there is no connection goes away by itself when it is back. Say that it is, once.
  useEffect(() => {
    if (!loaded) return;
    let lost = connection.state().reach === 'none';
    return connection.subscribe(() => {
      const now = connection.state().reach === 'none';
      if (lost && !now) toast('Connected again.');
      lost = now;
    });
  }, [loaded, toast]);

  const value = useMemo<AppState | null>(
    () =>
      config
        ? { config, user, setUser, logout, toast, money: formatMoney, playIntro, epoch, refreshAll, demoGuideOpen, setDemoGuideOpen }
        : null,
    [config, user, setUser, logout, toast, playIntro, epoch, refreshAll, demoGuideOpen],
  );

  // The opening animation plays over whatever is underneath while the app loads. In both returns below it comes
  // first in the same kind of wrapper, so that it stays the one component when the app arrives under it: put on the
  // page anew, it would start over, with its pieces in other places.
  const opening = intro && <Intro onDone={endIntro} />;

  if (failed) {
    return (
      <div className="splash">
        <span className="logo-tile">
          <LogoMark size={34} />
        </span>
        <p>{failed}</p>
        <button className="btn btn--primary" onClick={() => window.location.reload()}>
          Try again
        </button>
      </div>
    );
  }
  if (!value) {
    return (
      <>
        {opening}
        <Waiting className="splash" calm="Loading OTS…" size={64} />
      </>
    );
  }
  return (
    <>
      {opening}
      <AppContext.Provider value={value}>
        {children}
        <div className="toasts" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast toast--${t.kind}`}>
              {t.text}
            </div>
          ))}
          {/* Last, at the foot of the pile: the messages come and go above it, and it stays where it is. */}
          <ConnectionNotice />
        </div>
      </AppContext.Provider>
    </>
  );
}
