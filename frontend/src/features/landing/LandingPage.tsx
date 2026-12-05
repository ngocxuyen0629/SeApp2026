import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import {
  ArrowRight, Check, ChevronLeft, ChevronRight, Compass, Download, FileUp, History, Lightbulb,
  MessagesSquare, Quote, Search, SearchCheck, ShieldCheck, Table2, Target, UserCheck,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { useDocumentTitle } from '@/lib/useDocumentTitle'
import { Hero } from '@/components/hero/Hero'
import { HERO_BG } from '@/components/hero/constants'
import { IconButton } from '@/components/ui'
import { Aurora, Glow } from '@/components/motion/Aurora'
import { CountUp } from '@/components/motion/CountUp'
import { Magnetic } from '@/components/motion/Magnetic'
import { ScrollProgress } from '@/components/motion/ScrollProgress'
import { SpotCard } from '@/components/motion/Spotlight'
import { SplitText } from '@/components/motion/SplitText'
import { Tilt } from '@/components/motion/Tilt'
import { prefersReducedMotion } from '@/components/motion/env'
import { Reveal } from './Reveal'
import { DirectionPreview, GapPreview, MatrixPreview } from './previews'

const SECTIONS = [
  { id: 'top', label: 'Intro' },
  { id: 'journey', label: 'How it works' },
  { id: 'matrix', label: 'Compare' },
  { id: 'gaps', label: 'Gaps' },
  { id: 'directions', label: 'Directions' },
  { id: 'more', label: 'Also included' },
  { id: 'principles', label: 'Principles' },
  { id: 'start', label: 'Get started' },
]

const H2 = 'font-display text-[clamp(2.4rem,5vw,4rem)] leading-[1.02] tracking-[-0.02em] text-balance'

export function LandingPage() {
  useDocumentTitle('Scholia — From research idea to direction')
  const { user } = useAuth()
  const cta = user ? { to: '/projects', label: 'Open your workspace' } : { to: '/login', label: 'Sign in to start' }

  return (
    <main id="main" className="overflow-x-clip">
      <ScrollProgress />
      <SectionDots />
      <div id="top"><Hero /></div>

      <Stats />
      <Journey />

      <div id="features">
        <FeatureRow id="matrix" glow="251 162 208" step="Step 3 · Compare papers" title="Every paper, *side* by side"
          body="The AI reads each included paper into the same fields, from research problem to future work. The comparison matrix lines them up so patterns and holes show at a glance — and any value opens the quote it came from."
          points={['Click a value to see its source quote and location, then mark whether it matches', 'Fields a paper doesn’t report show “Not reported” instead of a guess', 'Search, filter and choose columns; the paper column and header stay in view as you scroll']}
          preview={<MatrixPreview />} />
        <FeatureRow id="gaps" flip tone="surface" glow="146 185 227" step="Steps 4–5 · Find and validate gaps" title="Gaps that face a *counter-search*"
          body="A research gap is a claim, so it has to earn its place. Each candidate shows the quotes it rests on and says whether an author stated it or the AI inferred it. Ask for a check and the app searches for counter-evidence."
          points={['Author-stated limitations and AI inferences are labelled differently', 'A check lists every source it found, with its stance and quote', 'You decide whether a gap holds up; gaps marked not supported stay visible, struck through']}
          preview={<GapPreview />} />
        <FeatureRow id="directions" glow="255 196 164" step="Step 6 · Choose a direction" title="Directions you can *defend*"
          body="Gaps turn into research directions, each with a research question, a method and an honest list of what is still uncertain."
          points={['Novelty, feasibility and impact scored out of 5, with the reasoning shown', 'Directions that were not scored say so, instead of posing as a ranking', 'Choose the direction to pursue — and change your mind later']}
          preview={<DirectionPreview />} />
      </div>

      <More />
      <Principles />

      <section id="start" aria-labelledby="start-h" className="on-dark relative isolate scroll-mt-14 overflow-hidden px-4 py-28 text-center text-white lg:py-40" style={{ background: HERO_BG }}>
        <Aurora />
        <div className="relative mx-auto max-w-3xl">
          <SplitText as="h2" id="start-h" text="Bring your first *idea* in." emClassName="text-aurora italic"
            className="font-display text-[clamp(3rem,8vw,6.5rem)] leading-[0.98] tracking-[-0.02em] text-balance" />
          <Reveal from="up" delay={0.3}>
            <p className="mx-auto mt-6 max-w-md text-white/70">Start with your own idea, or first explore every step with made-up sample data — nothing is saved.</p>
            <div className="mt-10">
              <Magnetic>
                <Link to={cta.to}
                  className="group inline-flex h-14 items-center gap-2.5 rounded-full bg-peach px-8 text-base font-semibold text-night no-underline shadow-[0_10px_40px_-10px_rgb(255_196_164/0.7)] transition-[background-color,box-shadow] duration-300 hover:bg-pink hover:shadow-[0_14px_50px_-8px_rgb(251_162_208/0.8)] active:scale-[0.97]">
                  {cta.label}
                  <ArrowRight aria-hidden size={18} className="transition-transform duration-300 group-hover:translate-x-1" />
                </Link>
              </Magnetic>
            </div>
            <p className="mt-6 text-sm"><Link to="/demo" className="text-white/80 underline underline-offset-4 hover:text-white">Explore with sample data</Link></p>
          </Reveal>
        </div>
      </section>

      <footer className="on-dark border-t border-white/10 px-4 py-6 text-center text-xs text-white/50" style={{ background: HERO_BG }}>
        Scholia · Research Discovery Platform. AI output can be wrong — check the quotes before you rely on it.
      </footer>
    </main>
  )
}

/* ───────────── Numbers that count up ───────────── */

function Stats() {
  const items = [
    { n: 6, label: 'research steps, one evidence trail' },
    { n: 3, label: 'scores behind each direction, each out of 5' },
    { n: 0, label: 'gaps confirmed without your review' },
  ]
  return (
    <section aria-label="At a glance" className="relative z-10 bg-canvas px-4 pb-20 lg:pb-28">
      <dl className="mx-auto -mt-10 grid max-w-6xl gap-y-8 rounded-3xl border border-line bg-surface px-6 py-10 shadow-[0_30px_80px_-40px_rgb(75_91_200/0.35)] sm:grid-cols-3 sm:px-10 lg:-mt-16 lg:py-12">
        {items.map((s, i) => (
          <Reveal key={s.label} from="up" delay={i * 0.1} className="flex flex-col sm:border-l sm:border-line sm:pl-8 sm:first:border-l-0 sm:first:pl-0">
            <dd className="order-1 font-display text-6xl leading-none text-brand sm:text-7xl"><CountUp to={s.n} /></dd>
            <dt className="order-2 mt-3 max-w-[14rem] text-sm text-ink-soft">{s.label}</dt>
          </Reveal>
        ))}
      </dl>
    </section>
  )
}

/* ───────────── "How it works": pinned, scroll drives it sideways ───────────── */

/** The unnumbered starting point, then the six numbered steps of the research journey. */
const JOURNEY: { icon: LucideIcon; label: string; text: string; tint: string; intro?: boolean }[] = [
  { icon: Lightbulb, label: 'Start with an idea', intro: true, tint: 'bg-periwinkle/15 border-periwinkle/40', text: 'Type a rough question in your own words. You don’t need keywords or a finished hypothesis.' },
  { icon: MessagesSquare, label: 'Clarify your idea', tint: 'bg-sky/25 border-sky/60', text: 'A chat asks about one detail at a time and suggests answers. “I’m not sure” is always an option.' },
  { icon: Search, label: 'Find papers', tint: 'bg-peach/30 border-peach/70', text: 'Search from your research profile, add a paper by hand, or upload the PDF of an ML paper with benchmark results. Include or exclude papers; excluded ones can be restored.' },
  { icon: Table2, label: 'Compare papers', tint: 'bg-pink/25 border-pink/60', text: 'The AI reads each included paper into the same fields. Compare them in one matrix and open the quote behind any value.' },
  { icon: Target, label: 'Find gaps', tint: 'bg-lilac/20 border-lilac/50', text: 'Candidate gaps built from the papers, each labelled as an author-stated limitation or an AI inference.' },
  { icon: ShieldCheck, label: 'Validate gaps', tint: 'bg-periwinkle/15 border-periwinkle/40', text: 'Run a counter-evidence search on a gap, read what it found, then decide whether the evidence supports it.' },
  { icon: Compass, label: 'Choose a direction', tint: 'bg-sky/25 border-sky/60', text: 'Validate a gap to get proposed directions, each with a question, a method and scores for novelty, feasibility and impact. The choice is yours.' },
]
const STEP_COUNT = JOURNEY.filter((s) => !s.intro).length
/** Step number of a card: the intro has none, so numbering starts at the first real step. */
const stepOf = (i: number) => (JOURNEY[0].intro ? i : i + 1)

function useMedia(query: string) {
  const [match, setMatch] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const m = matchMedia(query)
    const on = () => setMatch(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [query])
  return match
}

function Journey() {
  // Pinned storytelling needs room and motion; otherwise fall back to a swipeable strip.
  const pinned = useMedia('(min-width: 768px) and (min-height: 560px) and (prefers-reduced-motion: no-preference)')
  return pinned ? <PinnedJourney /> : <JourneyStrip />
}

function JourneyCard({ i, step, cardRef }: { i: number; step: (typeof JOURNEY)[number]; cardRef?: (el: HTMLElement | null) => void }) {
  const { icon: Icon, label, text, tint, intro } = step
  return (
    <article ref={cardRef} className={clsx('relative w-[min(26rem,78vw)] shrink-0 overflow-hidden rounded-3xl border p-7 backdrop-blur-sm', tint)}>
      {!intro && <span aria-hidden className="pointer-events-none absolute -right-2 -top-6 select-none font-display text-[9rem] italic leading-none text-ink/[0.07]">{stepOf(i)}</span>}
      <span className="relative flex size-12 items-center justify-center rounded-2xl bg-surface/80 text-brand shadow-sm"><Icon aria-hidden size={22} /></span>
      {intro && <p className="relative mt-6 font-mono text-xs uppercase tracking-[0.1em] text-ink-faint">Before step 1</p>}
      <h3 className={clsx('relative text-[2.6rem] leading-[1.05]', intro ? 'mt-2' : 'mt-10')}><span className="sr-only">{intro ? 'Starting point: ' : `Step ${stepOf(i)} of ${STEP_COUNT}: `}</span>{label}</h3>
      <p className="relative mt-3 text-[0.95rem] leading-relaxed text-ink-soft">{text}</p>
    </article>
  )
}

function PinnedJourney() {
  const section = useRef<HTMLElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const fill = useRef<HTMLDivElement>(null)
  const counter = useRef<HTMLSpanElement>(null)
  const cards = useRef<(HTMLElement | null)[]>([])

  useEffect(() => {
    let raf = 0
    const update = () => {
      const s = section.current, t = track.current
      if (!s || !t) return
      const p = Math.min(1, Math.max(0, -s.getBoundingClientRect().top / (s.offsetHeight - innerHeight)))
      const dist = Math.max(0, t.scrollWidth - (t.parentElement as HTMLElement).clientWidth)
      t.style.transform = `translate3d(${-p * dist}px,0,0)`
      if (fill.current) fill.current.style.transform = `scaleX(${p})`

      // The card nearest the middle of the screen grows and brightens; the rest recede.
      let best = 0, bestD = Infinity
      cards.current.forEach((c, i) => {
        if (!c) return
        const r = c.getBoundingClientRect()
        const d = Math.abs(r.left + r.width / 2 - innerWidth / 2)
        const k = Math.max(0, 1 - d / (innerWidth * 0.55))
        c.style.transform = `scale(${0.9 + 0.1 * k})`
        c.style.opacity = String(0.4 + 0.6 * k)
        if (d < bestD) { bestD = d; best = i }
      })
      // The intro card leads into step 1, so the counter shows 01 for it too.
      if (counter.current) counter.current.textContent = String(Math.max(1, stepOf(best))).padStart(2, '0')
    }
    const onScroll = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(update) }
    update()
    addEventListener('scroll', onScroll, { passive: true })
    addEventListener('resize', onScroll)
    return () => { removeEventListener('scroll', onScroll); removeEventListener('resize', onScroll); cancelAnimationFrame(raf) }
  }, [])

  return (
    <section ref={section} id="journey" aria-labelledby="journey-h" className="relative scroll-mt-14 bg-canvas"
      style={{ height: `${JOURNEY.length * 48 + 52}vh` }}>
      <div className="sticky top-14 flex h-[calc(100svh-3.5rem)] flex-col justify-center overflow-hidden">
        <div className="mx-auto w-full max-w-6xl px-4">
          <p className="eyebrow">How it works</p>
          <div className="mt-2 flex flex-wrap items-end justify-between gap-6">
            <SplitText as="h2" id="journey-h" text="From a rough idea to a direction you can *defend*" emClassName="mark italic"
              className={clsx(H2, 'max-w-3xl')} />
            <p className="font-display text-7xl leading-none text-ink" aria-hidden>
              <span ref={counter} className="tabular">01</span><span className="text-3xl text-ink-faint"> / {String(STEP_COUNT).padStart(2, '0')}</span>
            </p>
          </div>
          <div className="mt-6 h-px w-full bg-line" aria-hidden>
            <div ref={fill} className="h-px origin-left scale-x-0 bg-gradient-to-r from-periwinkle via-lilac to-pink" />
          </div>
        </div>

        <div className="mt-8 overflow-hidden">
          <div ref={track} className="flex gap-6 will-change-transform"
            style={{ paddingLeft: 'calc(50vw - 13rem)', paddingRight: 'calc(50vw - 13rem)' }}>
            {JOURNEY.map((step, i) => <JourneyCard key={step.label} i={i} step={step} cardRef={(el) => { cards.current[i] = el }} />)}
          </div>
        </div>
        <p className="sr-only">Scroll down to move through the six steps.</p>
      </div>
    </section>
  )
}

