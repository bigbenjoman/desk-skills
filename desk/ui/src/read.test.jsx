import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRead } from './read.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let seen;
function Probe({ get, url, again }) {
  seen = useRead(get, url, again);
  return null;
}

afterEach(() => { cleanup(); seen = undefined; });

describe('useRead', () => {
  it('reads a 200 into data', async () => {
    render(<Probe get={vi.fn(async () => json({ a: 1 }))} url="/a" />);
    await vi.waitFor(() => expect(seen.data).toEqual({ a: 1 }));
    expect(seen.failed).toBe(false);
  });

  it('starts empty when the url changes', async () => {
    const get = vi.fn(async (u) => (u === '/a' ? json({ a: 1 }) : new Promise(() => {})));
    const { rerender } = render(<Probe get={get} url="/a" />);
    await vi.waitFor(() => expect(seen.data).toEqual({ a: 1 }));
    rerender(<Probe get={get} url="/b" />);
    expect(seen.data).toBe(null);
    expect(seen.failed).toBe(false);
  });

  it('keeps the last good read of the same url when a read again fails', async () => {
    let up = true;
    const get = vi.fn(async () => (up ? json({ a: 1 }) : Promise.reject(new Error('down'))));
    const { rerender } = render(<Probe get={get} url="/a" again="1" />);
    await vi.waitFor(() => expect(seen.data).toEqual({ a: 1 }));
    up = false;
    rerender(<Probe get={get} url="/a" again="2" />);
    await vi.waitFor(() => expect(seen.failed).toBe(true));
    expect(seen.data).toEqual({ a: 1 });
    expect(seen.status).toBe(null);
  });

  it("names the server's answer and message on a failed read", async () => {
    render(<Probe get={vi.fn(async () => json({ error: { message: 'No such route.' } }, 404))} url="/a" />);
    await vi.waitFor(() => expect(seen.failed).toBe(true));
    expect(seen).toMatchObject({ data: null, status: 404, error: 'No such route.' });
  });
});
