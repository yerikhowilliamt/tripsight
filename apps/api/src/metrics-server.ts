import { createServer, type Server } from 'node:http';
import { collectDefaultMetrics, register } from 'prom-client';

// A separate listener, because the public port must not serve /metrics (System Design §8).
export async function startMetricsServer(port: number): Promise<Server> {
  collectDefaultMetrics();
  const server = createServer((req, res) => {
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
