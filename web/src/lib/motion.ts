// How the DJ's boxes move in the chat. Player.css uses the same timing.
export const GLIDE = { duration: 500, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }

export const motionAllowed = () =>
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches
