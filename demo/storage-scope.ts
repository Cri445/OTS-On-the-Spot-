/*
 * Where this copy of the demo is served from. One site can hold several copies
 * (name.github.io/ots/ and name.github.io/ots-next/, say), and the browser
 * gives them all the same storage — so everything the demo stores carries this
 * in its name.
 */
export const STORAGE_SCOPE = location.pathname.replace(/[^/]*$/, '');
