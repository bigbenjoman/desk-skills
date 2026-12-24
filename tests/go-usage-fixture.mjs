// Loopback-only Go usage service for offline worker tests.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
const [, , portFile, fixture] = process.argv;
const { body } = JSON.parse(readFileSync(fixture, 'utf8'));
for (const window of Object.values(body.usage)) window.resetsAt = new Date(Date.now() + 3600e3).toISOString();
const server = createServer((req, res) => {
  if (req.url !== '/v1/usage' || req.headers.authorization !== 'Bearer k-plus') { res.writeHead(401).end(); return; }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
});
server.listen(0, '127.0.0.1', () => writeFileSync(portFile, String(server.address().port)));
