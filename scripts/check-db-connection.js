'use strict';

require('dotenv').config();
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

async function main() {
  try {
    await prisma.$connect();
    console.log('PostgreSQL connected.');
  } catch (error) {
    console.log(`PostgreSQL unavailable: ${error.code || error.name}.`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
