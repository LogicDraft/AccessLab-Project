'use strict';
// Keeps the scanner from being used to reach private networks (SSRF).
const net = require('net');
const dns = require('dns').promises;

class GuardError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function ipv4ToInt(ip) { return ip.split('.').reduce((a, b) => (a << 8) + (+b), 0) >>> 0; }

function isPrivateIp(ip) {
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    return /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
  }
  if (!net.isIPv4(ip)) return true;
  const n = ipv4ToInt(ip);
  const inRange = (cidr) => {
    const [base, bits] = cidr.split('/');
    const mask = bits === '0' ? 0 : (~0 << (32 - +bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  };
  return ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
    '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4'].some(inRange);
}

// Used while the browser loads sub-resources: literals and obvious internal names only.
function isBlockedHostLiteral(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIP(h)) return isPrivateIp(h);
  return false;
}

// Turns what the person typed into a safe URL, or throws a GuardError with a plain message.
async function validateTarget(raw, { selfHost, allowPrivate = false } = {}) {
  let text = String(raw || '').trim();
  if (!text) throw new GuardError('empty', 'Paste a web address to scan.');
  if (text.length > 2048) throw new GuardError('invalid', 'That address is too long.');
  if (/\s/.test(text)) throw new GuardError('invalid', 'That does not look like a web address. Remove any spaces.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
  let url;
  try { url = new URL(text); } catch { throw new GuardError('invalid', 'That does not look like a web address.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new GuardError('protocol', 'Only http and https addresses can be scanned.');
  if (url.username || url.password) throw new GuardError('invalid', 'Remove the user name and password from the address.');
  if (!url.hostname.includes('.') && !net.isIP(url.hostname.replace(/^\[|\]$/g, '')) && url.hostname !== 'localhost') {
    throw new GuardError('invalid', 'That address needs a domain such as example.gov.in.');
  }

  // This server's own demo pages are always allowed (but never its API).
  if (selfHost && url.host.toLowerCase() === String(selfHost).toLowerCase()) {
    if (url.pathname.startsWith('/api')) throw new GuardError('blocked', 'Lens cannot scan its own API.');
    return { url: url.toString(), allowHosts: new Set([url.host.toLowerCase()]) };
  }
  if (allowPrivate) return { url: url.toString(), allowHosts: new Set([url.host.toLowerCase()]) };

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostLiteral(host)) throw new GuardError('blocked', 'Lens only scans public websites, not internal or local addresses.');
  if (!net.isIP(host)) {
    let records;
    try { records = await dns.lookup(host, { all: true }); }
    catch (err) {
      if (err && err.code === 'ENOTFOUND') throw new GuardError('dns', 'We could not find that website. Check the spelling of the address.');
      throw new GuardError('network', 'The computer running Lens could not look up that address. Check its internet connection.');
    }
    if (records.some((r) => isPrivateIp(r.address))) throw new GuardError('blocked', 'Lens only scans public websites, not internal or local addresses.');
  }
  return { url: url.toString(), allowHosts: new Set() };
}

module.exports = { validateTarget, isBlockedHostLiteral, isPrivateIp, GuardError };
