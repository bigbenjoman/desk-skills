// What the suites that start a local server share: a free port on 127.0.0.1, and one buffered request
// to it, answered as { status, headers, text }.
import { request } from 'node:http';
import { createServer } from 'node:net';

export const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

export function call(port, method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// An event stream from GET `path`, read as it comes: { events: [{ event, data }], opened (its status, null
// when the request failed), close() }.
export function eventStream(port, path, headers = {}) {
  const events = [];
  let req;
  const opened = new Promise((resolve) => {
    req = request({ host: '127.0.0.1', port, method: 'GET', path, agent: false, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1], data = /^data: (.*)$/m.exec(block)?.[1];
          if (event && data) events.push({ event, data: JSON.parse(data) });
        }
      });
      resolve(res.statusCode);
    });
    req.on('error', () => resolve(null));
    req.end();
  });
  return { events, opened, close: () => req.destroy() };
}
