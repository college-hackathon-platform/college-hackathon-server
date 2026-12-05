function handleControllerError(error, res) {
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
    return res.status(error.statusCode).json({
      success: false,
      message: error.message,
      ...(error.errors ? { errors: error.errors } : {}),
    });
  }

  console.error('Assessment module request failed:', error?.name || 'UnknownError', prismaCode || '');
  return res.status(500).json({ success: false, message: 'Assessment data operation failed.' });
}

function asyncController(handler) {
  return async function assessmentController(req, res) {
    try {
      const result = await handler(req);
      return res.status(result.statusCode || 200).json({
        success: true,
        message: result.message,
        data: result.data,
      });
    } catch (error) {
      return handleControllerError(error, res);
    }
  };
}

module.exports = { asyncController, handleControllerError };
