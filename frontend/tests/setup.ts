import { afterEach } from 'vitest'

// jest-dom matchers and DOM cleanup only make sense where there is a DOM (component tests use jsdom)
if (typeof document !== 'undefined') {
  const { cleanup } = await import('@testing-library/react')
  await import('@testing-library/jest-dom/vitest')
  // jsdom does not implement layout, so scrolling is a no-op
  Element.prototype.scrollIntoView = () => undefined
  afterEach(() => cleanup())
}
