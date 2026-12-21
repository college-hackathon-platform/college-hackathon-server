const EXECUTION_READINESS = Object.freeze({
  available: false,
  message: 'Code execution is unavailable until a Judge0 provider is configured and independently verified.',
});

function getCodingExecutionReadiness() {
  return EXECUTION_READINESS;
}

function isCodingExecutionAvailable() {
  return EXECUTION_READINESS.available;
}

module.exports = {
  getCodingExecutionReadiness,
  isCodingExecutionAvailable,
};