function JourneyStrip() {
  const scroller = useRef<HTMLDivElement>(null)
  const [edge, setEdge] = useState({ start: true, end: false })

  const measure = () => {
    const el = scroller.current
    if (el) setEdge({ start: el.scrollLeft < 8, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 8 })
  }
  useEffect(measure, [])

  const step = (dir: 1 | -1) => {
    const el = scroller.current
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }

  return (
    <section id="journey" aria-labelledby="journey-h" className="scroll-mt-14 bg-canvas py-16">
      <div className="mx-auto max-w-6xl px-4">
        <Reveal from="left" className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl">
            <p className="eyebrow">How it works</p>
            <h2 id="journey-h" className={clsx(H2, 'mt-2')}>From a rough idea to a direction you can <em className="mark">defend</em></h2>
            <p className="mt-3 text-ink-soft">Six steps, each one handing its evidence to the next. Swipe or use the arrows to walk through them.</p>
          </div>
          <div className="flex gap-1" role="group" aria-label="Scroll steps">
            <IconButton label="Previous steps" icon={ChevronLeft} disabled={edge.start} onClick={() => step(-1)} className="border border-line-strong bg-surface" />
            <IconButton label="Next steps" icon={ChevronRight} disabled={edge.end} onClick={() => step(1)} className="border border-line-strong bg-surface" />
          </div>
        </Reveal>
      </div>
      <div ref={scroller} onScroll={measure} tabIndex={0} role="region" aria-label="Research steps, scrollable"
        className="mt-8 flex snap-x snap-mandatory gap-4 overflow-x-auto px-4 pb-4 [scrollbar-width:thin]">
        {JOURNEY.map((step, i) => <div key={step.label} className="snap-start"><JourneyCard i={i} step={step} /></div>)}
      </div>
    </section>
  )
}

