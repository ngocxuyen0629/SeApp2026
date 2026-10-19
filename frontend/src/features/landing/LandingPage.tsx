import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'
import {
  ArrowRight, BookOpenText, Check, ChevronLeft, ChevronRight, Compass, Download, Keyboard, Lightbulb,
  MessagesSquare, Quote, Search, SearchCheck, ShieldCheck, Target, Undo2,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { useAuth } from '@/store/auth'
import { Hero } from '@/components/hero/Hero'
import { HERO_BG } from '@/components/hero/constants'
import { IconButton } from '@/components/ui'
import { Aurora, Glow } from '@/components/motion/Aurora'
import { CountUp } from '@/components/motion/CountUp'
import { Magnetic } from '@/components/motion/Magnetic'
import { Marquee } from '@/components/motion/Marquee'
import { ScrollProgress } from '@/components/motion/ScrollProgress'
import { SpotCard } from '@/components/motion/Spotlight'
import { SplitText } from '@/components/motion/SplitText'
import { Tilt } from '@/components/motion/Tilt'
import { prefersReducedMotion } from '@/components/motion/env'
import { Reveal } from './Reveal'
import { DirectionPreview, GapPreview, MatrixPreview, ReaderPreview } from './previews'

const SECTIONS = [
  { id: 'top', label: 'Intro' },
  { id: 'journey', label: 'How it works' },
  { id: 'reader', label: 'Reader' },
  { id: 'matrix', label: 'Matrix' },
  { id: 'gaps', label: 'Gaps' },
  { id: 'directions', label: 'Directions' },
  { id: 'more', label: 'Also included' },
  { id: 'principles', label: 'Principles' },
  { id: 'start', label: 'Get started' },
]

const H2 = 'font-display text-[clamp(2.4rem,5vw,4rem)] leading-[1.02] tracking-[-0.02em] text-balance'

export function LandingPage() {
  const { user } = useAuth()
  const cta = user ? { to: '/projects', label: 'Open your workspace' } : { to: '/login', label: 'Sign in to start' }

  return (
    <main id="main" className="overflow-x-clip">
      <ScrollProgress />
      <SectionDots />
      <div id="top"><Hero /></div>

      <div className="select-none overflow-hidden bg-canvas py-10 sm:py-14">
        <Marquee words={['Evidence', 'Quotes', 'Matrix', 'Gaps', 'Directions']} className="text-ink" seconds={46} />
        <div className="mt-2 sm:mt-4">
          <Marquee words={['Read', 'Compare', 'Verify', 'Decide']} reverse seconds={52} className="text-transparent [-webkit-text-stroke:1.5px_var(--color-line-strong)]" />
        </div>
      </div>

      <Stats />
      <Journey />

      <div id="features">
        <FeatureRow id="reader" glow="108 126 225" step="Step 4 · Understand" title="Read with the *evidence* open"
          body="Open a paper and the AI’s extraction sits next to the source. Every value links to the exact sentence it came from, so checking takes a click instead of a search."
          points={['Ten fields per paper, from research problem to future work', 'Fields the paper never reports say so — nothing is guessed', 'Edit any value; one click returns it to the extracted version']}
          preview={<ReaderPreview />} />
        <FeatureRow id="matrix" flip tone="surface" glow="251 162 208" step="Step 4 · Understand" title="Every paper, *side* by side"
          body="The literature matrix lines up all selected papers across the same fields, so patterns and holes show up at a glance. Select a cell to see the quote behind it."
          points={['Pin the paper column and header while you scroll', 'Show only the columns you need, export the rest to CSV', 'Abstract-only papers are flagged so you know what to trust']}
          preview={<MatrixPreview />} />
        <FeatureRow id="gaps" glow="146 185 227" step="Steps 5–6 · Gaps and validation" title="Gaps that survive a *counter-search*"
          body="A research gap is a claim, so it has to earn its place. Each one lists the quotes it rests on, separates what authors said from what the system inferred, and shows what was checked."
          points={['Author statements and system inferences are labelled differently', 'Five verification checks per gap, each with a plain-language reason', 'Refuted gaps stay visible, struck through, with the reason they were withdrawn']}
          preview={<GapPreview />} />
        <FeatureRow id="directions" flip tone="surface" glow="255 196 164" step="Step 7 · Directions" title="Directions you can *defend*"
          body="Validated gaps turn into ranked research directions, each with a research question, a method and an honest list of what could still go wrong."
          points={['Novelty, feasibility and impact scored 1–5, with a reason for every score', 'Counter-evidence and uncertainties listed before you commit', 'Choose or dismiss — and undo either']}
          preview={<DirectionPreview />} />
      </div>

      <More />
      <Principles />

      <section id="start" aria-labelledby="start-h" className="on-dark relative isolate scroll-mt-14 overflow-hidden px-4 py-28 text-center text-white lg:py-40" style={{ background: HERO_BG }}>
        <Aurora />
        <div className="relative mx-auto max-w-3xl">
          <SplitText as="h2" id="start-h" text="Bring your first *paper* in." emClassName="text-aurora italic"
            className="font-display text-[clamp(3rem,8vw,6.5rem)] leading-[0.98] tracking-[-0.02em] text-balance" />
          <Reveal from="up" delay={0.3}>
            <p className="mx-auto mt-6 max-w-md text-white/70">Open the demo project to explore every step with sample data — no setup needed.</p>
            <div className="mt-10">
              <Magnetic>
                <Link to={cta.to}
                  className="group inline-flex h-14 items-center gap-2.5 rounded-full bg-peach px-8 text-base font-semibold text-night no-underline shadow-[0_10px_40px_-10px_rgb(255_196_164/0.7)] transition-[background-color,box-shadow] duration-300 hover:bg-pink hover:shadow-[0_14px_50px_-8px_rgb(251_162_208/0.8)] active:scale-[0.97]">
                  {cta.label}
                  <ArrowRight aria-hidden size={18} className="transition-transform duration-300 group-hover:translate-x-1" />
                </Link>
              </Magnetic>
            </div>
          </Reveal>
        </div>
      </section>

      <footer className="on-dark border-t border-white/10 px-4 py-6 text-center text-xs text-white/50" style={{ background: HERO_BG }}>
        SEApp · Research Discovery Platform. This preview runs on fictional sample data; the AI service is not connected yet.
      </footer>
    </main>
  )
}

/* ───────────── Numbers that count up ───────────── */

function Stats() {
  const items = [
    { n: 7, label: 'research steps, one evidence trail' },
    { n: 10, label: 'fields read from every paper' },
    { n: 5, label: 'checks before a gap is trusted' },
    { n: 3, label: 'scores behind each direction' },
  ]
  return (
    <section aria-label="At a glance" className="bg-canvas px-4 pb-20 lg:pb-28">
      <dl className="mx-auto grid max-w-6xl gap-y-10 border-t border-line pt-12 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((s, i) => (
          <Reveal key={s.label} from="up" delay={i * 0.1} className="flex flex-col lg:border-l lg:border-line lg:pl-8 lg:first:border-l-0 lg:first:pl-0">
            <dd className="order-1 font-display text-7xl leading-none text-ink sm:text-8xl"><CountUp to={s.n} /></dd>
            <dt className="order-2 mt-3 max-w-[14rem] text-sm text-ink-soft">{s.label}</dt>
          </Reveal>
        ))}
      </dl>
    </section>
  )
}

