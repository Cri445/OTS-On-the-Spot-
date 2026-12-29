import { useEffect, useState, useSyncExternalStore } from 'react';
import { connection, type ConnectionState } from './connection';

const subscribe = (listener: () => void) => connection.subscribe(listener);
const state = () => connection.state();

/** What the connection is like now, for a screen that shows it. */
export const useConnection = (): ConnectionState => useSyncExternalStore(subscribe, state);

/*
 * A slow or lost connection is said once, and as close to the wait as there is room for words: a page that is
 * still loading says it under its own dial. Only when no such place is on screen does the notice that floats
 * over the page say it (ConnectionNotice). This is how the two know of each other.
 */
let saidOnScreen = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribeToPlaces = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** This part of the screen says what the connection is like, for as long as `active` is true. */
export function useSaysItHere(active = true): void {
  useEffect(() => {
    if (!active) return;
    saidOnScreen++;
    changed();
    return () => {
      saidOnScreen--;
      changed();
    };
  }, [active]);
}

/** Some part of the screen is already saying what the connection is like. */
export const useSaidOnScreen = (): boolean => useSyncExternalStore(subscribeToPlaces, () => saidOnScreen > 0);

/**
 * How long the dial is kept at work after "Try again" was pressed, in milliseconds. A try without a connection
 * fails within a moment, and a press has to be seen to have done something.
 */
const PRESS_SHOWN_MS = 900;

/** A press that stays to be seen for a moment: whether one was made just now, and how to make one. */
export function usePressed(): [boolean, () => void] {
  const [pressedAt, setPressedAt] = useState(0);
  useEffect(() => {
    if (!pressedAt) return;
    const over = setTimeout(() => setPressedAt(0), PRESS_SHOWN_MS);
    return () => clearTimeout(over);
  }, [pressedAt]);
  return [pressedAt !== 0, () => setPressedAt(Date.now())];
}
