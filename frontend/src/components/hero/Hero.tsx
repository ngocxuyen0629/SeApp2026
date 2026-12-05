import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import clsx from 'clsx'
import { ArrowDown, ArrowRight, Hand, Quote, SearchCheck, ShieldCheck } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { Aurora } from '@/components/motion/Aurora'
import { Magnetic } from '@/components/motion/Magnetic'
import { SplitText } from '@/components/motion/SplitText'
import { canHover } from '@/components/motion/env'
import { readStartIdea, saveStartIdea } from '@/lib/startIdea'
import { HERO_BG } from './constants'

// three.js is large; keep it out of the main bundle and load it only for the hero.
const HeroScene = lazy(() => import('./HeroScene'))

function hasWebGL() {
  try {
    const c = document.createElement('canvas')
    return !!(c.getContext('webgl2') || c.getContext('webgl'))
  } catch { return false }
}

const POINTS = [
  { icon: Quote, text: 'Extracted values open the quote they were taken from', color: 'text-periwinkle' },
  { icon: SearchCheck, text: 'Any gap can be checked against counter-evidence — you decide if it holds', color: 'text-lilac' },
  { icon: ShieldCheck, text: 'What a paper doesn’t report is shown as “Not reported”', color: 'text-pink' },
]

export function Hero() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [idea, setIdea] = useState(readStartIdea)
  const [draftError, setDraftError] = useState(false)
  const root = useRef<HTMLElement>(null)
  const [webgl] = useState(hasWebGL)
  const [ready, setReady] = useState(false)
  const [touched, setTouched] = useState(false)

  const start = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const text = idea.trim()
    if (!text) return
    if (saveStartIdea(text)) navigate('/projects?start=idea')
    else setDraftError(true)
  }

  // A pool of light that follows the pointer across the whole hero.
  const follow = (e: React.PointerEvent) => {
    const el = root.current
    if (!el || !canHover()) return
    const r = el.getBoundingClientRect()
    el.style.setProperty('--gx', `${e.clientX - r.left}px`)
    el.style.setProperty('--gy', `${e.clientY - r.top}px`)
  }

  return (
    <section ref={root} aria-labelledby="hero-title" onPointerMove={follow}
      className="on-dark relative isolate flex min-h-[calc(100svh-3.5rem)] items-center overflow-hidden text-white"
      style={{ background: HERO_BG, ['--gx' as string]: '-600px', ['--gy' as string]: '-600px' }}>
      <Aurora />
      <div aria-hidden className="pointer-events-none absolute inset-0"
        style={{ background: 'radial-gradient(520px circle at var(--gx) var(--gy), rgb(198 136 235 / 0.16), transparent 65%)' }} />

      <div className="relative mx-auto grid w-full max-w-6xl items-center gap-4 px-4 pb-16 pt-10 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] lg:gap-6 lg:pb-32 lg:pt-10">
        <div className="hero-stagger relative z-10 py-4">
          <p className="inline-flex items-center gap-2.5 rounded-full border border-white/15 bg-white/5 px-3.5 py-1.5 font-mono text-xs tracking-wide text-white/80 backdrop-blur">
            <span aria-hidden className="size-2 rounded-full bg-pink [animation:pulse-ring_1.6s_ease-out_infinite]" />
            AI research assistant
          </p>

          <h1 id="hero-title" className="mt-7 font-display text-[clamp(2.9rem,5vw,5rem)] leading-[0.98] tracking-[-0.02em] text-white">
            <SplitText className="block" text="From a rough *idea*" emClassName="text-aurora italic" delay={250} />
            <SplitText className="block" text="to a *defensible* direction." emClassName="text-aurora italic" delay={700} />
          </h1>

          <p className="mt-7 max-w-md text-base leading-relaxed text-white/70 sm:text-lg">
            Scholia helps you clarify an idea, find and compare papers, and work out research gaps and directions — with the source quotes kept beside the answers.
          </p>

          <form className="mt-7 max-w-md" onSubmit={start}>
            <label htmlFor="landing-idea" className="text-sm font-medium text-white">Your research idea</label>
            <textarea id="landing-idea" rows={2} required maxLength={8000} value={idea}
              onChange={(event) => { setIdea(event.target.value); setDraftError(false) }}
              placeholder="What would you like to investigate?"
              className="mt-2 block w-full resize-y rounded-xl border border-white/30 bg-white/10 px-4 py-3 text-base text-white placeholder:text-white/65 focus-visible:outline-2 focus-visible:outline-peach" />
            {draftError && <p role="alert" className="mt-2 text-sm text-pink">Could not save the idea in this tab. Sign in to start from your workspace.</p>}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button type="submit"
                className="inline-flex h-12 items-center gap-2 rounded-full bg-peach px-6 text-sm font-semibold text-night hover:bg-pink">
                {user ? 'Start research' : 'Sign in and continue'} <ArrowRight aria-hidden size={17} />
              </button>
              <Magnetic strength={0.2}>
                <a href="#journey" className="inline-flex h-12 items-center gap-2 rounded-full border border-white/25 px-5 text-sm font-medium text-white no-underline hover:bg-white/10">
                  <ArrowDown aria-hidden size={16} /> See how it works
                </a>
              </Magnetic>
            </div>
          </form>

          <ul className="mt-12 space-y-3">
            {POINTS.map(({ icon: Icon, text, color }) => (
              <li key={text} className="flex items-start gap-3 text-sm text-white/65">
                <Icon aria-hidden size={16} className={clsx('mt-0.5 shrink-0', color)} />{text}
              </li>
            ))}
          </ul>
        </div>

        <div className="relative -mx-4 h-[360px] sm:h-[440px] lg:mx-0 lg:h-[620px]" onPointerDown={() => setTouched(true)}>
          {webgl ? (
            <>
              {/* Radial mask dissolves the canvas edge into the section background. */}
              <div className={clsx('absolute inset-0 transition-opacity duration-[1400ms] ease-out', ready ? 'opacity-100' : 'opacity-0')}
                style={{ maskImage: 'radial-gradient(closest-side, #000 72%, transparent 100%)', WebkitMaskImage: 'radial-gradient(closest-side, #000 72%, transparent 100%)' }}>
                <Suspense fallback={null}><HeroScene onReady={() => setReady(true)} /></Suspense>
              </div>
              {!ready && <LoadingGlyphs />}
              <FloatingChips visible={ready} />
              <p className={clsx('pointer-events-none absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/15 bg-black/30 px-3 py-1 font-mono text-[11px] text-white/70 backdrop-blur transition-opacity duration-700',
                ready && !touched ? 'opacity-100' : 'opacity-0')}>
                <Hand aria-hidden size={12} /> Drag to rotate
              </p>
            </>
          ) : <StaticFallback />}
        </div>
      </div>

      <div aria-hidden className="pointer-events-none absolute bottom-20 left-1/2 hidden -translate-x-1/2 flex-col items-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-white/45 xl:flex">
        Scroll
        <span className="h-10 w-px bg-white/40 [animation:scroll-cue_2.2s_var(--ease-out)_infinite]" />
      </div>
    </section>
  )
}

