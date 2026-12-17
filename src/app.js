const express = require('express');
const { randomUUID } = require('node:crypto');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const prisma = require('./config/database');
const authRoutes = require('./modules/auth/auth.routes');
const adminRoutes = require('./modules/admin/admin.routes');
const facultyRoutes = require('./modules/faculty/faculty.routes');
const studentRoutes = require('./modules/student/student.routes');
const teamRoutes = require('./modules/team/team.routes');
const registrationRoutes = require('./modules/registration/registration.routes');
const evaluatorRoutes = require('./modules/evaluator/evaluator.routes');
const errorHandler = require('./middleware/errorHandler');
const evaluatorService = require('./modules/admin/evaluatorManagement.service');
const assessmentEvaluatorInvitationService = require('./modules/assessment/assessmentEvaluatorInvitation.service');
const maintenanceMode = require('./middleware/maintenanceMode');
const platformSettingsController = require('./modules/admin/platformSettings.controller');
const aiRoutes = require('./modules/ai/ai.routes');

const app = express();
const allowedOrigin = String(process.env.CLIENT_URL || 'http://localhost:5173').trim().replace(/^['"]|['"]$/g, '').replace(/\/$/, '');

app.use(helmet());
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || origin === allowedOrigin) {
        callback(null, true);
        return;
      }

      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Refresh-Token', 'Origin', 'Idempotency-Key', 'X-Request-ID'],
    exposedHeaders: ['X-Request-ID'],
  }),
);
app.use((req, res, next) => {
  const requestId = randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-ID', requestId);
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

app.use('/api/v1', maintenanceMode);

app.get('/api/v1/platform/status', platformSettingsController.getPublicStatus);

app.get('/api/v1/evaluator/invitations/:token', async (req, res, next) => {
  try {
    const token = String(req.params.token || '').trim();
    if (!token || token.length < 32) {
      return res.status(404).json({ success: false, message: 'Invalid evaluator invitation.' });
    }
    const result = await evaluatorService.getInvitationByToken(token);
    return res.status(200).json({ success: true, message: 'Evaluator invitation retrieved successfully.', data: result });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/v1/assessment-evaluator/invitations/:token', async (req, res, next) => {
  try {
    const token = String(req.params.token || '').trim();
    if (!token || token.length < 32) {
      return res.status(404).json({ success: false, message: 'Invalid assessment evaluator invitation.' });
    }
    const result = await assessmentEvaluatorInvitationService.getInvitationByToken(token);
    return res.status(200).json({ success: true, message: 'Assessment evaluator invitation retrieved successfully.', data: result });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/v1/health', async (req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({
      success: true,
      message: 'Backend is running successfully',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      version: process.env.npm_package_version || require('../package.json').version,
      services: {
        api: 'operational',
        database: 'connected',
      },
    });
  } catch {
    res.status(503).json({
      success: false,
      message: 'Service temporarily unavailable',
      services: {
        api: 'operational',
        database: 'unavailable',
      },
    });
  }
});

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/faculty', facultyRoutes);
app.use('/api/v1/student', studentRoutes);
app.use('/api/v1/teams', teamRoutes);
app.use('/api/v1/registrations', registrationRoutes);
app.use('/api/v1/assessment-evaluator', evaluatorRoutes);
app.use('/api/v1/admin/ai', aiRoutes);
app.use('/api/v1/faculty/ai', aiRoutes);

app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    message: 'API route not found',
  });
});

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: 'Route not found',
  });
});

app.use(errorHandler);

module.exports = app;
