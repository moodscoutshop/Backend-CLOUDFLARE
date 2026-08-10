import fs from 'fs';
import path from 'path';

const SRC_DIR = 'f:/Inuberry/MOODMATCH/Moodscout/moodscout-landing-backend/services';
const DEST_DIR = 'f:/Inuberry/MOODMATCH/Moodscout/moodscout-landing-backend/src/services';

if (!fs.existsSync(DEST_DIR)) {
  fs.mkdirSync(DEST_DIR, { recursive: true });
}

const files = [
  'referral-service.js',
  'shopify-affiliate-service.js',
  'epn-service.js',
  'shopifyProductSync.js',
  'dbProductSearch.js',
  'scrapeWithRetry.js',
  'upload-service.js',
  'stripe-service.js'
];

for (const file of files) {
  const srcPath = path.join(SRC_DIR, file);
  const destPath = path.join(DEST_DIR, file);
  
  if (!fs.existsSync(srcPath)) continue;
  
  let content = fs.readFileSync(srcPath, 'utf8');
  
  // Replace const x = require('y') with import x from 'y'
  // Special cases for destructured imports
  content = content.replace(/const\s+\{\s*([^}]+)\s*\}\s*=\s*require\((['"])([^'"]+)\2\);/g, (match, vars, quote, module) => {
    // If it's a local import, ensure it has .js extension
    if (module.startsWith('.') && !module.endsWith('.js')) {
      module += '.js';
    }
    return `import { ${vars} } from '${module}';`;
  });
  
  content = content.replace(/const\s+([a-zA-Z0-9_]+)\s*=\s*require\((['"])([^'"]+)\2\);/g, (match, varName, quote, module) => {
    if (module.startsWith('.') && !module.endsWith('.js')) {
      module += '.js';
    }
    // node-fetch is removed in Workers, we can just remove the import or comment it
    if (module === 'node-fetch') return '// import fetch from "node-fetch"; // Native fetch is used';
    if (module === 'fs') return '// import fs from "fs"; // Not available in Workers';
    if (module === 'path') return '// import path from "path"; // Not available in Workers';
    if (module === 'cloudinary') return 'import { v2 as cloudinary } from "cloudinary"; // Handled differently in Workers if used directly';
    return `import ${varName} from '${module}';`;
  });
  
  // Replace module.exports = { ... }
  content = content.replace(/module\.exports\s*=\s*\{([^}]+)\};/g, 'export { $1 };');
  
  // Replace module.exports = ClassName
  content = content.replace(/module\.exports\s*=\s*([a-zA-Z0-9_]+);/g, 'export default $1;');
  
  fs.writeFileSync(destPath, content);
  console.log(`Ported ${file}`);
}
