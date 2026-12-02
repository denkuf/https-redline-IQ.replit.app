import { QueryClient, QueryFunction } from "@tanstack/react-query";

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    const text = (await res.text()) || res.statusText;
    let message = text;
    let code: string | undefined;
    let retryAfterSeconds: number | undefined;
    try {
      const body = JSON.parse(text);
      message = body.message || text;
      code = typeof body.code === "string" ? body.code : undefined;
      const retryValue = Number(body.retryAfterSeconds ?? res.headers.get("Retry-After"));
      if (Number.isFinite(retryValue) && retryValue > 0) retryAfterSeconds = Math.ceil(retryValue);
    } catch {
      const retryValue = Number(res.headers.get("Retry-After"));
      if (Number.isFinite(retryValue) && retryValue > 0) retryAfterSeconds = Math.ceil(retryValue);
    }
    const error = new Error(`${res.status}: ${message}`) as Error & { code?: string; retryAfterSeconds?: number };
    error.code = code;
    error.retryAfterSeconds = retryAfterSeconds;
    throw error;
  }
}

export function isUnreadableUploadError(error: unknown): error is Error & { code: "UPLOAD_UNREADABLE" } {
  return error instanceof Error && (error as Error & { code?: string }).code === "UPLOAD_UNREADABLE";
}

const pendingKeys = new Map<string, string>();
const aiEndpoint = /^\/api\/(?:contracts(?:\/upload|\/\d+\/(?:reanalyze|answers|compare))?|quick-scan|quick-scans\/\d+\/retry|screenshot-intelligence|advocate-chat|negotiation-coach|emergency)$/;
export async function aiFetch(url: string, options: RequestInit): Promise<Response> {
  const body = options.body;
  const identity = url + (body instanceof FormData
    ? JSON.stringify(Array.from(body.entries()).map(([key, value]) => [key, typeof value === "string" ? value : [value.name, value.size, value.lastModified]]))
    : String(body || ""));
  if (pendingKeys.size > 100) pendingKeys.clear();
  const key = pendingKeys.get(identity) || crypto.randomUUID();
  pendingKeys.set(identity, key);
  try {
    const res = await fetch(url, {
      ...options, credentials: "include", signal: AbortSignal.timeout(url.endsWith("/compare") ? 330000 : 120000),
      headers: { ...options.headers, "Idempotency-Key": key },
    });
    await throwIfResNotOk(res);
    pendingKeys.delete(identity);
    return res;
  } catch (error) {
    if (error instanceof DOMException && ["TimeoutError", "AbortError"].includes(error.name)) {
      throw new Error("Processing timed out. Your input is preserved. Retry to recover the saved result without creating a duplicate.");
    }
    throw error;
  }
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<Response> {
  const request = method === "POST" && aiEndpoint.test(url) ? aiFetch : fetch;
  const res = await request(url, {
    method,
    headers: data ? { "Content-Type": "application/json" } : {},
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: {
  on401: UnauthorizedBehavior;
}) => QueryFunction<T> =
  ({ on401: unauthorizedBehavior }) =>
  async ({ queryKey }) => {
    const res = await fetch(queryKey.join("/") as string, {
      credentials: "include",
    });

    if (unauthorizedBehavior === "returnNull" && res.status === 401) {
      return null;
    }

    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: Infinity,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
