const assert = require('node:assert/strict');
const test = require('node:test');
const { fillMissingCounts } = require('./assessmentAnalytics.service');

test('fills absent status and source groups with zero for empty analytics tables', () => {
  assert.deepEqual(
    fillMissingCounts(['DRAFT', 'PUBLISHED', 'PAUSED', 'ARCHIVED'], {}),
    { DRAFT: 0, PUBLISHED: 0, PAUSED: 0, ARCHIVED: 0 },
  );
  assert.deepEqual(
    fillMissingCounts(['INVITED', 'ENROLLED', 'REVOKED'], { ENROLLED: 3 }),
    { INVITED: 0, ENROLLED: 3, REVOKED: 0 },
  );
});
