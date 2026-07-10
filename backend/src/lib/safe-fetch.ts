/**
 * SSRF-safe HTTP fetch shared by any surface that fetches a URL derived from
 * untrusted input (flow-engine `http` piece, Browser MCP `fetch_page`). The URL
 * value and the redirects a remote server returns are attacker-influenced, so
 * every hop is re-validated against the private/loopback/link-local/metadata
 * blocklist and the whole call is time-boxed.
 *
 * NOT a full DNS-rebinding defence (a public hostname whose A record points at
 * an internal IP still resolves through) — pair with network egress controls
 * for that. It closes the literal-IP, IPv4-mapped-IPv6, and redirect vectors.
 */

const HTTP_TIMEOUT_MS = 30_000;
const HTTP_MAX_REDIRECTS = 5;

/** Blocks the private/loopback/link-local/metadata IPv4 ranges (first two octets). */
function assertSafeV4(a: number, b: number): void {
  if (
    a === 0 ||
    a === 127 ||
    a === 10 ||
    (a === 169 && b === 254) || // link-local incl. cloud metadata 169.254.169.254
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  ) {
    throw new Error("blocked private/loopback address");
  }
}

/**
 * Throws when `raw` is not an http(s) URL, or targets an internal host / private
 * IP (including the IPv4-mapped IPv6 forms that bypass a naive check). Called on
 * the initial URL AND on every redirect hop by `safeFetch`.
 */
export function assertSafeUrl(raw: string): void {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("invalid url");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error("only http(s) urls are allowed");
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host === "metadata.google.internal"
  ) {
    throw new Error("blocked internal host");
  }
  // Plain IPv4 literal (URL normalizes decimal/octal/hex forms to dotted-quad).
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    assertSafeV4(Number(v4[1]), Number(v4[2]));
    return;
  }
  // IPv6 literal — including the IPv4-mapped forms that bypass a naive check.
  if (host.includes(":")) {
    if (host === "::" || host === "::1") {
      throw new Error("blocked private/loopback address");
    }
    // IPv4-mapped, dotted tail: ::ffff:169.254.169.254
    const mappedV4 = host.match(/:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (mappedV4) {
      assertSafeV4(Number(mappedV4[1]), Number(mappedV4[2]));
      return;
    }
    // IPv4-mapped, hex tail: ::ffff:a9fe:a9fe  (= 169.254.169.254)
    const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      assertSafeV4((hi >> 8) & 255, hi & 255);
      return;
    }
    // Link-local fe80::/10 (fe80–febf) and unique-local fc00::/7 (fc/fd).
    if (/^fe[89ab]/i.test(host) || /^f[cd]/i.test(host)) {
      throw new Error("blocked private/loopback address");
    }
  }
}

/**
 * Fetch that re-validates every redirect hop against `assertSafeUrl` and
 * time-boxes the whole call. Without this, a public URL that 302s to
 * 169.254.169.254 would reach cloud metadata because the guard only saw the
 * first (safe) URL. Manual redirect handling mirrors fetch's method/body rules
 * for 301/302/303 so ordinary redirects still behave.
 */
export async function safeFetch(
  startUrl: string,
  init: RequestInit = {},
  fetchFn: typeof fetch = fetch
): Promise<Response> {
  let url = startUrl;
  let current: RequestInit = init;
  for (let hop = 0; hop <= HTTP_MAX_REDIRECTS; hop++) {
    assertSafeUrl(url);
    const res = await fetchFn(url, {
      ...current,
      redirect: "manual",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return res;
    url = new URL(location, url).toString();
    // 303 (and 301/302 on an unsafe method) downgrade to a bodyless GET.
    const method = String(current.method ?? "GET").toUpperCase();
    if (res.status === 303 || (res.status < 303 && method !== "GET" && method !== "HEAD")) {
      current = { ...current, method: "GET", body: undefined };
    }
  }
  throw new Error("too many redirects");
}
