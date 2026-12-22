const { gzipSync } = require('node:zlib');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { verify } = require('../tools/backup.cjs');

test('le contrôle refuse une archive tronquée et un dump SQL incomplet', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pal-dump-'));
  const file = join(dir, 'test.sql.gz');
  try {
    const sql = ['users', 'rooms', 'departments', 'reservations', 'notifications', 'historique', 'SequelizeMeta']
      .map(name => 'CREATE TABLE `' + name + '` (id int);').join('\n');
    const complete = gzipSync(sql + '\n-- Dump completed on 2026-12-21 13:00:00\n');
    await writeFile(file, complete);
    await expect(verify(file)).resolves.toMatch(/^[a-f0-9]{64}$/);
    await writeFile(file, complete.subarray(0, -5));
    await expect(verify(file)).rejects.toThrow();
    await writeFile(file, gzipSync(sql));
    await expect(verify(file)).rejects.toThrow('Archive incomplète');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
