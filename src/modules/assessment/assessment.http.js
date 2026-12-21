const { randomUUID } = require('node:crypto');

function safeErrorMessage(error) {
  return String(error?.message || 'Unknown error')
    .replace(/(authorization|cookie|api[_-]?key|token)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/AIza[\w-]{20,}/g, '[REDACTED]')
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, 'postgresql://[REDACTED]')
    .slice(0, 300);
}

function handleControllerError(error, res, req, requestId) {
  if (error?.origin === 'judge0') {
    console.warn('[Code execution provider unavailable]', JSON.stringify({
      requestId,
      endpoint: req?.originalUrl?.split('?')[0] || null,
      statusCode: 503,
      errorCategory: error.code || 'JUDGE0_PROVIDER_ERROR',
    }));
    return res.status(503).json({
      success: false,
      message: 'Code execution service is unavailable. Please try again later.',
      errors: { code: 'EXECUTION_PROVIDER_UNAVAILABLE', requestId },
      requestId,
    });
  }

  if (error?.origin === 'gemini' || error?.code?.startsWith?.('AI_')) {
    const statusCode = error.statusCode && error.statusCode >= 400 && error.statusCode < 500
      ? error.statusCode
      : 503;
    console.error('[Assessment request failed]', JSON.stringify({
      requestId,
      endpoint: req?.originalUrl?.split('?')[0] || null,
      upstreamEndpoint: error.origin === 'gemini' ? 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent' : null,
      method: req?.method || null,
      operation: error.operation || 'assessment_controller',
      origin: error.origin || 'ai_generation',
      statusCode,
      errorCategory: error.code || 'AI_PROVIDER_ERROR',
      upstreamRequestId: error.requestId || null,
      message: safeErrorMessage(error),
    }));
    return res.status(statusCode).json({
      success: false,
      message: error.message || 'AI generation could not be completed.',
      errors: {
        ...(error.errors || {}),
        code: error.code || error.errors?.code || 'AI_PROVIDER_ERROR',
        requestId,
      },
    });
  }

  if (error?.name === 'ZodError') {
    const errors = {};
    for (const issue of error.issues || []) {
      const path = issue.path?.join('.') || 'request';
      if (!errors[path]) errors[path] = issue.message;
    }

    return res.status(422).json({
      success: false,
      message: error.issues[0]?.message || 'Invalid request data.',
      errors,
    });
  }

  const prismaCode = typeof error?.code === 'string' ? error.code : '';
  if (prismaCode === 'P2002') {
    return res.status(409).json({ success: false, message: 'A resource with these values already exists.' });
  }
  if (prismaCode === 'P2003') {
    return res.status(409).json({ success: false, message: 'This resource is referenced and cannot be changed.' });
  }
  if (prismaCode === 'P2025') {
    return res.status(404).json({ success: false, message: 'Resource not found.' });
  }
  if (prismaCode === 'P2034') {
    return res.status(409).json({ success: false, message: 'A concurrent update occurred. Retry the request.' });
  }
  if (prismaCode === 'P2010' && error?.meta?.code === '40001') {
    return res.status(409).json({ success: false, message: 'A concurrent update occurred. Retry the request.' });
  }

  if (error?.statusCode && error.statusCode < 500) {
    if (error.statusCode === 429 && error.errors?.retryAfterSeconds) {
      res.setHeader('Retry-After', String(error.errors.retryAfterSeconds));
    }
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
      ...(error.errors ? { errors: { ...error.errors, requestId } } : { errors: { requestId } }),
      requestId: error.requestId || requestId,
    });
  }

  console.error('[Assessment request failed]', JSON.stringify({
    requestId,
    endpoint: req?.originalUrl?.split('?')[0] || null,
    method: req?.method || null,
    operation: error?.operation || 'assessment_controller',
    origin: 'assessment_api',
    statusCode: 500,
    errorName: error?.name || 'UnknownError',
    errorCode: prismaCode || error?.code || null,
    errorCategory: prismaCode || 'ASSESSMENT_INTERNAL_ERROR',
    message: safeErrorMessage(error),
  }));
  return res.status(500).json({ success: false, message: 'Assessment data operation failed.', errors: { requestId } });
}

function asyncController(handler) {
  return async function assessmentController(req, res) {
    const requestId = req.requestId || randomUUID();
    res.setHeader('X-Request-ID', requestId);
    try {
      const result = await handler(req);
      return res.status(result.statusCode || 200).json({
        success: true,
        message: result.message,
        data: result.data,
      });
    } catch (error) {
      return handleControllerError(error, res, req, requestId);
    }
  };
}

module.exports = { asyncController, handleControllerError };
