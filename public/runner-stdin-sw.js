const pendingRequests = new Map();
const bufferedResponses = new Map();

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

function makeKey(session, seq) {
  return `${session}:${seq}`;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || url.pathname !== "/__runner_stdin__") {
    return;
  }

  const session = url.searchParams.get("session");
  const seq = url.searchParams.get("seq");
  if (!session || !seq) {
    event.respondWith(jsonResponse({ error: "Missing session or seq" }, 400));
    return;
  }

  const key = makeKey(session, seq);
  if (bufferedResponses.has(key)) {
    const payload = bufferedResponses.get(key);
    bufferedResponses.delete(key);
    event.respondWith(jsonResponse(payload));
    return;
  }

  event.respondWith(
    new Promise((resolve) => {
      pendingRequests.set(key, resolve);
    }),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;

  if (data.type === "sw-stdin-response" && typeof data.session === "string" && typeof data.seq === "number") {
    const key = makeKey(data.session, data.seq);
    const payload = { eof: Boolean(data.eof), line: typeof data.line === "string" ? data.line : "" };
    const resolve = pendingRequests.get(key);
    if (resolve) {
      pendingRequests.delete(key);
      resolve(jsonResponse(payload));
    } else {
      bufferedResponses.set(key, payload);
    }
    return;
  }

  if (data.type === "sw-stdin-cancel" && typeof data.session === "string") {
    const prefix = `${data.session}:`;
    for (const [key, resolve] of pendingRequests.entries()) {
      if (key.startsWith(prefix)) {
        pendingRequests.delete(key);
        resolve(jsonResponse({ eof: true }, 200));
      }
    }
    for (const key of bufferedResponses.keys()) {
      if (key.startsWith(prefix)) {
        bufferedResponses.delete(key);
      }
    }
  }
});
