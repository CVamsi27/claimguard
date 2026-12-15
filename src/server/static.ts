import fs from "node:fs";
import path from "node:path";
import type { MiddlewareHandler } from "hono";

const DEFAULT_CLIENT_DIR = path.resolve(
  import.meta.dirname,
  "../../dist/client",
);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? "application/octet-stream";
}

function isWithinDirectory(rootDir: string, targetPath: string): boolean {
  const normalizedRoot = rootDir.endsWith(path.sep)
    ? rootDir
    : `${rootDir}${path.sep}`;
  return targetPath === rootDir || targetPath.startsWith(normalizedRoot);
}

function tryServeFile(
  canonicalRoot: string,
  realRoot: string,
  filePath: string,
  method: string,
  cacheControl: string,
): Response | null {
  if (!isWithinDirectory(canonicalRoot, filePath)) {
    return null;
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return null;
  }
  if (!stat.isFile()) {
    return null;
  }

  let realFile: string;
  try {
    realFile = fs.realpathSync(filePath);
  } catch {
    return null;
  }
  if (!isWithinDirectory(realRoot, realFile)) {
    return null;
  }

  const content = fs.readFileSync(realFile);
  return new Response(method === "HEAD" ? null : content, {
    status: 200,
    headers: {
      "Content-Type": getMimeType(realFile),
      "Content-Length": String(content.byteLength),
      "Cache-Control": cacheControl,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function createStaticMiddleware(
  clientDistDir: string = DEFAULT_CLIENT_DIR,
): MiddlewareHandler {
  const canonicalRoot = path.resolve(clientDistDir);

  return async (c, next) => {
    const pathname = c.req.path;
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return next();
    }

    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      return next();
    }

    if (!fs.existsSync(canonicalRoot)) {
      return next();
    }

    let realRoot: string;
    try {
      realRoot = fs.realpathSync(canonicalRoot);
    } catch {
      return next();
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {
      return c.json({ error: "Invalid request path" }, 400);
    }

    if (decodedPath.includes("\0")) {
      return c.json({ error: "Invalid request path" }, 400);
    }

    const relativePath =
      decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
    const resolvedTarget = path.resolve(canonicalRoot, relativePath);

    if (!isWithinDirectory(canonicalRoot, resolvedTarget)) {
      return c.json({ error: "Forbidden" }, 403);
    }

    const isImmutableAsset = decodedPath.startsWith("/assets/");
    const fileResponse = tryServeFile(
      canonicalRoot,
      realRoot,
      resolvedTarget,
      c.req.method,
      isImmutableAsset ? "public, max-age=31536000, immutable" : "no-cache",
    );
    if (fileResponse) {
      return fileResponse;
    }

    if (isImmutableAsset) {
      return c.json({ error: "Asset not found" }, 404);
    }

    const indexPath = path.resolve(canonicalRoot, "index.html");
    const spaFallback = tryServeFile(
      canonicalRoot,
      realRoot,
      indexPath,
      c.req.method,
      "no-cache",
    );
    if (spaFallback) {
      return spaFallback;
    }

    return next();
  };
}
