'use strict';

const { performance } = require('node:perf_hooks');
const minute = 60000;
const windowSize = 15;

// Un agrégat par minute, sans URL, identifiant ou contenu des demandes.
function createMonitor(now = Date.now) {
  const minutes = new Array(windowSize);
  const outages = [];
  let probe = null;

  function observe(status, duration, aborted = false) {
    const index = Math.floor(now() / minute);
    const position = index % windowSize;
    if (minutes[position]?.index !== index) {
      minutes[position] = { index, requests: 0, total: 0, errors: 0, aborted: 0, peak: 0 };
    }
    const row = minutes[position];
    if (aborted) {
      row.aborted++;
      return;
    }
    row.requests++;
    row.total += duration;
    row.peak = Math.max(row.peak, duration);
    if (status >= 500) row.errors++;
  }

  function middleware(req, res, next) {
    if (req.method === 'OPTIONS' || /^\/api\/(ready|healthcheck|admin\/health)\/?$/i.test(req.path)) return next();
    const start = performance.now();
    res.once('close', () => observe(res.statusCode, performance.now() - start, !res.writableFinished));
    next();
  }

  function database(available, elapsed = null) {
    const at = now();
    if (!available && probe?.available !== false) {
      outages.unshift({ start: at, end: null });
      if (outages.length > 10) outages.pop();
    } else if (available && probe?.available === false) {
      outages[0].end = at;
    }
    probe = { available, at, ms: elapsed === null ? null : Math.round(elapsed * 10) / 10 };
  }

  function snapshot() {
    const at = now();
    const current = Math.floor(at / minute);
    let requests = 0, total = 0, peak = 0, errors = 0, aborted = 0;
    const trend = Array.from({ length: windowSize }, (_, i) => {
      const index = current - windowSize + 1 + i;
      const row = minutes[index % windowSize];
      if (row?.index !== index) return { at: index * minute, requests: 0, errors: 0, average: null };
      requests += row.requests;
      total += row.total;
      errors += row.errors;
      aborted += row.aborted;
      peak = Math.max(peak, row.peak);
      return { at: index * minute, requests: row.requests, errors: row.errors,
        average: row.requests ? Math.round(row.total / row.requests) : null };
    });
    const average = requests ? Math.round(total / requests) : null;
    const alerts = [];
    if (errors >= 3) alerts.push('errors');
    if (requests >= 10 && average >= 1000) alerts.push('slow');
    return { at, probe, outages: outages.map(row => ({ ...row })), alerts,
      http: { requests, errors, aborted, average, peak: requests ? Math.round(peak) : null, trend } };
  }
  return { middleware, database, snapshot, observe };
}

module.exports = { createMonitor };
