const { spawnSync } = require('node:child_process');
const path = require('node:path');

const testFiles = [
  'src/modules/admin/assessmentAnalytics.integration.test.js',
  'src/modules/assessment/assessment.attempt.integration.test.js',
  'src/modules/assessment/assessment.enrollment.integration.test.js',
  'src/modules/assessment/assessment.evaluation.integration.test.js',
  'src/modules/assessment/assessmentEvaluatorInvitation.integration.test.js',
];

const result = spawnSync(process.execPath, [
  '--test',
  '--test-concurrency=1',
  ...testFiles.map((file) => path.resolve(__dirname, '..', file)),
], {
  stdio: 'inherit',
  env: { ...process.env, ASSESSMENT_INTEGRATION_TESTS: '1' },
});

if (result.error) {
  console.error('Failed to start assessment integration tests:', result.error.message);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
