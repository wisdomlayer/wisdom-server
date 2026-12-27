// Calls to the Wisdom server's API (/v1), with this person's token.
export interface Server {
  url: string;
  /** Each call names what it is answered with: a type of ../server/src/api.d.ts, or bytes. */
  get<T>(path: string, signal?: AbortSignal): Promise<T>;
  post<T>(path: string, json?: unknown): Promise<T>;
  patch<T>(path: string, json: unknown): Promise<T>;
  put<T>(path: string, body: Uint8Array): Promise<T>;
  putJson<T>(path: string, json: unknown): Promise<T>;
  delete<T>(path: string): Promise<T>;
}

export class ServerError extends Error {
  declare status: number;
  /** What a refusal says besides its sentence, such as the decisions close to a proposal. */
  declare detail?: Record<string, unknown>;
  constructor(status: number, message: string, detail?: Record<string, unknown>) { super(message); this.name = 'ServerError'; this.status = status; this.detail = detail; }
}
export class Unreachable extends Error {
  constructor(message: string) { super(message); this.name = 'Unreachable'; }
}

/** Lets this program see what happened while it was busy: `wisdom` runs with everything here waiting, and a server closes a connection nobody used meanwhile. Unseen, the next request would go out on it and fail. */
const catchUp = async () => { for (let i = 0; i < 2; i++) await new Promise(done => setImmediate(done)); };

export function client({ url, token }: { url: string; token: string }): Server {
  const call = async (method: string, path: string, { json, body, headers = {}, signal }: { json?: unknown; body?: Uint8Array; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<any> => {
    let res;
    await catchUp();
    try {
      res = await fetch(url + path, {
        method, signal,
        headers: { authorization: `Bearer ${token}`, ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
        body: json !== undefined ? JSON.stringify(json) : body as Uint8Array<ArrayBuffer> | undefined,
      });
    } catch (error) {
      throw new Unreachable(`The Wisdom server at ${url} cannot be reached (${(error as Error & { cause?: NodeJS.ErrnoException }).cause?.code ?? (error as Error).message}). Check server: in wisdom-team.yaml, or WISDOM_SERVER_URL.`);
    }
    if (!res.ok) {
      let message = `${res.status} ${res.statusText}`;
      let detail: Record<string, unknown> | undefined;
      try { const said = await res.json() as { error?: string; detail?: Record<string, unknown> }; message = said.error ?? message; detail = said.detail; } catch {}
      if (res.status === 401) message = `${message}. Run: wisdom server login ${url}`;
      throw new ServerError(res.status, message, detail);
    }
    return (res.headers.get('content-type') ?? '').includes('application/json') ? res.json() : Buffer.from(await res.arrayBuffer());
  };
  return {
    url,
    get: (path, signal) => call('GET', path, { signal }),
    post: (path, json) => call('POST', path, { json }),
    patch: (path, json) => call('PATCH', path, { json }),
    put: (path, body) => call('PUT', path, { body, headers: { 'content-type': 'application/octet-stream' } }),
    putJson: (path, json) => call('PUT', path, { json }),
    delete: path => call('DELETE', path),
  };
}
