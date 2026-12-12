const http = require("http");
const fs = require("fs");
const path = require("path");
const dns = require("dns").promises;
const net = require("net");

const root = __dirname;
const port = Number(process.env.PORT) || 3000;
const cache = new Map();
const cacheDuration = 60_000;
const maxCacheEntries = 100;
const maxResponseBytes = 10 * 1024 * 1024;
const staticFiles = new Set([
  "/index.html",
  "/script.js",
  "/styles.css",
]);

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

function sendError(response, status, message) {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  response.end(message);
}

function isPrivateIpv4(address) {
  const parts = address.split(".").map(Number);
  const [a, b] = parts;

  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 0 && parts[2] === 2) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && parts[2] === 100) ||
    (a === 203 && b === 0 && parts[2] === 113) ||
    (a === 224) ||
    (a >= 240)
  );
}

function isPrivateIp(address) {
  const normalized = address.toLowerCase();

  if (normalized.startsWith("::ffff:")) {
    return isPrivateIp(normalized.slice(7));
  }

  if (net.isIPv4(normalized)) {
    return isPrivateIpv4(normalized);
  }

  if (net.isIPv6(normalized)) {
    return (
      normalized === "::" ||
      normalized === "::1" ||
      normalized.startsWith("fc") ||
      normalized.startsWith("fd") ||
      normalized.startsWith("fe8") ||
      normalized.startsWith("fe9") ||
      normalized.startsWith("fea") ||
      normalized.startsWith("feb") ||
      normalized.startsWith("ff")
    );
  }

  return true;
}

async function validateTarget(rawUrl) {
  let target;

  try {
    target = new URL(rawUrl);
  } catch {
    throw new Error("The target URL is invalid.");
  }

  if (!["http:", "https:"].includes(target.protocol)) {
    throw new Error("Only HTTP and HTTPS URLs are supported.");
  }

  if (
    target.hostname === "localhost" ||
    target.hostname.endsWith(".localhost") ||
    target.hostname.endsWith(".local")
  ) {
    throw new Error("Local network URLs are not allowed.");
  }

  const addresses = await dns.lookup(target.hostname, { all: true });

  if (
    addresses.length === 0 ||
    addresses.some(({ address }) => isPrivateIp(address))
  ) {
    throw new Error("Private network URLs are not allowed.");
  }

  return target.href;
}

function escapeAttribute(value) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;");
}

function getProxyBootstrap() {
  return `
<script>
(function () {
  function toProxy(value) {
    try {
      var resolved = new URL(value, document.baseURI);
      if (
        (resolved.protocol === "http:" || resolved.protocol === "https:") &&
        resolved.origin !== location.origin
      ) {
        return (
          location.origin +
          "/proxy?url=" +
          encodeURIComponent(resolved.href)
        );
      }
    } catch {}
    return value;
  }

  var originalFetch = window.fetch;
  window.fetch = function (input, init) {
    if (typeof input === "string") {
      input = toProxy(input);
    } else if (input instanceof Request) {
      input = new Request(toProxy(input.url), input);
    }
    return originalFetch.call(this, input, init);
  };

  var originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments, 2);
    return originalOpen.apply(this, [method, toProxy(url)].concat(args));
  };

  function rewriteHistoryUrl(url) {
    if (!url) return url;
    try {
      var resolved = new URL(url, document.baseURI);
      if (resolved.origin !== location.origin) return location.href;
    } catch {}
    return url;
  }

  var originalPushState = history.pushState;
  history.pushState = function (state, title, url) {
    return originalPushState.call(
      this,
      state,
      title,
      rewriteHistoryUrl(url),
    );
  };

  var originalReplaceState = history.replaceState;
  history.replaceState = function (state, title, url) {
    return originalReplaceState.call(
      this,
      state,
      title,
      rewriteHistoryUrl(url),
    );
  };
})();
</script>`;
}

