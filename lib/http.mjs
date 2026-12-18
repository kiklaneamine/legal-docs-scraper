import { CONFIG } from '../config.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);
const AGENT_TOKEN = 'legaldocsbot';

function parseRobots(text) {
  const groups = [];
  let group = null;
  let lastKey = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!group || lastKey !== 'user-agent') {
        group = { agents: [], rules: [] };
        groups.push(group);
      }
      group.agents.push(value.toLowerCase());
    } else if (group && ['allow', 'disallow', 'crawl-delay'].includes(key)) {
      group.rules.push({ key, value });
    }
    lastKey = key;
  }
  return groups;
}

function evaluateRobots(groups, pathname) {
  const rules = groups
    .filter((g) => g.agents.some((agent) => agent === '*' || AGENT_TOKEN.includes(agent)))
    .flatMap((g) => g.rules);

  let allowed = true;
  let delayMs = 0;
  let bestLength = -1;
  for (const rule of rules) {
    if (rule.key === 'crawl-delay') {
      const seconds = Number.parseFloat(rule.value);
      if (Number.isFinite(seconds)) delayMs = Math.max(delayMs, seconds * 1000);
      continue;
    }
    const pattern = rule.value.trim();
    if (!pattern) continue; // Disallow: (empty) means "allow all"
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    if (!new RegExp(`^${escaped}`).test(pathname)) continue;
    if (pattern.length >= bestLength) {
      bestLength = pattern.length;
      allowed = rule.key === 'allow';
    }
  }
  return { allowed, delayMs };
}

function userAgentFor(url, override) {
  if (override) return override;
  const host = new URL(url).hostname.toLowerCase();
  const match = CONFIG.userAgentByHostSuffix.find(
    (entry) => host === entry.suffix || host.endsWith(`.${entry.suffix}`)
  );
  return match ? match.value : CONFIG.userAgent;
}

/** Sequential, per-host rate-limited, robots-aware, retrying fetcher built on native fetch. */
export class SafeFetcher {
  constructor(options = {}) {
    this.cfg = options.config || CONFIG;
    this.lastRequestAt = new Map();
    this.robotCache = new Map();
    this.notes = [];
  }

  bucket(host) {
    return host.toLowerCase().replace(/^www\./, '');
  }

  async waitTurn(url, extraDelayMs = 0) {
    const bucket = this.bucket(new URL(url).hostname);
    const { minMs, maxMs } = this.cfg.rate;
    const jitter = minMs + Math.random() * Math.max(0, maxMs - minMs);
    const wait = Math.max(0, (this.lastRequestAt.get(bucket) || 0) + jitter + extraDelayMs - Date.now());
    if (wait > 0) await sleep(wait);
    this.lastRequestAt.set(bucket, Date.now());
  }

  async checkRobots(url) {
    const parsed = new URL(url);
    const origin = parsed.origin;
    if (!this.robotCache.has(origin)) {
      let groups = null;
      let note = null;
      try {
        const res = await fetch(`${origin}/robots.txt`, {
          headers: { 'user-agent': userAgentFor(url) },
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const body = await res.text();
          if (body.length < 500000) groups = parseRobots(body);
        } else {
          note = `robots.txt HTTP ${res.status} — proceeding with default allow`;
        }
      } catch (error) {
        note = `robots.txt unreachable (${error.message}) — proceeding with default allow`;
      }
      this.robotCache.set(origin, { groups, note });
      if (note) this.notes.push({ origin, note });
    }
    const cached = this.robotCache.get(origin);
    return cached.groups ? evaluateRobots(cached.groups, parsed.pathname) : { allowed: true, delayMs: 0 };
  }

  backoff(attempt, retryAfter) {
    if (retryAfter) {
      const seconds = Number.parseFloat(retryAfter);
      if (Number.isFinite(seconds)) return Math.min(seconds * 1000, this.cfg.limits.backoffMaxMs);
    }
    const base = Math.min(this.cfg.limits.backoffBaseMs * 2 ** (attempt - 1), this.cfg.limits.backoffMaxMs);
    return base + Math.round(Math.random() * 250);
  }

  async request(url, options = {}) {
    const {
      method = 'GET',
      userAgent,
      timeoutMs = this.cfg.limits.listingTimeoutMs,
      maxBytes = this.cfg.limits.maxHtmlBytes,
      respectRobots = this.cfg.respectRobots,
    } = options;

    let robot = { allowed: true, delayMs: 0 };
    if (respectRobots && method === 'GET') robot = await this.checkRobots(url);
    if (!robot.allowed) {
      return { ok: false, status: 0, url, skipped: 'robots', headers: new Headers() };
    }

    const headers = {
      'user-agent': userAgentFor(url, userAgent),
      accept: options.accept || this.cfg.accept,
      'accept-language': this.cfg.acceptLanguage,
      'accept-encoding': 'gzip, deflate',
    };
    let lastError = null;

    for (let attempt = 1; attempt <= this.cfg.limits.retries; attempt += 1) {
      await this.waitTurn(url, robot.delayMs);
      try {
        const response = await fetch(url, {
          method,
          headers,
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok && RETRYABLE.has(response.status) && attempt < this.cfg.limits.retries) {
          const retryAfter = response.headers.get('retry-after');
          await response.arrayBuffer().catch(() => {});
          await sleep(this.backoff(attempt, retryAfter));
          continue;
        }
        const chunks = [];
        let total = 0;
        for await (const chunk of response.body || []) {
          total += chunk.byteLength;
          if (total > maxBytes) {
            await response.body.cancel().catch(() => {});
            return { ok: false, status: 0, url, error: `body_too_large (>${maxBytes} bytes)`, headers: response.headers };
          }
          chunks.push(chunk);
        }
        const body = Buffer.concat(chunks);
        return {
          ok: response.ok,
          status: response.status,
          url: response.url || url,
          headers: response.headers,
          body,
          text: () => body.toString('utf8'),
          skipped: null,
        };
      } catch (error) {
        lastError = error;
        if (attempt < this.cfg.limits.retries) {
          await sleep(this.backoff(attempt));
          continue;
        }
      }
    }
    return { ok: false, status: 0, url, error: String(lastError?.message || lastError), headers: new Headers() };
  }
}