/* ───────────── "How it works": pinned, scroll drives it sideways ───────────── */

const JOURNEY: { icon: LucideIcon; label: string; text: string; tint: string }[] = [
  { icon: Lightbulb, label: 'Idea', tint: 'bg-periwinkle/15 border-periwinkle/40', text: 'Start with a rough question. Your original wording stays as the anchor for everything after it.' },
  { icon: MessagesSquare, label: 'Clarify', tint: 'bg-sky/25 border-sky/60', text: 'A chat asks one question at a time and never assumes the answer. “I don’t know yet” is always allowed.' },
  { icon: Search, label: 'Find papers', tint: 'bg-peach/30 border-peach/70', text: 'Screen results by relevance. Select, exclude and restore — nothing is ever deleted.' },
  { icon: BookOpenText, label: 'Understand', tint: 'bg-pink/25 border-pink/60', text: 'Read each paper beside its extraction, then compare all of them in one matrix.' },
  { icon: Target, label: 'Gaps', tint: 'bg-lilac/20 border-lilac/50', text: 'Candidate gaps built from quotes, each labelled as an author statement or a system inference.' },
  { icon: ShieldCheck, label: 'Validate', tint: 'bg-periwinkle/15 border-periwinkle/40', text: 'Every gap is searched for counter-evidence. Weak or refuted claims are shown, not hidden.' },
  { icon: Compass, label: 'Directions', tint: 'bg-sky/25 border-sky/60', text: 'Ranked research directions with scores, reasons and what could still go wrong.' },
]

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
  const { icon: Icon, label, text, tint } = step
  return (
    <article ref={cardRef} className={clsx('relative w-[min(26rem,78vw)] shrink-0 overflow-hidden rounded-3xl border p-7 backdrop-blur-sm', tint)}>
      <span aria-hidden className="pointer-events-none absolute -right-2 -top-6 select-none font-display text-[9rem] italic leading-none text-ink/[0.07]">{i + 1}</span>
      <span className="relative flex size-12 items-center justify-center rounded-2xl bg-surface/80 text-brand shadow-sm"><Icon aria-hidden size={22} /></span>
      <h3 className="relative mt-10 text-[2.6rem]"><span className="sr-only">Step {i + 1}: </span>{label}</h3>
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
      if (counter.current) counter.current.textContent = String(best + 1).padStart(2, '0')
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
              <span ref={counter} className="tabular">01</span><span className="text-3xl text-ink-faint"> / 0{JOURNEY.length}</span>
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
        <p className="sr-only">Scroll down to move through the seven steps.</p>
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
            <p className="mt-3 text-ink-soft">Seven steps, each one handing its evidence to the next. Swipe or use the arrows to walk through them.</p>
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
  { icon: MessagesSquare, title: 'Guided clarification', spot: 'rgb(108 126 225 / 0.22)', text: 'Turn a vague idea into a problem profile, field by field, with each answer marked as yours, the paper’s or the AI’s.' },
  { icon: Search, title: 'Paper screening', spot: 'rgb(146 185 227 / 0.3)', text: 'Filter, sort and triage results. Duplicates are flagged and excluded papers can always be restored.' },
  { icon: Download, title: 'CSV export', spot: 'rgb(255 196 164 / 0.4)', text: 'Take the matrix into a spreadsheet or your write-up, with unreported fields kept explicit.' },
  { icon: Undo2, title: 'Undo everywhere', spot: 'rgb(251 162 208 / 0.3)', text: 'Selecting, excluding, editing and choosing a direction all offer an Undo instead of an “are you sure?”.' },
  { icon: Keyboard, title: 'Keyboard first', spot: 'rgb(198 136 235 / 0.28)', text: 'Move between papers with [ and ], save edits with Ctrl+Enter, and use every screen without a mouse.' },
  { icon: SearchCheck, title: 'Visible search scope', spot: 'rgb(108 126 225 / 0.22)', text: 'See which sources and queries were searched, so you know what a gap does — and doesn’t — cover.' },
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
  { icon: Quote, title: 'Every claim has a quote', spot: 'rgb(108 126 225 / 0.4)', accent: 'text-periwinkle', text: 'If a value can’t be traced to a sentence in the source, it is marked unverifiable — never presented as fact.' },
  { icon: ShieldCheck, title: 'Unknown stays unknown', spot: 'rgb(198 136 235 / 0.4)', accent: 'text-lilac', text: 'A paper that doesn’t report something shows “Not reported”. The AI is not allowed to fill the gap with a guess.' },
  { icon: Undo2, title: 'You stay in control', spot: 'rgb(251 162 208 / 0.4)', accent: 'text-pink', text: 'The AI proposes, you decide. Nothing is deleted, and every decision you make can be taken back.' },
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
