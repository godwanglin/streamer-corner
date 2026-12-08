export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

// JSON fetch against our own server. The session lives in an HttpOnly cookie, so
// nothing secret is ever stored in JavaScript.
export async function api(path, { method = "GET", body } = {}) {
  const hasBody = body !== undefined;
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: hasBody ? { "content-type": "application/json" } : {},
    body: hasBody ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event("bv:unauthorized"));
    throw new ApiError(data?.message || text.trim() || res.statusText, res.status);
  }
  return data;
}

// Uploads one file as multipart/form-data (field "file").
export async function upload(path, file) {
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(path, { method: "POST", credentials: "same-origin", body: form });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    if (res.status === 401) window.dispatchEvent(new Event("bv:unauthorized"));
    throw new ApiError(data?.message || text.trim() || res.statusText, res.status);
  }
  return data;
}