/* ───────────── Feature rows: words rise, copy and screen slide in from opposite sides ───────────── */

function FeatureRow({ id, step, title, body, points, preview, glow, flip, tone = 'canvas' }: {
  id: string; step: string; title: string; body: string; points: string[]; preview: ReactNode
  glow: string; flip?: boolean; tone?: 'canvas' | 'surface'
}) {
  return (
    <section id={id} aria-labelledby={`${id}-h`}
      className={clsx('relative scroll-mt-14 overflow-hidden py-20 lg:py-32', tone === 'canvas' ? 'bg-canvas' : 'bg-surface')}>
      <div className="mx-auto grid max-w-6xl items-center gap-12 px-4 lg:grid-cols-2 lg:gap-20">
        <div className={clsx(flip && 'lg:order-2')}>
          <Reveal from={flip ? 'right' : 'left'}><p className="eyebrow">{step}</p></Reveal>
          <SplitText as="h2" id={`${id}-h`} text={title} emClassName="mark italic" className={clsx(H2, 'mt-3')} />
          <Reveal from={flip ? 'right' : 'left'} delay={0.15}>
            <p className="mt-6 text-[1.05rem] leading-relaxed text-ink-soft">{body}</p>
            <ul className="mt-7 space-y-3.5">
              {points.map((p) => (
                <li key={p} className="flex items-start gap-3 text-[0.95rem]">
                  <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-brand text-white"><Check aria-hidden size={12} strokeWidth={3} /></span>
                  {p}
                </li>
              ))}
            </ul>
          </Reveal>
        </div>
        <Reveal from="zoom" delay={0.1} className="relative min-w-0">
          <Glow color={glow} className="left-1/2 top-1/2 size-[150%] -translate-x-1/2 -translate-y-1/2" />
          <div className="drift relative"><Tilt>{preview}</Tilt></div>
        </Reveal>
      </div>
    </section>
  )
}

