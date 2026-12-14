export function approvedHttpModelUrl(url: URL, origin = ''): boolean {
  return url.protocol === 'http:' && !url.username && !url.password && !url.search && !url.hash
    && (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.origin === origin);
}
