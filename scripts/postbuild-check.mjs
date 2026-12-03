import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const distDir = resolve(process.cwd(), 'dist');
const maxBytes = 25 * 1024 * 1024;
const anonKey = process.env.VITE_SUPABASE_ANON_KEY || '';
const errors = [];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

if (!existsSync(distDir)) {
  console.error('Release gate failed: dist/ does not exist');
  process.exit(1);
}

for (const req of ['_headers', 'robots.txt', 'sitemap.xml']) {
  if (!existsSync(join(distDir, req))) {
    errors.push(`Missing required file in dist/: ${req}`);
  }
}

const headersPath = join(distDir, '_headers');
if (existsSync(headersPath)) {
  const headersText = readFileSync(headersPath, 'utf8');
  const lines = headersText.split(/\r?\n/);
  let currentPath = '';
  const cspByPath = new Map();
  const permByPath = new Map();

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (!raw.startsWith(' ') && !raw.startsWith('\t')) {
      currentPath = line;
    } else if (line.toLowerCase().startsWith('content-security-policy:')) {
      if (cspByPath.has(currentPath)) {
        errors.push(`Duplicate Content-Security-Policy for ${currentPath} in _headers`);
      }
      cspByPath.set(currentPath, line);
    } else if (line.toLowerCase().startsWith('permissions-policy:')) {
      if (permByPath.has(currentPath)) {
        errors.push(`Duplicate Permissions-Policy for ${currentPath} in _headers`);
      }
      permByPath.set(currentPath, line);
    }
  }

  if (cspByPath.has('/*')) {
    errors.push('CSP must not be set on /* in _headers (set per path instead)');
  }
  if (!cspByPath.has('/')) {
    errors.push('Missing Content-Security-Policy for / in _headers');
  } else {
    const rootCsp = cspByPath.get('/').toLowerCase();
    for (const reqDir of ["frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"]) {
      if (!rootCsp.includes(reqDir)) {
        errors.push(`Missing ${reqDir} in / CSP`);
      }
    }
  }
  if (!cspByPath.has('/app/*')) {
    errors.push('Missing Content-Security-Policy for /app/* in _headers');
  } else {
    const appCsp = cspByPath.get('/app/*').toLowerCase();
    for (const reqDir of [
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
      'https://challenges.cloudflare.com',
    ]) {
      if (!appCsp.includes(reqDir)) {
        errors.push(`Missing ${reqDir} in /app/* CSP`);
      }
    }
  }

  if (permByPath.has('/*')) {
    errors.push('Permissions-Policy must not be set on /* in _headers (set per path instead)');
  }
  if (!permByPath.has('/')) {
    errors.push('Missing Permissions-Policy for / in _headers');
  } else {
    const rootPerm = permByPath.get('/').toLowerCase();
    if (!rootPerm.includes('camera=()') || !rootPerm.includes('microphone=()') || !rootPerm.includes('display-capture=()')) {
      errors.push('Permissions-Policy on / must deny camera, microphone, and display-capture');
    }
  }
  if (!permByPath.has('/app/*')) {
    errors.push('Missing Permissions-Policy for /app/* in _headers');
  }

  const lowerHeaders = headersText.toLowerCase();
  for (const reqHeader of [
    'strict-transport-security:',
    'includesubdomains',
    'x-content-type-options: nosniff',
    'referrer-policy: strict-origin-when-cross-origin',
    'x-frame-options: deny',
  ]) {
    if (!lowerHeaders.includes(reqHeader)) {
      errors.push(`Missing required security header directive in _headers: ${reqHeader}`);
    }
  }
}

const seedPath = resolve(process.cwd(), 'supabase', 'seed.sql');
if (existsSync(seedPath)) {
  const seedText = readFileSync(seedPath, 'utf8');
  if (!seedText.includes('DO NOT APPLY TO PRODUCTION')) {
    errors.push('supabase/seed.sql must retain the DO NOT APPLY TO PRODUCTION warning header');
  }
}

const files = walk(distDir);
const jwtPattern = /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
const secretPatterns = [
  { name: 'service_role', re: /service_role/ },
  { name: 'sk- key', re: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { name: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'dev seed invite', re: /superadmin@elzeo\.in/i },
];

for (const file of files) {
  const rel = file.slice(distDir.length + 1).replace(/\\/g, '/');
  const size = statSync(file).size;
  if (size > maxBytes) {
    errors.push(`File exceeds 25 MiB: ${rel} (${size} bytes)`);
  }
  if (file.endsWith('.map')) {
    errors.push(`Source map found in dist/: ${rel}`);
  }

  const ext = extname(file).toLowerCase();
  if (['.html', '.js', '.mjs', '.css', '.json', '.txt'].includes(ext)) {
    const content = readFileSync(file, 'utf8');
    for (const pat of secretPatterns) {
      if (pat.re.test(content)) {
        errors.push(`Secret pattern (${pat.name}) found in dist/${rel}`);
      }
    }
    const jwts = content.match(jwtPattern) || [];
    for (const jwt of jwts) {
      if (!anonKey || jwt !== anonKey) {
        errors.push(`Unexpected JWT found in dist/${rel}`);
      }
    }
    if (ext === '.html') {
      const inlineScript = /<script(?![^>]*\bsrc=)(?![^>]*\btype=["']application\/ld\+json["'])[^>]*>/i;
      if (inlineScript.test(content)) {
        errors.push(`Inline <script> without src found in dist/${rel}`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error('Release gate failed:');
  for (const e of errors) console.error(` - ${e}`);
  process.exit(1);
}

console.log(`Release gate passed (${files.length} files checked).`);
