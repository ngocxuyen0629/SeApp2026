/** Motion capability checks. Pointer effects need a real hover pointer and no reduced-motion request. */
const q = (s: string) => typeof matchMedia === 'function' && matchMedia(s).matches

export const prefersReducedMotion = () => q('(prefers-reduced-motion: reduce)')
export const canHover = () => q('(hover: hover) and (pointer: fine)') && !prefersReducedMotion()
