import type {
  ApiErrorBody,
  ChatStreamEvent,
  ConversationDto,
  DocumentDto,
  MessageDto,
  PublicUser,
} from "@citewise/shared";

/** Every non-2xx response becomes an ApiError carrying the server's stable error code. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: Record<string, string>,
    readonly body?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function toApiError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as (ApiErrorBody & Record<string, unknown>) | null;
  return new ApiError(
    res.status,
    body?.error?.code ?? "INTERNAL",
    body?.error?.message ?? "Something went wrong. Please try again.",
    body?.error?.fields,
    body,
  );
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: init.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json", ...init.headers } : init.headers,
  });
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const json = (body: unknown) => JSON.stringify(body);

export const api = {
  // ---- auth
  me: () => request<{ user: PublicUser }>("/auth/me"),
  signup: (email: string, password: string) =>
    request<{ user: PublicUser }>("/auth/signup", { method: "POST", body: json({ email, password }) }),
  login: (email: string, password: string) =>
    request<{ user: PublicUser }>("/auth/login", { method: "POST", body: json({ email, password }) }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  deleteAccount: (password: string) => request<void>("/auth/account", { method: "DELETE", body: json({ password }) }),

  // ---- documents
  listDocuments: () => request<{ documents: DocumentDto[] }>("/documents"),
  getDocument: (id: string) => request<{ document: DocumentDto }>(`/documents/${id}`),
  renameDocument: (id: string, title: string) =>
    request<{ document: DocumentDto }>(`/documents/${id}`, { method: "PATCH", body: json({ title }) }),
  deleteDocument: (id: string) => request<void>(`/documents/${id}`, { method: "DELETE" }),
  retryVersion: (id: string, versionId: string) =>
    request<void>(`/documents/${id}/versions/${versionId}/retry`, { method: "POST" }),
  fileUrl: (id: string, page?: number | null) => `/api/documents/${id}/file${page ? `#page=${page}` : ""}`,

  // ---- chat
  listConversations: () => request<{ conversations: ConversationDto[] }>("/conversations"),
  createConversation: (documentIds?: string[]) =>
    request<{ conversation: ConversationDto }>("/conversations", { method: "POST", body: json({ documentIds }) }),
  getConversation: (id: string) =>
    request<{ conversation: ConversationDto; messages: MessageDto[] }>(`/conversations/${id}`),
  deleteConversation: (id: string) => request<void>(`/conversations/${id}`, { method: "DELETE" }),
};

/**
 * Upload with progress. Uses XHR because fetch() cannot report upload progress.
 * A 409 with `possibleDuplicateOf` means "a document with this name exists": the caller asks
 * the user whether to replace it (new version) or keep both.
 */
export function uploadFile(
  file: File,
  options: { documentId?: string; confirmNew?: boolean },
  onProgress: (fraction: number) => void,
): Promise<{ document: DocumentDto }> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    if (options.documentId) form.append("documentId", options.documentId);
    if (options.confirmNew) form.append("confirmNew", "true");
    form.append("file", file); // fields first: the server reads them before the file

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/documents");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError(0, "NETWORK", "Upload failed. Check your connection and try again."));
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body as { document: DocumentDto });
      const err = (body as ApiErrorBody | null)?.error;
      reject(new ApiError(xhr.status, err?.code ?? "INTERNAL", err?.message ?? "Upload failed.", err?.fields, body));
    };
    xhr.send(form);
  });
}

/**
 * POSTs a question and reads the Server-Sent Events answer stream.
 * (EventSource can't POST or carry a body, so the stream is parsed by hand.)
 */
export async function askQuestion(
  conversationId: string,
  question: string,
  onEvent: (event: ChatStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: json({ question }),
    signal,
  });
  if (!res.ok || !res.body) throw await toApiError(res);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const data = frame
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (data) onEvent(JSON.parse(data) as ChatStreamEvent);
    }
  }
}
