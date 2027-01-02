/** Calls to the web Worker's own `/api/*` routes. */

/** A refusal, carrying the service's own words from its problem+json body. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export interface ApiReply<T> {
  readonly data: T;
  /** False when the Worker answered from its small built-in data set because no gateway is bound. */
  readonly live: boolean;
}

/** The refusal a problem+json answer holds, or one that says only its status. */
export function refusalIn(status: number, body: Readonly<Record<string, unknown>> | null): ApiError {
  const detail = body?.["detail"] ?? body?.["title"];
  return new ApiError(
    status,
    typeof body?.["code"] === "string" ? body["code"] : "unavailable",
    typeof detail === "string" ? detail : `HTTP ${status}`,
  );
}

export async function callApi<T>(path: string, init: RequestInit = {}): Promise<ApiReply<T>> {
  const response = await fetch(path, { ...init, headers: { accept: "application/json", ...init.headers } });
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || body === null) throw refusalIn(response.status, body);
  return {
    // A `null` answer is an answer: only a reply with no `data` at all is the data itself.
    data: (Object.hasOwn(body, "data") ? body["data"] : body) as T,
    live: response.headers.get("x-open-gbr-source") === "gateway-live",
  };
}

export const postApi = <T>(path: string, body: unknown): Promise<ApiReply<T>> =>
  callApi<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const withBody = <T>(method: "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<ApiReply<T>> =>
  callApi<T>(path, {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });

export const putApi = <T>(path: string, body: unknown): Promise<ApiReply<T>> => withBody<T>("PUT", path, body);
export const patchApi = <T>(path: string, body: unknown): Promise<ApiReply<T>> => withBody<T>("PATCH", path, body);
export const deleteApi = <T>(path: string): Promise<ApiReply<T>> => withBody<T>("DELETE", path);
