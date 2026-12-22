'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { publish } = require('./backupStatus');

const target = path.resolve(__dirname, '../data/monitor.state');
const codes = ['ok', 'offline', 'unavailable'];
const valid = event => codes.includes(event?.state) && Number.isSafeInteger(event.at) && event.at > 0;
const clean = ({ state, at }) => ({ state, at });

async function readWatch(file = target) {
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf8'));
    if (valid(data) && Array.isArray(data.events)) {
      return { ...clean(data), events: data.events.filter(valid).slice(0, 20).map(clean) };
    }
  } catch (error) {
    if (error.code === 'ENOENT') return null;
  }
  return { state: 'unreadable', at: null, events: [] };
}

async function inspect(port, file = target) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port invalide');
  const previous = await readWatch(file);
  let state = 'offline';
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/api/ready', {
      signal: AbortSignal.timeout(5000), redirect: 'error'
    });
    const body = await response.json();
    if (response.status === 200 && body.status === 'ready') state = 'ok';
    if (response.status === 503 && body.status === 'unavailable') state = 'unavailable';
  } catch { /* Absence de réponse exploitable. */ }
  const event = { at: Date.now(), state };
  const events = previous?.events || [];
  const changed = previous?.state !== state;
  if (changed) events.unshift(event);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await publish(file, { ...event, events: events.slice(0, 20) });
  return { state, changed };
}

module.exports = { readWatch, inspect };
