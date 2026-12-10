const CACHE_NAME = 'myfc-runtime-v1';

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'prefetch' || !Array.isArray(event.data.urls)) return;
  void prefetchAssets(event.data.urls);
});

async function prefetchAssets(urls) {
  let completed = 0;

  try {
    const cache = await caches.open(CACHE_NAME);
    for (const rawUrl of urls) {
      const url = new URL(rawUrl, self.location.origin);
      if (url.origin !== self.location.origin ||
          !url.pathname.startsWith('/assets/player/animations/')) {
        continue;
      }

      const request = new Request(url.href, { credentials: 'same-origin' });
      if (!await cache.match(request)) {
        const response = await fetch(request);
        if (!response.ok) throw new Error('Animation request failed: ' + response.status + ' ' + url.pathname);
        try {
          await cache.put(request, response.clone());
        } catch (error) {
          // Continue: browser storage quota must not block gameplay.
          console.warn('[MYFC worker] Could not cache', url.pathname, error);
        }
      }

      completed += 1;
      self.postMessage({ type: 'progress', completed, total: urls.length });
    }

    self.postMessage({ type: 'complete', completed, total: urls.length });
  } catch (error) {
    self.postMessage({
      type: 'error',
      completed,
      total: urls.length,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
