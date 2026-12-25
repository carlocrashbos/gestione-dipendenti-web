"use strict";

/*
 * Service Worker Gestione Dipendenti - v4
 * Struttura documenti:
 *   /documenti/manuali/
 *   /documenti/legali/
 * Libreria:
 *   /vendor/xlsx.bundle.js
 * La vecchia /manuali/ resta compatibile e NON viene eliminata.
 */
const CACHE_NAME = "gestione-dipendenti-offline-v5";
const APP_ROOT = new URL("./", self.location.href).href;
const INDEX_URL = new URL("./index.html", self.location.href).href;
const CORE_URLS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./vendor/xlsx.bundle.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
].map(path => new URL(path, self.location.href).href);

const DOCUMENT_URLS = [
  "./documenti/manuali/manuale-de.pdf",
  "./documenti/manuali/manuale-en-us.pdf",
  "./documenti/manuali/manuale-en.pdf",
  "./documenti/manuali/manuale-es.pdf",
  "./documenti/manuali/manuale-fr.pdf",
  "./documenti/manuali/manuale-it.pdf",
  "./documenti/manuali/manuale-ja.pdf",
  "./documenti/manuali/manuale-pl.pdf",
  "./documenti/manuali/manuale-pt.pdf",
  "./documenti/manuali/manuale-ru.pdf",
  "./documenti/manuali/manuale-zh.pdf",
  "./documenti/legali/privacy-policy.pdf",
  "./documenti/legali/termini-e-condizioni.pdf"
].map(path => new URL(path, self.location.href).href);

const DOCUMENT_PREFIXES = [
  new URL("./documenti/manuali/", self.location.href).href,
  new URL("./documenti/legali/", self.location.href).href,
  new URL("./manuali/", self.location.href).href
];

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(CORE_URLS.map(async url => {
      try {
        const response = await fetch(url, { cache: "reload" });
        if (response && response.ok) await cache.put(url, response);
      } catch (_) {
        // La risorsa verrà acquisita al primo accesso online.
      }
    }));
    // Scarica in anticipo tutti i PDF, così sono disponibili anche al primo avvio offline.
    await Promise.all(DOCUMENT_URLS.map(async url => {
      try {
        const response = await fetch(url, { cache: "reload" });
        if (response && response.ok) await cache.put(url, response);
      } catch (_) {
        // Se un PDF non è raggiungibile durante l'installazione,
        // verrà memorizzato al primo accesso online.
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys.filter(key =>
        key.startsWith("gestione-dipendenti-offline-") && key !== CACHE_NAME
      ).map(key => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Manuali e documenti legali: rete prima; se offline, usa la copia salvata.
  if (DOCUMENT_PREFIXES.some(prefix => url.href.startsWith(prefix)) &&
      /\.pdf$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const fresh = await fetch(request);
        if (fresh && fresh.ok) await cache.put(request, fresh.clone());
        return fresh;
      } catch (_) {
        const cached = await cache.match(request);
        if (cached) return cached;
        return new Response("Documento non ancora disponibile offline. Aprilo almeno una volta con Internet.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      }
    })());
    return;
  }

  // Pagina principale: rete prima, copia cache se offline.
  if (request.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const fresh = await fetch(new Request(request, { cache: "no-store" }));
        if (fresh && fresh.ok) {
          await cache.put(INDEX_URL, fresh.clone());
          return fresh;
        }
        throw new Error("Risposta non valida");
      } catch (_) {
        return (await cache.match(request)) ||
          (await cache.match(INDEX_URL)) ||
          new Response(
            "Apri Gestione Dipendenti una prima volta con Internet per attivare l'uso offline.",
            { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }
          );
      }
    })());
    return;
  }

  // Libreria XLSX e risorse statiche: cache prima, rete come aggiornamento/ripiego.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request);
    if (cached) {
      fetch(request).then(response => {
        if (response && response.ok) cache.put(request, response.clone());
      }).catch(() => {});
      return cached;
    }
    const response = await fetch(request);
    if (response && response.ok) await cache.put(request, response.clone());
    return response;
  })());
});