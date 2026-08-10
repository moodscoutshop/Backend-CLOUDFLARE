import fs from 'fs';
import path from 'path';

const SRC_DIR = 'f:/Inuberry/MOODMATCH/Moodscout/moodscout-landing-backend';

function extractRoutes(content, fileName, prefix = '') {
  const routes = [];
  const regex = /(?:app|router)\.(get|post|put|delete|patch|all)\(['"]([^'"]+)['"]/g;
  let match;
  while ((match = regex.exec(content)) !== null) {
    const method = match[1].toUpperCase();
    const routePath = prefix + match[2];
    routes.push({ method, path: routePath, file: fileName });
  }
  return routes;
}

let allRoutes = [];

// Server.js routes
const serverContent = fs.readFileSync(path.join(SRC_DIR, 'server.js'), 'utf8');
allRoutes = allRoutes.concat(extractRoutes(serverContent, 'server.js'));

// Routes directory
const routesDir = path.join(SRC_DIR, 'routes');
if (fs.existsSync(routesDir)) {
  const files = fs.readdirSync(routesDir);
  for (const file of files) {
    const filePath = path.join(routesDir, file);
    if (fs.statSync(filePath).isFile() && file.endsWith('.js')) {
      const content = fs.readFileSync(filePath, 'utf8');
      
      // Determine prefix based on server.js imports
      // Roughly mapping filenames to typical route prefixes:
      let prefix = '/api';
      if (file === 'admin.js') prefix = '/api/admin';
      if (file === 'admin-blog.js') prefix = '/api/admin/blog';
      if (file === 'admin-reports.js') prefix = '/api/admin/reports';
      if (file === 'admin-shopify-affiliates.js') prefix = '/api/admin/shopify-affiliates';
      if (file === 'auth.js') prefix = '/api/auth';
      if (file === 'blog.js') prefix = '/api/blog';
      if (file === 'referral.js') prefix = '/api/referral';
      if (file === 'reports.js') prefix = '/api/reports';
      if (file === 'shopify-affiliates.js') prefix = '/api/shopify-affiliates';

      allRoutes = allRoutes.concat(extractRoutes(content, `routes/${file}`, prefix));
    }
  }
}

// Check webhooks
const webhooksDir = path.join(routesDir, 'webhooks');
if (fs.existsSync(webhooksDir)) {
  const files = fs.readdirSync(webhooksDir);
  for (const file of files) {
    const filePath = path.join(webhooksDir, file);
    if (fs.statSync(filePath).isFile() && file.endsWith('.js')) {
      const content = fs.readFileSync(filePath, 'utf8');
      allRoutes = allRoutes.concat(extractRoutes(content, `routes/webhooks/${file}`, '/webhooks'));
    }
  }
}

fs.writeFileSync(path.join(SRC_DIR, 'routes-list.json'), JSON.stringify(allRoutes, null, 2));
console.log(`Extracted ${allRoutes.length} routes.`);
