export function BrandPattern({ fade = false }: { fade?: boolean }) {
  return <>
    <svg aria-hidden viewBox="0 0 400 200" preserveAspectRatio="xMaxYMid slice" className="pointer-events-none absolute inset-y-0 right-0 h-full w-3/5 opacity-30" style={fade ? { maskImage: 'linear-gradient(to right, transparent, black 35%)' } : undefined} fill="none" stroke="#fff" strokeWidth="1.2">
      <path d="M40 200 C80 140 20 100 120 70 S200 90 260 40 S360 20 400 0" />
      <path d="M80 200 C120 150 70 120 160 96 S240 110 300 64 S380 50 400 30" />
      <path d="M120 200 C160 160 120 140 200 120 S280 130 340 90 S390 80 400 62" />
      <circle cx="330" cy="120" r="46" /><circle cx="330" cy="120" r="72" /><circle cx="330" cy="120" r="98" />
    </svg>
    <span aria-hidden className="pointer-events-none absolute -right-6 -top-10 size-40 rounded-full bg-white/10" />
    <span aria-hidden className={fade ? 'pointer-events-none absolute bottom-3 left-[72%] size-4 rounded-full bg-pink/80' : 'pointer-events-none absolute bottom-4 right-24 size-6 rounded-full bg-pink/80'} />
    <span aria-hidden className={fade ? 'pointer-events-none absolute left-[45%] top-3 size-3 rounded-full bg-peach/90' : 'pointer-events-none absolute right-48 top-6 size-3 rounded-full bg-peach/90'} />
  </>
}

const patterns = {
  journey: ['M20 150 C130 145 140 25 260 38 S390 140 510 55', 'M40 175 C150 170 165 50 275 62 S400 160 520 80', 'M60 200 C170 195 190 75 290 86 S410 180 530 105'],
  papers: ['M40 160 Q150 20 250 90 T520 45', 'M20 190 Q150 50 250 120 T520 75', 'M0 220 Q150 80 250 150 T520 105'],
  compare: ['M30 145 C135 30 200 170 310 55 S430 25 520 80', 'M30 170 C135 55 200 195 310 80 S430 50 520 105', 'M30 195 C135 80 200 220 310 105 S430 75 520 130'],
  gaps: ['M60 160 C80 30 210 10 270 75 S400 130 520 15', 'M90 180 C110 50 220 35 285 95 S405 150 520 40', 'M120 200 C140 70 230 60 300 115 S410 170 520 65'],
  directions: ['M20 130 C130 155 180 10 295 35 S420 130 520 45', 'M10 155 C130 180 190 35 305 60 S430 155 520 70', 'M0 180 C130 205 200 60 315 85 S440 180 520 95'],
}

const dots = {
  journey: ['left-[43%] top-3', 'left-[72%] bottom-3'],
  papers: ['left-[38%] top-3', 'left-[76%] bottom-3'],
  compare: ['left-[45%] bottom-2', 'left-[70%] top-2'],
  gaps: ['left-[37%] top-2', 'left-[68%] bottom-2'],
  directions: ['left-[48%] bottom-2', 'left-[80%] top-2'],
}

export function BrandBackdrop({ variant }: { variant: keyof typeof patterns }) {
  return <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]">
    <svg viewBox="0 0 500 160" preserveAspectRatio="xMaxYMid slice" className="absolute inset-y-0 right-0 h-full w-3/5 opacity-25" style={{ maskImage: 'linear-gradient(to right, transparent, black 35%)' }} fill="none" stroke="white" strokeWidth="1.2">
      {patterns[variant].map((d) => <path key={d} d={d} />)}
      {variant === 'journey' && <><ellipse cx="390" cy="55" rx="75" ry="42" transform="rotate(-22 390 55)" /><ellipse cx="390" cy="55" rx="105" ry="62" transform="rotate(-22 390 55)" /></>}
      {variant === 'papers' && <><rect x="350" y="10" width="100" height="110" rx="14" transform="rotate(18 400 65)" /><rect x="370" y="24" width="100" height="110" rx="14" transform="rotate(18 420 79)" /></>}
      {variant === 'compare' && <><circle cx="390" cy="70" r="40" /><circle cx="390" cy="70" r="66" /></>}
      {variant === 'gaps' && <><path d="M350 10 L430 10 L470 75 L430 140 L350 140 L310 75 Z" /><path d="M365 35 L415 35 L440 75 L415 115 L365 115 L340 75 Z" /></>}
      {variant === 'directions' && <><path d="M350 95 L410 35 L470 95" /><path d="M370 110 L410 70 L450 110" /><circle cx="410" cy="75" r="55" /></>}
    </svg>
    <span className="absolute -right-8 -top-12 size-32 rounded-full bg-white/10" />
    <span className={`absolute size-2.5 rounded-full bg-peach/90 ${dots[variant][0]}`} />
    <span className={`absolute size-3 rounded-full bg-pink/80 ${dots[variant][1]}`} />
  </div>
}