/* ───────────── Smaller features ───────────── */

const MORE: { icon: LucideIcon; title: string; text: string; spot: string }[] = [
  { icon: MessagesSquare, title: 'Guided clarification', spot: 'rgb(91 120 232 / 0.22)', text: 'Turn a vague idea into a research profile, detail by detail, and you can see whether each answer came from you, a paper or the AI.' },
  { icon: Search, title: 'Paper screening', spot: 'rgb(146 185 227 / 0.3)', text: 'Search, filter and sort results. Excluded papers stay on the list and can be restored; removing a paper always asks first.' },
  { icon: FileUp, title: 'Your own papers', spot: 'rgb(249 169 143 / 0.4)', text: 'When the search misses a paper you need, add it by hand, or upload the PDF of an ML paper with benchmark results.' },
  { icon: Download, title: 'BibTeX and evidence export', spot: 'rgb(245 139 216 / 0.3)', text: 'Download your included papers as BibTeX, or the project’s quotes as a JSON evidence pack for a reviewer.' },
  { icon: History, title: 'Evidence and history', spot: 'rgb(198 136 235 / 0.28)', text: 'One page collects every quote with its location, plus a record of what you and the AI did.' },
  { icon: SearchCheck, title: 'Visible search scope', spot: 'rgb(91 120 232 / 0.22)', text: 'Every search keeps its query, source, date and result count, so you know what was — and wasn’t — covered.' },
]

