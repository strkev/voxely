/**
 * Same-origin JSON API helper. Authentication is the HttpOnly, SameSite=Strict
 * session cookie – JavaScript never sees a token.
 */
export interface ApiResult<T> {
    ok: boolean;
    status: number;
    data: T & { error?: string };
}

export async function api<T = Record<string, unknown>>(
    path: string,
    options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<ApiResult<T>> {
    const init: RequestInit = {
        method: options.method ?? (options.body !== undefined ? 'POST' : 'GET'),
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        signal: options.signal,
    };
    if (options.body !== undefined) {
        (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
        init.body = JSON.stringify(options.body);
    }
    let res: Response;
    try {
        res = await fetch(path, init);
    } catch {
        return { ok: false, status: 0, data: { error: 'Network error' } as T & { error?: string } };
    }
    let data: T & { error?: string };
    try {
        data = res.status === 204 ? ({} as T) : await res.json();
    } catch {
        data = {} as T & { error?: string };
    }
    if (!res.ok && !data.error) data.error = `Request failed (${res.status})`;
    return { ok: res.ok, status: res.status, data };
}

/** Throws on failure – for call sites that prefer exceptions. */
export async function apiOrThrow<T = Record<string, unknown>>(
    path: string,
    options?: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<T> {
    const r = await api<T>(path, options);
    if (!r.ok) throw new Error(r.data.error);
    return r.data;
}
