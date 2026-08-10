import fs from 'fs';

const sourceCode = fs.readFileSync('services/ebay-service.js', 'utf8');

function extractFunction(code, funcName) {
  let startIdx = code.indexOf(`async function ${funcName}`);
  if (startIdx === -1) {
    startIdx = code.indexOf(`function ${funcName}`);
  }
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
    return `export ${funcCode}\n`;
  }
  return null;
}

const funcsToExtract = [
  'generateEbayWidgetEmbed',
  'searchEbayWithKeywords',
  'searchEbay'
];

let addedContent = '\n// Extracted from services/ebay-service.js\n';
for (const fn of funcsToExtract) {
  const extracted = extractFunction(sourceCode, fn);
  if (extracted) {
    addedContent += extracted + '\n';
  } else {
    console.log(`Could not find ${fn}`);
  }
}

// Read ebay-service.js
let destPath = 'src/services/ebay-service.js';
let destCode = fs.readFileSync(destPath, 'utf8');
destCode += addedContent;
fs.writeFileSync(destPath, destCode);

console.log('Appended remaining functions to ebay-service.js');
