import clsx from 'clsx'

/** SEApp mark. The artwork is dark navy, so it sits on a white tile to stay legible on dark headers. */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={clsx('flex size-8 shrink-0 items-center justify-center rounded-md bg-white p-0.5 ring-1 ring-black/5', className)}>
      <img src="/logo.png" alt="" aria-hidden width={28} height={28} className="size-full object-contain" />
    </span>
  )
}
