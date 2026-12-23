// Pure input-gating decision for the renderer (unit-tested under node).
// `paused`  = main process said the launcher is hidden (authoritative).
// NOT document.hidden: Chromium flips that to true when the window is merely
// occluded/unfocused under X11, which silently killed controller input while
// the launcher was on screen (2026-12-06).
export function dropReason({ paused }) {
  return paused ? 'renderer paused (launcher hidden by main)' : null;
}
