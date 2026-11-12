/**
 * Optional native speed-ups of the WebSocket library are left out of the bundle. The stand-in must
 * throw: the library then falls back to its JavaScript code. A stand-in that loads but is empty makes
 * the library crash the first time it sends a frame of 48 bytes or more.
 */
export const optionalNatives = {
  name: "optional-natives",
  setup(b) {
    b.onResolve({ filter: /^(bufferutil|utf-8-validate)$/ }, (a) => ({ path: a.path, namespace: "empty" }));
    b.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: 'throw new Error("optional module left out");', loader: "js" }));
  },
};
