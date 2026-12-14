const ALLOWED_LOCAL_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1']);

/**
 * Validates that a local server URL uses http/https, targets localhost or 127.0.0.1,
 * has no embedded credentials or query/hash parts, and normalizes trailing slashes.
 */
export function assertLocalServerUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error('Local server URL must not be empty.');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid local server URL: "${url}"`);
  }

  if (!ALLOWED_LOCAL_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(
      `Local server URL must use http: or https: protocol (received "${parsed.protocol}").`,
    );
  }

  if (parsed.username !== '' || parsed.password !== '' || trimmed.includes('@')) {
    throw new Error('Local server URL must not contain embedded credentials.');
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_LOCAL_HOSTNAMES.has(hostname)) {
    throw new Error(
      `Local server URL must target localhost or 127.0.0.1 (received "${parsed.hostname}").`,
    );
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Local server URL must not include query parameters or fragments.');
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${normalizedPath}`;
}

/**
 * Returns true when the given URL is a valid localhost or 127.0.0.1 server URL.
 */
export function isLocalServerUrl(url: string): boolean {
  try {
    assertLocalServerUrl(url);
    return true;
  } catch {
    return false;
  }
}
