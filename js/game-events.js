// Shared event bus decoupling gamification logic from its 3D presentation.
// gamification.js dispatches discrete milestone events here; the DeckScene
// (three-bg.js) subscribes and drives the in-scene reactor/rank/badge meshes.
// Continuous state (xp fill, rank tier, streak, badge count) is pushed
// separately via DeckScene.setGamificationState(). Neither path lets
// gamification.js reach into Three.js directly.
//
// Events:
//   'level:up'      detail: { level }
//   'badge:unlock'  detail: { ids: string[] }
export const gameBus = new EventTarget();

export function emitLevelUp(level) {
  gameBus.dispatchEvent(new CustomEvent('level:up', { detail: { level } }));
}

export function emitBadgeUnlock(ids) {
  if (ids && ids.length) {
    gameBus.dispatchEvent(new CustomEvent('badge:unlock', { detail: { ids } }));
  }
}
