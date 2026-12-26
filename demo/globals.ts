import { Buffer } from './shims/buffer';

// The server code uses Buffer as a global, the way Node provides it. This file
// has to be the first import of the page so it is in place before any of that
// code runs.
(globalThis as { Buffer?: unknown }).Buffer = Buffer;
