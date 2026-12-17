// The server's snapshot. The window and the popover keep the last one in their saved copy
// (resources.js), so a reload with the server stopped still has it. Fetched by the page itself, because
// the window adds its per-load token only to the page's own requests.
export const SNAPSHOT = '/api/snapshot';

// The server's snapshot; null when the server refused. Throws when the server does not answer.
export async function loadSnapshot({ get = (u) => fetch(u) } = {}) {
  const response = await get(SNAPSHOT);
  if (response.status !== 200) return null;
  return response.json();
}
