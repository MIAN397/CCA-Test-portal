import zlib from 'zlib';

const cacheStore = new Map();
const inFlight = new Map();
let syncVersion = Date.now();

/**
 * Monotonic version counter bumped on any write mutation.
 * Clients can check GET /api/sync-version before pulling full datasets.
 */
export function getSyncVersion() {
  return syncVersion;
}

export function bumpSyncVersion() {
  syncVersion = Date.now();
  return syncVersion;
}

/**
 * In-memory TTL cache with single-flight request coalescing.
 * Prevents thundering-herd MongoDB Atlas storms when 50+ concurrent clients
 * request the same collection simultaneously.
 */
export async function getOrFetchCached(key, ttlMs, fetcher) {
  const now = Date.now();
  const cached = cacheStore.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  // Coalesce concurrent identical requests into a single DB query
  if (inFlight.has(key)) {
    return inFlight.get(key);
  }

  const promise = Promise.resolve()
    .then(fetcher)
    .then((value) => {
      cacheStore.set(key, { value, expiresAt: Date.now() + ttlMs });
      inFlight.delete(key);
      return value;
    })
    .catch((err) => {
      inFlight.delete(key);
      throw err;
    });

  inFlight.set(key, promise);
  return promise;
}

/**
 * Invalidate all cache entries whose keys start with any of the given prefixes
 * (or clear entire cache if no prefix given).
 */
export function invalidateCache(...prefixes) {
  bumpSyncVersion();
  if (prefixes.length === 0) {
    cacheStore.clear();
    return;
  }
  for (const key of cacheStore.keys()) {
    if (prefixes.some((p) => key.startsWith(p))) {
      cacheStore.delete(key);
    }
  }
}

/**
 * Zero-dependency gzip response compression middleware for JSON payloads > 1KB.
 */
export function gzipMiddleware(req, res, next) {
  const acceptEncoding = req.headers['accept-encoding'] || '';
  if (!acceptEncoding.includes('gzip')) {
    return next();
  }

  const originalJson = res.json.bind(res);
  res.json = (body) => {
    try {
      const jsonStr = JSON.stringify(body);
      if (jsonStr.length < 1024) {
        return originalJson(body);
      }
      zlib.gzip(Buffer.from(jsonStr), (err, compressed) => {
        if (err) {
          return originalJson(body);
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Vary', 'Accept-Encoding');
        res.send(compressed);
      });
    } catch {
      return originalJson(body);
    }
  };
  next();
}
