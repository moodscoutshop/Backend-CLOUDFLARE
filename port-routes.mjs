import fs from 'fs';
import path from 'path';

const SRC_DIR = 'f:/Inuberry/MOODMATCH/Moodscout/moodscout-landing-backend/routes';
const DEST_DIR = 'f:/Inuberry/MOODMATCH/Moodscout/moodscout-landing-backend/src/routes';

if (!fs.existsSync(DEST_DIR)) fs.mkdirSync(DEST_DIR, { recursive: true });
const webhooksDest = path.join(DEST_DIR, 'webhooks');
if (!fs.existsSync(webhooksDest)) fs.mkdirSync(webhooksDest, { recursive: true });

function migrateRouteFile(srcPath, destPath) {
  let content = fs.readFileSync(srcPath, 'utf8');

  // Convert requires to imports
  content = content.replace(/const\s+\{\s*([^}]+)\s*\}\s*=\s*require\((['"])([^'"]+)\2\);/g, (match, vars, quote, module) => {
    if (module.startsWith('.') && !module.endsWith('.js')) module += '.js';
    return `import { ${vars} } from '${module}';`;
  });
  content = content.replace(/const\s+([a-zA-Z0-9_]+)\s*=\s*require\((['"])([^'"]+)\2\);/g, (match, varName, quote, module) => {
    if (module.startsWith('.') && !module.endsWith('.js')) module += '.js';
    if (module === 'express') return `import { Hono } from 'hono';`;
    return `import ${varName} from '${module}';`;
  });

  // Express router to Hono router
  content = content.replace(/const\s+router\s*=\s*express\.Router\(\);/g, 'const router = new Hono();');

  // Remove function wrapper
  content = content.replace(/function\s+[a-zA-Z0-9_]+\s*\([^)]*\)\s*\{/g, '');
  content = content.replace(/return\s+router;\s*\}/g, 'export default router;');
  content = content.replace(/module\.exports\s*=\s*[a-zA-Z0-9_]+;/g, '');
  content = content.replace(/module\.exports\s*=\s*router;/g, 'export default router;');

  // Middleware conversions
  content = content.replace(/requireFirebaseUser/g, 'requireFirebaseUser'); // Keep names
  content = content.replace(/verifyAdmin/g, 'verifyAdmin');

  // Request & Response conversions
  content = content.replace(/async\s+\(req,\s*res\)\s*=>\s*\{/g, 'async (c) => {');
  content = content.replace(/\(req,\s*res\)\s*=>\s*\{/g, 'async (c) => {');
  
  // Replace req and res usages
  content = content.replace(/req\.body/g, '(await c.req.json().catch(()=>({})))');
  content = content.replace(/req\.params\.([a-zA-Z0-9_]+)/g, "c.req.param('$1')");
  content = content.replace(/req\.query\.([a-zA-Z0-9_]+)/g, "c.req.query('$1')");
  content = content.replace(/req\.user/g, "c.get('user')");
  content = content.replace(/req\.admin/g, "c.get('admin')");
  
  // Status and JSON
  content = content.replace(/res\.status\(([0-9]+)\)\.json\(([^)]+)\)/g, 'c.json($2, $1)');
  content = content.replace(/res\.status\(([0-9]+)\)\.send\(([^)]+)\)/g, 'c.text($2, $1)');
  content = content.replace(/res\.json\(([^)]+)\)/g, 'c.json($1)');
  content = content.replace(/res\.send\(([^)]+)\)/g, 'c.text($1)');
  
  // Database client
  content = content.replace(/const\s+client\s*=\s*await\s+getClient\(\);/g, 'const client = c.env.DB;');
  content = content.replace(/await\s+client\.end\(\);/g, '');

  // Specific Express headers
  content = content.replace(/res\.setHeader\([^)]+\);?/g, '');
  
  // Some fixes for double returns
  content = content.replace(/return\s+return\s+/g, 'return ');

  // Hack for middleware signatures
  content = content.replace(/router\.(get|post|put|delete|patch)\((['"][^'"]+['"]),\s*([a-zA-Z0-9_]+),\s*async\s*\(c\)/g, "router.$1($2, $3, async (c)");

  fs.writeFileSync(destPath, content);
  console.log(`Ported ${srcPath} -> ${destPath}`);
}

function processDirectory(src, dest) {
  const files = fs.readdirSync(src);
  for (const file of files) {
    const srcPath = path.join(src, file);
    const destPath = path.join(dest, file);
    if (fs.statSync(srcPath).isDirectory()) {
      if (!fs.existsSync(destPath)) fs.mkdirSync(destPath, { recursive: true });
      processDirectory(srcPath, destPath);
    } else if (file.endsWith('.js')) {
      // auth.js was already manually ported
      if (file !== 'auth.js') {
        migrateRouteFile(srcPath, destPath);
      }
    }
  }
}

processDirectory(SRC_DIR, DEST_DIR);
