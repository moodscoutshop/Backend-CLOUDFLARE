import fs from 'fs';

const serverCode = fs.readFileSync('server.js', 'utf8');

function extractFunction(code, funcName) {
  const startIdx = code.indexOf(`function ${funcName}`);
  if (startIdx === -1) return null;
  
  let braceCount = 0;
  let inFunc = false;
  let endIdx = -1;
  
  for (let i = startIdx; i < code.length; i++) {
    if (code[i] === '{') {
      inFunc = true;
      braceCount++;
    } else if (code[i] === '}') {
      braceCount--;
      if (inFunc && braceCount === 0) {
        endIdx = i + 1;
        break;
      }
    }
  }
  
  if (endIdx !== -1) {
    let funcCode = code.substring(startIdx, endIdx);
    // if it had async before it, capture it
    const asyncStart = code.lastIndexOf('async ', startIdx);
    if (asyncStart !== -1 && asyncStart > startIdx - 10) {
      funcCode = 'async ' + funcCode;
    }
    return `export ${funcCode}\n`;
  }
  return null;
}

const funcsToExtract = [
  'searchProductsHybridByKeywords',
  'generateEbayWidgetEmbed',
  'searchEbayWithKeywords',
  'isShopifyDbSearchEnabled',
  'normalizeSearchKeywords',
  'getKeywordOffset',
  'searchEbay'
];

let addedContent = '\n// Extracted from server.js\n';
for (const fn of funcsToExtract) {
  const extracted = extractFunction(serverCode, fn);
  if (extracted) {
    addedContent += extracted + '\n';
  } else {
    console.log(`Could not find ${fn}`);
  }
}

// Read ebay-service.js
let ebayServicePath = 'src/services/ebay-service.js';
let ebayServiceCode = fs.readFileSync(ebayServicePath, 'utf8');
ebayServiceCode += addedContent;
fs.writeFileSync(ebayServicePath, ebayServiceCode);

console.log('Appended functions to ebay-service.js');
