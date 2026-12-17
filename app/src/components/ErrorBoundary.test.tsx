import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../lib/api', () => ({ api }));
import { ErrorBoundary } from './ErrorBoundary';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const Broken = (): never => { throw new Error('boom'); };

it('shows a plain message and reports the crash', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  render(<ErrorBoundary><Broken /></ErrorBoundary>);
  expect(screen.getByRole('alert').textContent).toContain('This screen stopped working');
  expect(api).toHaveBeenCalledWith('/client-errors', expect.objectContaining({ method: 'POST', body: expect.objectContaining({ message: 'boom' }) }));
});
it('stays out of the way when nothing is wrong', () => {
  render(<ErrorBoundary><p>fine</p></ErrorBoundary>);
  expect(screen.getByText('fine')).toBeTruthy();
});
