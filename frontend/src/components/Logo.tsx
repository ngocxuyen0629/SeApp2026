import clsx from 'clsx'

export function Logo({ className }: { className?: string }) {
  return (
    <img src="/logo.png" alt="" aria-hidden width={32} height={32} className={clsx('size-8 shrink-0 object-contain', className)} />
  )
}
