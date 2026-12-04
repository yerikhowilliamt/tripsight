import { createServer, type Server } from 'node:http';
import { collectDefaultMetrics, register } from 'prom-client';

// The worker has no HTTP app of its own, so one small listener on an internal port serves both endpoints.
export async function startOpsServer(port: number): Promise<Server> {
  collectDefaultMetrics();
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      // A liveness probe only: PostgreSQL and Redis are checked once at start, not on every probe.
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}');
      return;
    }
    if (req.method !== 'GET' || req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    register.metrics().then(
      (body) => res.writeHead(200, { 'content-type': register.contentType }).end(body),
      () => res.writeHead(500).end(),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, resolve);
  });
  return server;
}
