const delay = (ms) => new Promise((res) => setTimeout(res, ms));

function isHardFailure(err) {
  if (!err) return false;

  const message = err.message?.toLowerCase() || '';

  return (
    message.includes('cannot find module') ||
    message.includes('puppeteer') ||
    message.includes('require stack') ||
    message.includes('authentication') ||
    message.includes('login required') ||
    message.includes('private board')
  );
}

function isRetryableError(err) {
  if (!err) return false;

  const message = err.message?.toLowerCase() || '';

  return (
    message.includes('timeout') ||
    message.includes('navigation') ||
    message.includes('network') ||
    message.includes('empty') ||
    message.includes('failed to scrape')
  );
}

function isEmptyResult(result) {
  if (!result) return true;

  if (Array.isArray(result) && result.length === 0) return true;

  if (typeof result === 'object') {
    if (Array.isArray(result.images) && result.images.length === 0) return true;
    if (Array.isArray(result.items) && result.items.length === 0) return true;
  }

  return false;
}

async function scrapeWithRetry(scrapeFn, args) {
  try {
    const result = await scrapeFn(...args);

    if (isEmptyResult(result)) {
      throw new Error('EMPTY_RESULT');
    }

    return result;
  } catch (err) {
    if (isHardFailure(err)) {
      throw err;
    }

    if (!isRetryableError(err)) {
      throw err;
    }

    await delay(1500);

    const retryResult = await scrapeFn(...args);

    if (isEmptyResult(retryResult)) {
      throw new Error('EMPTY_RESULT');
    }

    return retryResult;
  }
}

module.exports = scrapeWithRetry;