function prepareHtml(html, targetUrl) {
  const baseTag = `<base href="${escapeAttribute(targetUrl)}">`;
  const bootstrap = getProxyBootstrap();
  const withoutBase = html
    .replace(/<base\b[^>]*>/gi, "")
    .replace(
      /<meta\b[^>]*http-equiv\s*=\s*(["'])content-security-policy\1[^>]*>/gi,
      "",
    )
    .replace(
      /<meta\b[^>]*http-equiv\s*=\s*content-security-policy[^>]*>/gi,
      "",
    );

  if (/\<head\b[^>]*>/i.test(withoutBase)) {
    return withoutBase.replace(
      /(<head\b[^>]*>)/i,
      `$1${baseTag}${bootstrap}`,
    );
  }

  if (/\<html\b[^>]*>/i.test(withoutBase)) {
    return withoutBase.replace(
      /(<html\b[^>]*>)/i,
      `$1<head>${baseTag}${bootstrap}</head>`,
    );
  }

  return `<!doctype html><html><head>${baseTag}${bootstrap}</head><body>${withoutBase}</body></html>`;
}

function stripFrameHeaders(headers) {
  const blocked = [
    "content-length",
    "content-encoding",
    "content-security-policy",
    "content-security-policy-report-only",
    "cross-origin-embedder-policy",
    "cross-origin-opener-policy",
    "cross-origin-resource-policy",
    "x-content-security-policy",
    "x-frame-options",
    "x-webkit-csp",
  ];

  for (const name of blocked) {
    headers.delete(name);
  }
}

async function fetchTarget(targetUrl, request) {
  const method = request?.method || "GET";
  const requestHeaders = new Headers({
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
  });

  if (request) {
    for (const [name, value] of Object.entries(request.headers)) {
      if (
        name !== "host" &&
        name !== "content-length" &&
        name !== "cookie" &&
        name !== "accept-encoding"
      ) {
        requestHeaders.set(name, value);
      }
    }
  }

  const targetOrigin = new URL(targetUrl).origin;
  const referer = requestHeaders.get("referer");
  let embedderOrigin = targetOrigin;

  if (referer) {
    try {
      embedderOrigin = new URL(referer).origin;
    } catch {}
  }

  if (!requestHeaders.has("origin")) {
    requestHeaders.set("Origin", embedderOrigin);
  }

  if (!requestHeaders.has("referer")) {
    requestHeaders.set("Referer", `${targetOrigin}/`);
  }

  requestHeaders.set("Sec-Fetch-Site", "cross-site");

  const options = {
    method,
    redirect: "follow",
    headers: requestHeaders,
  };

  if (request?.body && method !== "GET" && method !== "HEAD") {
    options.body = request.body;
  }

  const response = await fetch(targetUrl, options);

  const contentLength = Number(response.headers.get("content-length"));
  const responseHeaders = new Headers(response.headers);
  stripFrameHeaders(responseHeaders);
  const contentType = responseHeaders.get("content-type") || "";

  if (contentLength > maxResponseBytes) {
    throw new Error("The target response is too large.");
  }

  let body = Buffer.from(await response.arrayBuffer());

  if (body.length > maxResponseBytes) {
    throw new Error("The target response is too large.");
  }

  if (contentType.includes("text/html")) {
    body = Buffer.from(prepareHtml(body.toString("utf8"), response.url));
  }

  responseHeaders.set("Cache-Control", "public, max-age=60");
  responseHeaders.set("Content-Length", String(body.length));

  return {
    status: response.status,
    headers: responseHeaders,
    body,
  };
}

async function proxy(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);

  let targetUrl;

  try {
    targetUrl = await validateTarget(requestUrl.searchParams.get("url") || "");
  } catch (error) {
    sendError(response, 400, error.message);
    return;
  }

  let body;

  if (request.method !== "GET" && request.method !== "HEAD") {
    const chunks = [];
    let size = 0;

    try {
      for await (const chunk of request) {
        size += chunk.length;

        if (size > maxResponseBytes) {
          sendError(response, 413, "The request body is too large.");
          return;
        }

        chunks.push(chunk);
      }
    } catch (error) {
      if (!response.destroyed) {
        sendError(response, 400, "The request was interrupted.");
      }
      return;
    }

    body = Buffer.concat(chunks);
  }

  const cached = cache.get(targetUrl);
  let pending;

  if (
    request.method === "GET" &&
    cached &&
    cached.expires > Date.now()
  ) {
    pending = cached.pending;
  } else {
    pending = fetchTarget(targetUrl, {
      method: request.method,
      headers: request.headers,
      body,
    });

    if (request.method === "GET") {
      if (cache.size >= maxCacheEntries) {
        const oldestKey = cache.keys().next().value;
        cache.delete(oldestKey);
      }

      cache.set(targetUrl, {
        expires: Date.now() + cacheDuration,
        pending,
      });
    }
  }

  try {
    const result = await pending;
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(result.body);
  } catch (error) {
    if (request.method === "GET") {
      cache.delete(targetUrl);
    }
    sendError(response, 502, `Unable to load the target URL: ${error.message}`);
  }
}

function serveStatic(request, response) {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);
  const pathname =
    requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;

  if (!staticFiles.has(pathname)) {
    sendError(response, 404, "File not found");
    return;
  }

  const filePath = path.join(root, pathname.slice(1));

  fs.readFile(filePath, (error, data) => {
    if (error) {
      sendError(response, error.code === "ENOENT" ? 404 : 500, "File not found");
      return;
    }

    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filePath)] || "application/octet-stream",
    });
    response.end(data);
  });
}

const server = http.createServer((request, response) => {
  const requestUrl = new URL(request.url, `http://${request.headers.host}`);

  if (requestUrl.pathname === "/proxy") {
    proxy(request, response);
    return;
  }

  serveStatic(request, response);
});

server.listen(port, () => {
  console.log(`Multi Window Launcher running at http://localhost:${port}`);
});
