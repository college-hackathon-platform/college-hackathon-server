'use strict';

require('dotenv').config();

const { runGeminiSmokeTest } = require('../src/modules/ai/services/aiConfig.service');
const { sanitizeProviderError } = require('../src/modules/ai/errors/aiProvider.errors');

async function main() {
  try {
    const result = await runGeminiSmokeTest();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    const safe = sanitizeProviderError(error).toSafeJSON();
    console.error(JSON.stringify({ status: 'FAILED', ...safe }));
    process.exitCode = 1;
  }
}

void main();
