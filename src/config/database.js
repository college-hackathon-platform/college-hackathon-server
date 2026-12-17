const { PrismaClient } = require('@prisma/client');

// PrismaClient caching for development to prevent connection limit issues
const globalForPrisma = global;

const prisma = globalForPrisma.prisma || new PrismaClient();

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;

module.exports = prisma;
