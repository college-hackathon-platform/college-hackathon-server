const assert = require('node:assert/strict');
const test = require('node:test');
const { z } = require('zod');

const { createEventSchema, updateEventSchema } = require('../admin/adminEvent.validation');
const { createContestSchema, updateContestSchema } = require('../assessment/codingContest.service');
const { listAssignmentsSchema } = require('../assessment/creationWorkflow.service');
const { listRegistrationsSchema } = require('./registration.validation');

test('event creation defaults to MANUAL approval (backward compatible)', () => {
  const parsed = createEventSchema.parse({ title: 'Hackathon 2026' });
  assert.equal(parsed.registrationApprovalMode, 'MANUAL');
});

test('event creation accepts AUTOMATIC approval', () => {
  const parsed = createEventSchema.parse({ title: 'Hackathon 2026', registrationApprovalMode: 'AUTOMATIC' });
  assert.equal(parsed.registrationApprovalMode, 'AUTOMATIC');
});

test('event creation rejects unknown approval modes', () => {
  assert.throws(() => createEventSchema.parse({ title: 'Hackathon 2026', registrationApprovalMode: 'AUTO' }), z.ZodError);
});

test('event update accepts approval mode change without touching other fields', () => {
  const parsed = updateEventSchema.parse({ registrationApprovalMode: 'AUTOMATIC' });
  assert.equal(parsed.registrationApprovalMode, 'AUTOMATIC');
});

test('coding contest creation accepts registrationApprovalMode', () => {
  const parsed = createContestSchema.parse({ title: 'Code Sprint', registrationApprovalMode: 'MANUAL' });
  assert.equal(parsed.registrationApprovalMode, 'MANUAL');
});

test('coding contest creation accepts legacy requiresApproval flag', () => {
  const parsed = createContestSchema.parse({ title: 'Code Sprint', requiresApproval: true });
  assert.equal(parsed.requiresApproval, true);
});

test('coding contest update accepts approval mode', () => {
  const parsed = updateContestSchema.parse({ registrationApprovalMode: 'AUTOMATIC' });
  assert.equal(parsed.registrationApprovalMode, 'AUTOMATIC');
});

test('creation assignment list filters parse moduleType/status/search', () => {
  const parsed = listAssignmentsSchema.parse({ moduleType: 'ASSESSMENT', status: 'PENDING', search: 'DSA' });
  assert.equal(parsed.moduleType, 'ASSESSMENT');
  assert.equal(parsed.status, 'PENDING');
  assert.equal(parsed.search, 'DSA');
});

test('creation assignment list rejects unknown status', () => {
  assert.throws(() => listAssignmentsSchema.parse({ status: 'UNKNOWN' }), z.ZodError);
});

test('admin registration list accepts eventId filter', () => {
  const parsed = listRegistrationsSchema.parse({ eventId: '550e8400-e29b-41d4-a716-446655440000' });
  assert.equal(parsed.eventId, '550e8400-e29b-41d4-a716-446655440000');
});
