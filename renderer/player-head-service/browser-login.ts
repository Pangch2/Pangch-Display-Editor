import { shell } from 'electron';
import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';

/** Opens an OAuth page in the system browser and resolves with the token request fields for the code it sends back (PKCE). */
export async function browserLogin(endpoint: string, parameters: Record<string, string>, signal: AbortSignal): Promise<{ code: string; code_verifier: string; redirect_uri: string }> {
  signal.throwIfAborted();
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(32).toString('hex');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const server = createServer();
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
    });
    signal.throwIfAborted();
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('로그인 콜백을 열지 못했습니다.');
    const redirectUri = `http://localhost:${address.port}/callback`;
    const query = new URLSearchParams({ ...parameters, response_type: 'code', redirect_uri: redirectUri,
      state, code_challenge: challenge, code_challenge_method: 'S256' });
    const code = await new Promise<string>((resolve, reject) => {
      let finished = false;
      const onAbort = () => finish(signal.reason);
      const finish = (error?: Error, value?: string) => {
        if (finished) return;
        finished = true;
        signal.removeEventListener('abort', onAbort);
        error ? reject(error) : resolve(value!);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      server.on('request', (request, response) => {
        const url = new URL(request.url || '/', redirectUri);
        if (request.method !== 'GET' || url.pathname !== '/callback' || url.searchParams.get('state') !== state) {
          response.writeHead(400).end('Invalid login callback.'); return;
        }
        const value = url.searchParams.get('code');
        // The server closes once this resolves, so the page must be sent first.
        response.once('close', () => finish(value ? undefined : new Error('로그인이 취소되었거나 거부되었습니다.'), value || undefined));
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end('PDE로 돌아가세요. 이 창은 닫아도 됩니다.');
      });
      void shell.openExternal(`${endpoint}?${query}`).catch(error => finish(error));
    });
    return { code, code_verifier: verifier, redirect_uri: redirectUri };
  } finally {
    server.closeAllConnections(); server.close();
  }
}
