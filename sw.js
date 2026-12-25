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
const CACHE_NAME = "gestione-dipendenti-offline-v10";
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
    // Scarica i PDF uno alla volta, verifica ogni risposta e controlla che sia in cache.
    let failedDocuments = [];
    for (const url of DOCUMENT_URLS) {
      let saved = false;
      let lastError = null;
      for (let attempt = 1; attempt <= 3 && !saved; attempt++) {
        try {
          const response = await fetch(url, { cache: "reload" });
          if (!response || !response.ok || response.type === "opaque") {
            throw new Error("HTTP non valido per " + url);
          }
          await cache.put(url, response.clone());
          const check = await cache.match(url);
          if (!check || !check.ok) throw new Error("Verifica cache fallita per " + url);
          saved = true;
        } catch (error) {
          lastError = error;
          await new Promise(resolve => setTimeout(resolve, 700 * attempt));
        }
      }
      if (!saved) failedDocuments.push(url);
    }
    const status = { total: DOCUMENT_URLS.length, loaded: DOCUMENT_URLS.length - failedDocuments.length,
      failed: failedDocuments, completed: failedDocuments.length === 0, checkedAt: new Date().toISOString() };
    await cache.put(new URL("./offline-documents-status.json", self.location.href).href,
      new Response(JSON.stringify(status), { headers: { "Content-Type": "application/json" } }));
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

const pdfRefreshInProgress = new Map();

function refreshPdfInBackground(cache, url) {
  if (pdfRefreshInProgress.has(url)) return;
  const task = (async () => {
    try {
      const response = await fetch(new Request(url, {
        method: "GET", credentials: "same-origin", cache: "no-store"
      }));
      if (response && response.ok && response.status === 200) {
        await cache.put(url, response.clone());
      }
    } catch (_) {
      // La copia già in cache resta disponibile anche se la rete non risponde.
    }
  })().finally(() => pdfRefreshInProgress.delete(url));
  pdfRefreshInProgress.set(url, task);
}

async function makeRangeResponse(response, rangeHeader) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader || "");
  if (!match) return new Response(null, { status: 416 });
  const buffer = await response.arrayBuffer();
  const total = buffer.byteLength;
  let start = match[1] ? Number(match[1]) : 0;
  let end = match[2] ? Number(match[2]) : total - 1;
  if (!match[1] && match[2]) {
    const suffix = Number(match[2]);
    start = Math.max(0, total - suffix);
    end = total - 1;
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || end < start) {
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + total } });
  }
  end = Math.min(end, total - 1);
  const headers = new Headers(response.headers);
  headers.set("Content-Range", "bytes " + start + "-" + end + "/" + total);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Length", String(end - start + 1));
  return new Response(buffer.slice(start, end + 1), { status: 206, statusText: "Partial Content", headers });
}

async function notifyDocumentUpdate(status) {
  const clientsList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const client of clientsList) client.postMessage({ type: "DOCUMENT_UPDATE_STATUS", status });
}

