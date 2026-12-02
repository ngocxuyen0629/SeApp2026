// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../src/api/http'
import { describeError } from '../src/api/client'
import { BusyNotice } from '../src/features/workspace/shared'

afterEach(() => vi.useRealTimers())

describe('BusyNotice', () => {
  it('says why buttons are disabled and counts the time while the AI works', () => {
    vi.useFakeTimers()
    render(<BusyNotice active />)
    expect(screen.getByRole('status')).toHaveTextContent(/buttons are disabled until it finishes/i)
    expect(screen.getByRole('status')).toHaveTextContent('(0:00)')
    act(() => { vi.advanceTimersByTime(75_000) })
    expect(screen.getByRole('status')).toHaveTextContent('(1:15)')
  })

  it('stays hidden when idle and until the optional delay has passed', () => {
    vi.useFakeTimers()
    const { rerender } = render(<BusyNotice active={false} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    rerender(<BusyNotice active after={12} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(13_000) })
    expect(screen.getByRole('status')).toBeInTheDocument()
  })
})

describe('describeError for a busy gap engine', () => {
  it('explains what to do instead of showing the raw code', () => {
    const text = describeError(new ApiError('Không tạo được khoảng trống nghiên cứu (GAP_ENGINE_BUSY)', 503))
    expect(text).not.toMatch(/GAP_ENGINE_BUSY/)
    expect(text).toMatch(/wait/)
  })
})
