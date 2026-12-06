// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ user: null, signIn: vi.fn(), register: vi.fn() }))
vi.mock('../src/store/auth', () => ({
  useAuth: () => auth,
  EMAIL_RE: /@/,
  MIN_PASSWORD: 6,
}))

import { LoginPage } from '../src/features/auth/LoginPage'
import { RegisterPage } from '../src/features/auth/RegisterPage'

beforeEach(() => {
  auth.signIn.mockReset().mockResolvedValue(null)
  auth.register.mockReset().mockResolvedValue(null)
})

it('shows only the changed Vietnamese character and sends the original password', async () => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>)
  const input = screen.getByLabelText('Password', { exact: true })
  const password = 'An-dỏ42'
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'test@example.com' } })
  fireEvent.change(input, { target: { value: 'An-do42' } })
  expect(screen.queryByText('ỏ', { exact: true })).toBeNull()

  fireEvent.change(input, { target: { value: password } })
  expect(input).toHaveAttribute('type', 'password')
  const character = screen.getByText('ỏ', { exact: true })
  expect(character).toBeVisible()
  expect(character.closest('[aria-hidden="true"]')).toHaveTextContent('••••ỏ••')
  expect(screen.queryByText(password, { exact: true })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
  expect(input).toHaveValue(password)
  expect(screen.queryByText('ỏ', { exact: true })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Sign in', exact: true }))
  await waitFor(() => expect(auth.signIn).toHaveBeenCalledExactlyOnceWith('test@example.com', password))
})

it('previews one decomposed character in signup and preserves the submitted Unicode', async () => {
  render(<MemoryRouter><RegisterPage /></MemoryRouter>)
  const input = screen.getByLabelText('Password', { exact: true })
  const confirm = screen.getByLabelText('Confirm password')
  const password = 'Con-Café42'.normalize('NFD')
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Test User' } })
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'test@example.com' } })
  fireEvent.change(confirm, { target: { value: 'Con-Cafe42' } })
  fireEvent.change(confirm, { target: { value: password } })
  expect(screen.getByText('é', { exact: true })).toBeVisible()
  fireEvent.blur(confirm)
  expect(screen.queryByText('é', { exact: true })).toBeNull()
  fireEvent.change(input, { target: { value: password } })
  expect(screen.queryByText('é', { exact: true })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  await waitFor(() => expect(auth.register).toHaveBeenCalledExactlyOnceWith('Test User', 'test@example.com', password))
})

it('fades the character into a dot in the same mask without swapping back to native text', () => {
  vi.useFakeTimers()
  try {
    render(<MemoryRouter><LoginPage /></MemoryRouter>)
    const input = screen.getByLabelText('Password', { exact: true })
    fireEvent.change(input, { target: { value: 't' } })
    expect(screen.getByText('t', { exact: true })).toBeVisible()
    fireEvent.change(input, { target: { value: 'to' } })
    expect(screen.getByText('o', { exact: true }).closest('[aria-hidden="true"]')).toHaveTextContent('•o')
    fireEvent.change(input, { target: { value: 'tô' } })
    const mask = screen.getByText('ô', { exact: true }).closest('[aria-hidden="true"]')
    expect(mask).toHaveTextContent('•ô')
    const characterCell = screen.getByText('ô', { exact: true }).parentElement
    act(() => vi.advanceTimersByTime(1500))
    expect(screen.queryByText('ô', { exact: true })).toBeNull()
    expect(mask).toBeInTheDocument()
    expect(mask).toHaveTextContent('••')
    expect(characterCell).toHaveTextContent('•')
    expect(input.style.color).toBe('transparent')
    expect(input).toHaveValue('tô')
  } finally {
    vi.useRealTimers()
  }
})
