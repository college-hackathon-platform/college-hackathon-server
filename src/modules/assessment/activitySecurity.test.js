'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stateFor, serializeActivity } = require('./studentActivities.service');
const { requestSchema, validateQuestion } = require('./codingAiGeneration.service');

test('activity lifecycle avoids draft visibility and marks an approved contest ready', () => {
  const now = new Date('2026-12-16T10:00:00Z');
  assert.equal(stateFor({ status: 'DRAFT', registration: null }, now).phase, 'CLOSED');
  assert.equal(stateFor({ status: 'PUBLISHED', startsAt: '2026-12-16T11:00:00Z', registration: null }, now).phase, 'UPCOMING');
  assert.equal(stateFor({ status: 'PUBLISHED', registration: { status: 'PENDING' } }, now).phase, 'PENDING_APPROVAL');
  assert.equal(stateFor({ status: 'PUBLISHED', statusLabel: 'APPROVED', registration: {} }, now).phase, 'READY');
  assert.equal(stateFor({ status: 'PUBLISHED', endsAt: '2026-12-16T09:00:00Z', registration: null }, now).phase, 'CLOSED');
});

test('student activity serialization does not invent marks or enrollability', () => {
  const item = serializeActivity('ASSESSMENT', { id: 'a', title: 'Quiz', status: 'DRAFT', enrollmentPolicy: 'VOLUNTARY', _count: { questions: 2 }, totalMarks: 10, enrollments: [] }, new Date());
  assert.equal(item.detailPath, '/student/assessments/a');
  assert.equal(item.questionCount, 2);
  assert.equal(item.canEnroll, false);
  assert.equal(serializeActivity('CODING', { id: 'c', title: 'Code', status: 'PUBLISHED', visibility: 'PUBLIC', allowedLanguages: ['python'], _count: { problems: 1 }, registrations: [] }, new Date()).canEnroll, true);
});

test('coding AI requests are bounded and candidate test cases must include sample and hidden cases', () => {
  assert.equal(requestSchema.safeParse({ topic: 'Arrays', count: 1 }).success, true);
  assert.equal(requestSchema.safeParse({ topic: 'Arrays', count: 999 }).success, false);
  const issues = validateQuestion({ title: 'Array sum', statement: 'Sum the integers in the array.', inputFormat: 'n, values', outputFormat: 'sum', constraints: 'n < 100', difficulty: 'EASY', marks: 10, supportedLanguages: ['python'], timeLimitMs: 2000, memoryLimitKb: 262144, sampleTestCases: [{ input: '1 2', output: '3' }], hiddenTestCases: [], referenceSolution: 'print(sum(map(int,input().split())))', explanation: 'Add the values.', tags: ['arrays'] }, { topic: 'Arrays', difficulty: 'EASY', count: 1 });
  assert.ok(issues.some((issue) => issue.includes('hiddenTestCases')));
});

test('student ownership is explicit for profile and coding arena roles', async () => {
  const profile = require('../student/studentProfile.service');
  await assert.rejects(() => profile.updateStudentProfile({ id: 'x', role: 'ADMIN' }, { displayName: 'x' }), (error) => error.statusCode === 403);
  await assert.rejects(() => profile.getStudentProfile({ id: 'x', role: 'FACULTY' }), (error) => error.statusCode === 403);
});
