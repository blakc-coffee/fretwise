// Production only: register the service worker and tell it which fonts and SoundFont this visit used.
const MEDIA = /\/(font|soundfont)\//;

export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.register('./sw.js').catch((e) => console.info('Offline mode unavailable:', e.message));
  void navigator.serviceWorker.ready.then(({ active }) => {
    // The first visit loads these before the worker controls the page, so hand it the URLs afterwards.
    new PerformanceObserver((list) => {
      const urls = list.getEntries().map((e) => e.name).filter((u) => MEDIA.test(u));
      if (urls.length) active?.postMessage({ cache: urls });
    }).observe({ type: 'resource', buffered: true });
  });
}
