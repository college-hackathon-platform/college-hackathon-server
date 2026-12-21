'use strict';

require('dotenv').config();
const prisma = require('../src/config/database');

async function main() {
  try {
    const tables = await prisma.$queryRaw`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('AIGenerationBatch', 'AIGeneratedQuestion', 'QuestionBankQuestion') ORDER BY table_name`;
    console.log(JSON.stringify({ present: tables.map((row) => row.table_name) }, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error) => {
  console.error(`Database schema inspection failed: ${error.code || error.name}`);
  process.exitCode = 1;
});