function More() {
  return (
    <section id="more" aria-labelledby="more-h" className="scroll-mt-14 bg-canvas py-20 lg:py-32">
      <div className="mx-auto max-w-6xl px-4">
        <p className="eyebrow">Also included</p>
        <SplitText as="h2" id="more-h" text="The details that make it *usable* every day" emClassName="mark italic" className={clsx(H2, 'mt-3 max-w-3xl')} />
        <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {MORE.map(({ icon: Icon, title, text, spot }, i) => (
            <li key={title}>
              <Reveal from="up" delay={(i % 3) * 0.1} className="h-full">
                <SpotCard spot={spot} className="lift h-full rounded-3xl border border-line bg-surface p-6">
                  <span className="flex size-10 items-center justify-center rounded-xl bg-brand-soft text-brand"><Icon aria-hidden size={19} /></span>
                  <h3 className="mt-5">{title}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-ink-soft">{text}</p>
                </SpotCard>
              </Reveal>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

/* ───────────── Principles ───────────── */

const PRINCIPLES: { icon: LucideIcon; title: string; text: string; spot: string; accent: string }[] = [
  { icon: Quote, title: 'Answers come with quotes', spot: 'rgb(91 120 232 / 0.4)', accent: 'text-periwinkle', text: 'Extracted values and gaps show the source quote when there is one. When none is attached, the app says so and asks you to check the paper.' },
  { icon: ShieldCheck, title: 'Unknown stays unknown', spot: 'rgb(198 136 235 / 0.4)', accent: 'text-lilac', text: 'A field the paper doesn’t report shows “Not reported”. The AI is instructed not to fill it with a guess.' },
  { icon: UserCheck, title: 'You stay in control', spot: 'rgb(245 139 216 / 0.4)', accent: 'text-pink', text: 'The AI proposes, you decide. A gap changes status only when you review it, and the direction you choose is your call.' },
]

function Principles() {
  return (
    <section id="principles" aria-labelledby="principles-h" className="on-dark relative isolate scroll-mt-14 overflow-hidden px-4 py-20 text-white lg:py-32" style={{ background: HERO_BG }}>
      <Aurora className="opacity-70" />
      <div className="relative mx-auto max-w-6xl">
        <p className="eyebrow !text-white/50">Principles</p>
        <SplitText as="h2" id="principles-h" text="Built so you can *check* the AI’s work" emClassName="text-aurora italic"
          className={clsx(H2, 'mt-3 max-w-3xl text-white')} />
        <ul className="mt-12 grid gap-5 md:grid-cols-3">
          {PRINCIPLES.map(({ icon: Icon, title, text, spot, accent }, i) => (
            <li key={title}>
              <Reveal from="up" delay={i * 0.14} className="h-full">
                <SpotCard spot={spot} className="lift h-full rounded-3xl border border-white/10 bg-white/[0.05] p-7 backdrop-blur-md">
                  <Icon aria-hidden size={24} className={accent} />
                  <h3 className="mt-6 text-white">{title}</h3>
                  <p className="mt-3 text-sm leading-relaxed text-white/70">{text}</p>
                </SpotCard>
              </Reveal>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

/* ───────────── Side dots: where you are on the page, and a way to jump ───────────── */

function SectionDots() {
  const [active, setActive] = useState('top')

  useEffect(() => {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) setActive(e.target.id)
    }, { rootMargin: '-45% 0px -50% 0px' }) // only the section crossing the middle of the viewport counts
    SECTIONS.forEach(({ id }) => { const el = document.getElementById(id); if (el) io.observe(el) })
    return () => io.disconnect()
  }, [])

  return (
    <nav aria-label="Page sections" className="fixed right-3 top-1/2 z-30 hidden -translate-y-1/2 lg:block">
      <ul className="flex flex-col rounded-full border border-line bg-surface/85 px-0.5 py-1.5 shadow-pop backdrop-blur">
        {SECTIONS.map(({ id, label }) => (
          <li key={id}>
            <a href={`#${id}`} aria-label={label} aria-current={active === id ? 'true' : undefined}
              className="group relative flex size-6 items-center justify-center rounded-full">
              <span className={clsx('rounded-full transition-all duration-500 ease-[var(--ease-spring)]', active === id ? 'size-3 bg-brand' : 'size-2 bg-line-strong group-hover:bg-ink-faint')} />
              <span aria-hidden className="pointer-events-none absolute right-8 whitespace-nowrap rounded-md bg-ink px-2 py-1 text-xs text-white opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">
                {label}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  )
}
