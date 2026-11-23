// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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

const hint = /Password contains accented characters/

beforeEach(() => {
  auth.signIn.mockReset().mockResolvedValue(null)
  auth.register.mockReset().mockResolvedValue(null)
})

it('shows the accent hint while masked or visible and submits unchanged Unicode', async () => {
  render(<MemoryRouter><LoginPage /></MemoryRouter>)
  const input = screen.getByLabelText('Password', { exact: true })
  const password = 'An-đỏ42'
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'test@example.com' } })
  fireEvent.change(input, { target: { value: 'An-do42' } })
  expect(screen.queryByText(hint)).toBeNull()

  fireEvent.change(input, { target: { value: password } })
  expect(input).toHaveAttribute('type', 'password')
  expect(input).toHaveAccessibleDescription(hint)
  expect(screen.getByText(hint)).not.toHaveTextContent(password)
  fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
  expect(input).toHaveValue(password)
  expect(screen.getByText(hint)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Sign in', exact: true }))
  await waitFor(() => expect(auth.signIn).toHaveBeenCalledExactlyOnceWith('test@example.com', password))

  fireEvent.change(input, { target: { value: 'An-do42' } })
  expect(screen.queryByText(hint)).toBeNull()
})

it('describes which signup field has accents and preserves decomposed Unicode on submit', async () => {
  render(<MemoryRouter><RegisterPage /></MemoryRouter>)
  const input = screen.getByLabelText('Password', { exact: true })
  const confirm = screen.getByLabelText('Confirm password')
  const password = 'Con-Café42'.normalize('NFD')
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Test User' } })
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'test@example.com' } })
  fireEvent.change(confirm, { target: { value: password } })
  expect(input).not.toHaveAccessibleDescription(hint)
  expect(confirm).toHaveAccessibleDescription(hint)
  fireEvent.change(input, { target: { value: password } })
  expect(input).toHaveAccessibleDescription(hint)
  fireEvent.click(screen.getByRole('button', { name: 'Create account' }))
  await waitFor(() => expect(auth.register).toHaveBeenCalledExactlyOnceWith('Test User', 'test@example.com', password))
})
