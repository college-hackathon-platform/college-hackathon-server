'use strict';

require('dotenv').config();

const { loadAIConfig } = require('../src/modules/ai/validators/aiConfig.validation');
const { createProvider } = require('../src/modules/ai/services/aiProvider.service');

async function main() {
  const config = loadAIConfig(process.env, { requireProviderCredentials: true });
  const provider = createProvider();
  try {
    const result = await provider.generateStructured({
      model: config.geminiModel,
      prompt: 'Return exactly this JSON object: {"ok":true}.',
      schema: {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
        required: ['ok'],
        additionalProperties: false,
      },
      maxOutputTokens: 64,
      retryLimit: 0,
    });
    console.log(JSON.stringify({ status: 'CONNECTED', model: result.model, result: result.content }));
  } catch (error) {
    console.log(JSON.stringify({
      status: 'FAILED',
      model: config.geminiModel,
      code: error.code || null,
      statusCode: error.statusCode || null,
      retryable: Boolean(error.retryable),
      message: error.message,
    }));
    process.exitCode = 1;
  }
}

void main();