async function checkAndUpdateAllDocuments(resetPdfCache) {
  const cache = await caches.open(CACHE_NAME);
  const manifestUrl = new URL("./documenti-manifest.json", self.location.href).href;
  const updatedFiles = [], unchangedFiles = [], failed = [];
  let checked = 0;
  await notifyDocumentUpdate({ phase: "checking", total: DOCUMENT_URLS.length, checked });
  try {
    const mr = await fetch(new Request(manifestUrl, { cache: "no-store" }));
    if (!mr.ok) throw new Error("Indice non raggiungibile");
    const manifest = await mr.json();
    if (!Array.isArray(manifest.documents) || manifest.documents.length !== DOCUMENT_URLS.length) throw new Error("Indice incompleto");
    const resetKey = new URL("./.pdf-cache-reset-v1", self.location.href).href;
    if (resetPdfCache && !(await cache.match(resetKey))) {
      for (const url of DOCUMENT_URLS) await cache.delete(url);
      await cache.put(resetKey, new Response("done"));
    }
    for (const url of DOCUMENT_URLS) {
      const entry = manifest.documents.find(x => new URL(x.path, self.location.href).href === url);
      if (!entry || !entry.gitBlobSha) { failed.push(url); checked++; continue; }
      const metaKey = new URL("./.pdf-meta/" + encodeURIComponent(entry.path), self.location.href).href;
      const metaResp = await cache.match(metaKey);
      const meta = metaResp ? await metaResp.json() : null;
      const cached = await cache.match(url);
      if (cached && meta && meta.gitBlobSha === entry.gitBlobSha) {
        unchangedFiles.push(url);
      } else {
        try {
          const response = await fetch(new Request(url, { cache: "no-store", credentials: "same-origin" }));
          if (!response.ok || response.status !== 200) throw new Error("HTTP " + response.status);
          await cache.put(url, response.clone());
          await cache.put(metaKey, new Response(JSON.stringify({gitBlobSha:entry.gitBlobSha,size:entry.size,savedAt:new Date().toISOString()}), {headers:{"Content-Type":"application/json"}}));
          updatedFiles.push(url);
        } catch (_) { failed.push(url); }
      }
      checked++;
      await notifyDocumentUpdate({phase:"progress",total:DOCUMENT_URLS.length,checked});
    }
  } catch (_) {
    const status={total:DOCUMENT_URLS.length,loaded:0,failed:DOCUMENT_URLS,completed:false,networkError:true,updated:0,unchanged:0};
    await notifyDocumentUpdate({phase:"done",...status}); return status;
  }
  const status={total:DOCUMENT_URLS.length,loaded:DOCUMENT_URLS.length-failed.length,failed,completed:failed.length===0,updated:updatedFiles.length,unchanged:unchangedFiles.length,updatedFiles,unchangedFiles,checkedAt:new Date().toISOString(),updateCheck:true};
  await cache.put(new URL("./offline-documents-status.json",self.location.href).href,new Response(JSON.stringify(status),{headers:{"Content-Type":"application/json"}}));
  await notifyDocumentUpdate({phase:"done",...status}); return status;
}

self.addEventListener("message", event => {
  if (!event.data) return;
  if (event.data.type === "GET_DOCUMENT_CACHE_STATUS") {
    event.waitUntil((async () => {
      const cache = await caches.open(CACHE_NAME);
      const response = await cache.match(new URL("./offline-documents-status.json", self.location.href).href);
      const status = response ? await response.json() : { total: DOCUMENT_URLS.length, loaded: 0, failed: DOCUMENT_URLS, completed: false, notReady: true };
      if (event.source && event.source.postMessage) event.source.postMessage({ type: "DOCUMENT_CACHE_STATUS", status });
    })());
  }
  if (event.data.type === "CHECK_DOCUMENT_UPDATES") event.waitUntil(checkAndUpdateAllDocuments(false));
  if (event.data.type === "RESET_PDF_CACHE_AND_CHECK") event.waitUntil(checkAndUpdateAllDocuments(true));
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
      const cacheKey = new URL(url.href);
      cacheKey.search = "";
      const cached = await cache.match(cacheKey.href);
      const rangeHeader = request.headers.get("Range");

      // Se il PDF è già in cache, consegnalo subito: l'aggiornamento avviene in sottofondo.
      if (cached) {
        if (rangeHeader) return makeRangeResponse(cached, rangeHeader);
        const headers = new Headers(cached.headers);
        headers.set("Cache-Control", "no-store");
        return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers });
      }

      // Prima acquisizione: senza una copia locale è necessario attendere la rete.
      try {
        const fullResponse = await fetch(new Request(cacheKey.href, {
          method: "GET", credentials: "same-origin", cache: "no-store"
        }));
        if (fullResponse && fullResponse.ok && fullResponse.status === 200) {
          await cache.put(cacheKey.href, fullResponse.clone());
          if (rangeHeader) return makeRangeResponse(fullResponse, rangeHeader);
          return fullResponse;
        }
        throw new Error("PDF non disponibile dalla rete");
      } catch (_) {
        return new Response("Documento non presente nella cache offline. Ricollegati a Internet per scaricarlo.", {
          status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" }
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