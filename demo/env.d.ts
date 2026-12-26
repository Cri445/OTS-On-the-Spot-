/// <reference types="vite/client" />

// The pure-JavaScript build of sql.js ships without its own type declarations.
declare module 'sql.js/dist/sql-asm-memory-growth.js' {
  import initSqlJs from 'sql.js';
  export default initSqlJs;
}

interface ImportMetaEnv {
  /** '1' in the static demo, where the server code runs inside the page. */
  readonly VITE_STATIC_DEMO?: string;
  /** How the static demo keeps track of the current screen: 'hash' or 'memory'. */
  readonly VITE_DEMO_ROUTER?: string;
  /** Fingerprint of the server code and sample data the static demo was built from. */
  readonly VITE_DEMO_DATA_VERSION?: string;
}
