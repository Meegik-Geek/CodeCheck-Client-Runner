const BLOCKED_WORKER_GLOBALS = [
  "postMessage",
  "onmessage",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "Worker",
  "SharedWorker",
  "BroadcastChannel",
  "indexedDB",
  "caches",
  "importScripts",
] as const;

function disableProperty(target: object, property: string): void {
  try {
    Object.defineProperty(target, property, {
      value: undefined,
      writable: false,
      configurable: false,
    });
  } catch {
    // Ignore non-configurable WebIDL properties on specific browser prototypes.
  }
}

function getWorkerTargets(root: object): object[] {
  const targets: object[] = [root];
  let proto = Object.getPrototypeOf(root) as object | null;

  while (
    proto &&
    proto !== Object.prototype &&
    proto !== EventTarget.prototype
  ) {
    targets.push(proto);
    proto = Object.getPrototypeOf(proto) as object | null;
  }

  return targets;
}

/**
 * Removes or shadows messaging and network/storage APIs on the worker scope
 * after runtime initialization and before untrusted user code executes.
 */
export function lockdownWorkerGlobals(): void {
  const targets = getWorkerTargets(self);
  for (const target of targets) {
    for (const key of BLOCKED_WORKER_GLOBALS) {
      disableProperty(target, key);
    }
  }

  if (typeof self.navigator === "object" && self.navigator !== null) {
    for (const navTarget of getWorkerTargets(self.navigator)) {
      disableProperty(navTarget, "sendBeacon");
    }
  }
}
