const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');
const baselinePath = path.join(projectRoot, '.secret-scan-baseline.json');
const stagedOnly = process.argv.includes('--staged');
const gitArguments = stagedOnly
  ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR']
  : ['ls-files'];

const files = execFileSync('git', gitArguments, {
  cwd: projectRoot,
  encoding: 'utf8'
}).split(/\r?\n/).filter(Boolean);

const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
const baselinePrefixes = baseline.pathPrefixes || [];
const findings = [];

const forbiddenPathRules = [
  { name: 'fichier-environnement', test: file => /^\.env(?:\.|$)/.test(file) && !file.endsWith('.example') },
  { name: 'donnees-mysql', test: file => file.startsWith('data/mysql/') },
  { name: 'donnees-redis', test: file => file.startsWith('data/redis/') },
  { name: 'cle-ou-certificat', test: file => /\.(?:pem|key)$/i.test(file) },
  { name: 'sauvegarde-base', test: file => /(?:backup|dump|reservation_salles).*\.(?:sql|dump|rdb|aof)$/i.test(file) }
];

const contentRules = [
  { name: 'cle-privee', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'url-avec-identifiants', pattern: /(?:mysql|postgres(?:ql)?|redis):\/\/[^\s:/]+:[^\s@/]+@/i },
  {
    name: 'secret-en-clair',
    pattern: /^(?:export\s+)?[A-Z][A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|PRIVATE_KEY)[A-Z0-9_]*\s*=\s*["']?([^\s"'#]{8,})/im,
    valueGroup: 1
  }
];

const placeholders = /(?:replace|change|your|votre|example|exemple|test|dummy|placeholder|mot.?de.?passe|password|secret|token|<|\$\{|process\.env)/i;

const addFinding = (file, rule) => {
  if (!findings.some(item => item.file === file && item.rule === rule)) {
    findings.push({ file, rule });
  }
};

for (const file of files) {
  const absolutePath = path.join(projectRoot, file);
  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) continue;

  for (const rule of forbiddenPathRules) {
    if (rule.test(file)) addFinding(file, rule.name);
  }

  const stats = fs.statSync(absolutePath);
  if (stats.size > 1024 * 1024) continue;

  const buffer = fs.readFileSync(absolutePath);
  if (buffer.includes(0)) continue;
  const content = buffer.toString('utf8');

  for (const rule of contentRules) {
    if (rule.name === 'secret-en-clair' && (file.endsWith('.md') || file.endsWith('.example'))) continue;
    const match = content.match(rule.pattern);
    if (!match) continue;
    if (rule.valueGroup && placeholders.test(match[rule.valueGroup])) continue;
    addFinding(file, rule.name);
  }
}

const isBaselined = file => baselinePrefixes.some(prefix => file === prefix || file.startsWith(prefix));
const historical = findings.filter(item => isBaselined(item.file));
const newFindings = findings.filter(item => !isBaselined(item.file));

console.log(`[SECRET SCAN] ${files.length} fichier(s) contrôlé(s), ${historical.length} signalement(s) historique(s), ${newFindings.length} nouveau(x).`);

if (historical.length > 0) {
  console.warn('[SECRET SCAN] Expositions historiques encore suivies :');
  for (const prefix of baselinePrefixes) {
    const matching = historical.filter(item => item.file === prefix || item.file.startsWith(prefix));
    if (matching.length === 0) continue;
    const rules = [...new Set(matching.map(item => item.rule))].join(', ');
    console.warn(`- ${prefix} : ${matching.length} signalement(s) (${rules})`);
  }
}

if (newFindings.length > 0) {
  console.error('[SECRET SCAN] Nouveaux éléments sensibles refusés :');
  for (const item of newFindings) console.error(`- ${item.file} (${item.rule})`);
  process.exitCode = 1;
}
