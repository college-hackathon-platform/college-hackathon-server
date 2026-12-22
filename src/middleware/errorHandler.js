function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    return next(error);
  }

  if (error && error.type === 'entity.parse.failed') {
    return res.status(400).json({
      success: false,
      message: 'Malformed JSON request body.',
    });
  }

  if (error && error.name === 'MulterError') {
    const statusCode = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message = error.code === 'LIMIT_FILE_SIZE'
      ? 'Uploaded file exceeds the maximum allowed size.'
      : 'Invalid file upload.';
    return res.status(statusCode).json({
      success: false,
      message,
    });
  }

  if (error && error.name === 'ZodError') {
    return res.status(400).json({
      success: false,
      message: error.issues?.[0]?.message || 'Invalid request data.',
    });
  }

  const statusCode = error && Number.isInteger(error.statusCode) ? error.statusCode : 500;
  const rawMessage = error && error.message ? error.message : 'Internal server error';

  if (statusCode >= 500) {
    console.error(`[${req.requestId || 'unknown'}] Unhandled server error:`, rawMessage);
    const publicMessage = process.env.NODE_ENV === 'production'
      ? 'Internal server error.'
      : (Number.isInteger(error?.statusCode) ? rawMessage : 'Internal server error.');
    return res.status(statusCode).json({
      success: false,
      message: publicMessage,
      ...(req.requestId ? { requestId: req.requestId } : {}),
    });
  }

  return res.status(statusCode).json({
    success: false,
    message: rawMessage,
    ...(error.errors ? { errors: error.errors } : {}),
  });
}

module.exports = errorHandler;
