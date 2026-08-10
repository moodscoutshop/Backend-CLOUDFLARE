import fs from 'fs';
import path from 'path';

const DB_DIR = 'f:/Inuberry/MOODMATCH/Moodscout/moodscout-landing-backend/database';
const DEST_FILE = 'f:/Inuberry/MOODMATCH/Moodscout/moodscout-landing-backend/src/database/schemas.js';

if (!fs.existsSync(path.dirname(DEST_FILE))) {
  fs.mkdirSync(path.dirname(DEST_FILE), { recursive: true });
}

// We only need the files that are actually run during initialisation/migrations
const files = [
  'schema.sql',
  'blog-schema.sql',
  'error-reports-schema.sql',
  'referral-schema.sql',
  'shopify-affiliate-schema.sql',
  'shopify-shops-schema.sql',
  'stripe-schema-migration.sql',
  'enable-fuzzy-search.sql',
  'shopify-developer-withdrawals-migration.sql'
];

let jsContent = '/**\n * Database schemas inline for Cloudflare Workers.\n * Migrations and initializations read these strings instead of the filesystem.\n */\n\n';

for (const file of files) {
  const filePath = path.join(DB_DIR, file);
  if (fs.existsSync(filePath)) {
    const content = fs.readFileSync(filePath, 'utf8');
    // Escape backticks and ${}
    const escapedContent = content.replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
    const varName = file.replace(/[-.](\w)/g, (_, c) => c.toUpperCase()).replace('.sql', '');
    jsContent += `export const ${varName} = \`${escapedContent}\`;\n\n`;
  }
}

// Add an export object for easy mapping
jsContent += 'export const SCHEMAS = {\n';
for (const file of files) {
  const varName = file.replace(/[-.](\w)/g, (_, c) => c.toUpperCase()).replace('.sql', '');
  jsContent += `  '${file}': ${varName},\n`;
}
jsContent += '};\n';

fs.writeFileSync(DEST_FILE, jsContent);
console.log('Schemas bundled successfully to', DEST_FILE);
