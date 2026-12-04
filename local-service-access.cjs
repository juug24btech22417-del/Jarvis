// The desktop sidecars accept requests from the local app and native clients.
const hosts = new Set(['localhost', '127.0.0.1', '[::1]']);
function localRequest(headers) {
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(headers.host || '')) return false;
  if (headers.origin === undefined) return true;
  try {
    const origin = new URL(headers.origin);
    return ['http:', 'https:'].includes(origin.protocol) && hosts.has(origin.hostname);
  } catch {
    return false;
  }
}
module.exports = { localRequest };