/** Little product facts that drift around the object, tying the picture to what the app does. */
function FloatingChips({ visible }: { visible: boolean }) {
  const chips = [
    { text: 'Verified quote', dot: 'bg-sky', pos: 'left-0 top-[14%] lg:-left-2', delay: '0s' },
    { text: 'Gap not supported', dot: 'bg-pink', pos: 'right-0 top-[30%] lg:-right-1', delay: '-1.6s' },
    { text: 'Novelty 4 / 5', dot: 'bg-peach', pos: 'left-[6%] bottom-[22%] lg:left-[2%]', delay: '-3.1s' },
  ]
  return (
    <div aria-hidden className={clsx('pointer-events-none absolute inset-0 hidden transition-opacity duration-1000 delay-700 sm:block', visible ? 'opacity-100' : 'opacity-0')}>
      {chips.map((c) => (
        <span key={c.text} className={clsx('absolute inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.07] px-3.5 py-1.5 font-mono text-xs text-white/85 shadow-lg backdrop-blur-md [animation:float_6s_ease-in-out_infinite]', c.pos)}
          style={{ animationDelay: c.delay }}>
          <span className={clsx('size-1.5 rounded-full', c.dot)} />{c.text}
        </span>
      ))}
    </div>
  )
}

/** Shown while three.js downloads — keeps the layout and the ASCII mood from the first paint. */
function LoadingGlyphs() {
  const [dots, setDots] = useState(0)
  useEffect(() => { const id = setInterval(() => setDots((d) => (d + 1) % 4), 350); return () => clearInterval(id) }, [])
  return (
    <div aria-hidden className="absolute inset-0 flex items-center justify-center font-mono text-sm text-lilac/70">
      rendering{'.'.repeat(dots)}
    </div>
  )
}

const ASCII_ART = String.raw`
          .:-=+*#%@%#*+=-:.
       .=*%@@%#*+==+*#%@@%*=.
     :*@@#=:.    ..    .:=#@@*:
    =@@+.    .-+*##*+-.    .+@@=
   +@%:   .=#@@@@@@@@@@#=.   :%@+
   @@=   :#@@@@@@@@@@@@@@#:   =@@
   @@=   :#@@@@@@@@@@@@@@#:   =@@
   +@%:   .=#@@@@@@@@@@#=.   :%@+
    =@@+.    .-+*##*+-.    .+@@=
     :*@@#=:.          .:=#@@*:
       .=*%@@%#*+==+*#%@@%*=.
          .:-=+*#%@%#*+=-:.`

/** No WebGL (old device, disabled GPU): a static ASCII emblem instead of an empty box. */
function StaticFallback() {
  return (
    <div aria-hidden className="flex h-full items-center justify-center">
      <pre className="text-aurora font-mono text-[10px] leading-[1.15] sm:text-xs">{ASCII_ART}</pre>
    </div>
  )
}
