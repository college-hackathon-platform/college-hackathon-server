const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const test = require('node:test');
require('dotenv').config({ quiet: true });
const prisma = require('../../config/database');
const app = require('../../app');
const { hashPassword } = require('../../utils/password');

function request(port, method, path, token, body, contentType = 'application/json') {
  return new Promise((resolve, reject) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) {
      if (typeof body === 'string' || Buffer.isBuffer(body)) {
        headers['Content-Type'] = contentType;
      } else {
        headers['Content-Type'] = 'application/json';
      }
    }

    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers,
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(raw) });
          } catch {
            resolve({ status: res.statusCode, body: raw });
          }
        });
      },
    );
    req.on('error', reject);
    if (body) {
      if (typeof body === 'object' && !Buffer.isBuffer(body) && !(typeof body === 'string')) {
        req.write(JSON.stringify(body));
      } else {
        req.write(body);
      }
    }
    req.end();
  });
}

test('Day 7 Combined Tasks 4 & 5 - Faculty Authentication, Assignments, Contests, Question Bank and Permissions', async (t) => {
  const suffix = randomUUID().slice(0, 8);
  let server;
  let port;
  const userIds = [];
  const bankIds = [];
  const contestIds = [];
  const assignmentIds = [];
  const assessmentIds = [];

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve();
    });
  });

  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    // Clean up created records in reverse order
    try {
      if (contestIds.length) {
        await prisma.codingTestCase.deleteMany({ where: { problem: { contestId: { in: contestIds } } } });
        await prisma.codingProblem.deleteMany({ where: { contestId: { in: contestIds } } });
        await prisma.codingContestSubmission.deleteMany({ where: { contestId: { in: contestIds } } });
        await prisma.codingContestParticipant.deleteMany({ where: { contestId: { in: contestIds } } });
        await prisma.codingContest.deleteMany({ where: { id: { in: contestIds } } });
      }
      if (assignmentIds.length) {
        await prisma.creationAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
      }
      if (assessmentIds.length) {
        await prisma.assessmentQuestionOption.deleteMany({ where: { question: { assessmentId: { in: assessmentIds } } } });
        await prisma.assessmentQuestion.deleteMany({ where: { assessmentId: { in: assessmentIds } } });
        await prisma.assessment.deleteMany({ where: { id: { in: assessmentIds } } });
      }
      if (bankIds.length) {
        await prisma.questionBankOption.deleteMany({ where: { question: { questionBankId: { in: bankIds } } } });
        await prisma.questionBankQuestion.deleteMany({ where: { questionBankId: { in: bankIds } } });
        await prisma.questionBank.deleteMany({ where: { id: { in: bankIds } } });
      }
      if (userIds.length) {
        await prisma.refreshToken.deleteMany({ where: { userId: { in: userIds } } });
        await prisma.managementAudit.deleteMany({ where: { actorId: { in: userIds } } });
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    } catch {
      // Ignore test cleanup errors
    }
  });

  // Seed Admin user
  const adminPassHash = await hashPassword('AdminPass123!');
  const adminUser = await prisma.user.create({
    data: {
      name: `Admin Test ${suffix}`,
      email: `admin-${suffix}@college.test`,
      passwordHash: adminPassHash,
      role: 'ADMIN',
      status: 'ACTIVE',
    },
  });
  userIds.push(adminUser.id);

  // Seed Student user
  const studentPassHash = await hashPassword('StudentPass123!');
  const studentUser = await prisma.user.create({
    data: {
      name: `Student Test ${suffix}`,
      email: `student-${suffix}@college.test`,
      passwordHash: studentPassHash,
      role: 'STUDENT',
      status: 'ACTIVE',
    },
  });
  userIds.push(studentUser.id);

  // 1. Admin logs in
  const adminLoginRes = await request(port, 'POST', '/api/v1/auth/login', null, {
    email: `admin-${suffix}@college.test`,
    password: 'AdminPass123!',
  });
  assert.equal(adminLoginRes.status, 200);
  assert.equal(adminLoginRes.body.data.user.role, 'ADMIN');
  const adminToken = adminLoginRes.body.data.accessToken;

  // 2. Admin provisions Faculty A
  const facultyEmailA = `faculty-a-${suffix}@college.test`;
  const facultyPasswordA = 'FacultySecurePass123!';
  const createFacRes = await request(port, 'POST', '/api/v1/admin/users/faculty', adminToken, {
    name: `Dr. Alan Turing ${suffix}`,
    email: facultyEmailA,
    password: facultyPasswordA,
  });
  assert.equal(createFacRes.status, 201);
  assert.equal(createFacRes.body.data.user.role, 'FACULTY');
  assert.equal(createFacRes.body.data.user.status, 'ACTIVE');
  assert.equal(createFacRes.body.data.user.passwordHash, undefined, 'Password hash must never be exposed');
  const facultyIdA = createFacRes.body.data.user.id;
  userIds.push(facultyIdA);

  // 3. Duplicate email rejection
  const dupEmailRes = await request(port, 'POST', '/api/v1/admin/users/faculty', adminToken, {
    name: `Duplicate Faculty ${suffix}`,
    email: facultyEmailA,
    password: 'AnotherPassword123!',
  });
  assert.equal(dupEmailRes.status, 409);

  // 4. Admin provisions Faculty B
  const facultyEmailB = `faculty-b-${suffix}@college.test`;
  const createFacBRes = await request(port, 'POST', '/api/v1/admin/users/faculty', adminToken, {
    name: `Dr. Barbara Liskov ${suffix}`,
    email: facultyEmailB,
    password: 'FacultySecurePass123!',
  });
  assert.equal(createFacBRes.status, 201);
  const facultyIdB = createFacBRes.body.data.user.id;
  userIds.push(facultyIdB);

  // 5. Faculty A signs in through common /api/v1/auth/login
  const facultyLoginRes = await request(port, 'POST', '/api/v1/auth/login', null, {
    email: facultyEmailA,
    password: facultyPasswordA,
  });
  assert.equal(facultyLoginRes.status, 200);
  assert.equal(facultyLoginRes.body.data.user.role, 'FACULTY');
  assert.equal(facultyLoginRes.body.data.user.status, 'ACTIVE');
  const facultyTokenA = facultyLoginRes.body.data.accessToken;

  // 6. Faculty B signs in
  const facultyBLoginRes = await request(port, 'POST', '/api/v1/auth/login', null, {
    email: facultyEmailB,
    password: 'FacultySecurePass123!',
  });
  assert.equal(facultyBLoginRes.status, 200);
  const facultyTokenB = facultyBLoginRes.body.data.accessToken;

  // 7. Faculty cannot access Admin-only APIs
  const facultyAdminCheck = await request(port, 'GET', '/api/v1/admin/access-check', facultyTokenA);
  assert.equal(facultyAdminCheck.status, 403);
  const facultyAdminUsers = await request(port, 'GET', '/api/v1/admin/users', facultyTokenA);
  assert.equal(facultyAdminUsers.status, 403);

  // 8. Faculty can access Faculty routes
  const facultyCheck = await request(port, 'GET', '/api/v1/faculty/access-check', facultyTokenA);
  assert.equal(facultyCheck.status, 200);
  const facultyMe = await request(port, 'GET', '/api/v1/faculty/me', facultyTokenA);
  assert.equal(facultyMe.status, 200);
  assert.equal(facultyMe.body.data.user.id, facultyIdA);

  // 9. Inactive Faculty login rejection
  await prisma.user.update({ where: { id: facultyIdB }, data: { status: 'INACTIVE' } });
  const inactiveLoginRes = await request(port, 'POST', '/api/v1/auth/login', null, {
    email: facultyEmailB,
    password: 'FacultySecurePass123!',
  });
  assert.equal(inactiveLoginRes.status, 403);
  // Re-activate Faculty B for further tests
  await prisma.user.update({ where: { id: facultyIdB }, data: { status: 'ACTIVE' } });

  // 10. Creation Assignment: Admin creates Assessment creation request for Faculty A
  const createAssignRes = await request(port, 'POST', '/api/v1/admin/creation-assignments', adminToken, {
    moduleType: 'ASSESSMENT',
    facultyId: facultyIdA,
    title: `Midterm Algorithms Assessment ${suffix}`,
    description: 'Create an assessment covering sorting and graphs.',
    instructions: 'Include at least 2 questions with clear rubrics.',
    expectedQuestionTypes: ['SINGLE_CHOICE', 'SHORT_ANSWER'],
    deadline: new Date(Date.now() + 7 * 86400000).toISOString(),
  });
  assert.equal(createAssignRes.status, 201);
  const assignmentA = createAssignRes.body.data.assignment;
  assignmentIds.push(assignmentA.id);
  assert.equal(assignmentA.status, 'PENDING');
  assert.equal(assignmentA.facultyId, facultyIdA);

  // 11. Faculty A sees assigned request; Faculty B does NOT see Faculty A's request
  const facultyAListRes = await request(port, 'GET', '/api/v1/faculty/creation-assignments', facultyTokenA);
  assert.equal(facultyAListRes.status, 200);
  assert.ok(facultyAListRes.body.data.items.some((i) => i.id === assignmentA.id));

  const facultyBListRes = await request(port, 'GET', '/api/v1/faculty/creation-assignments', facultyTokenB);
  assert.equal(facultyBListRes.status, 200);
  assert.ok(!facultyBListRes.body.data.items.some((i) => i.id === assignmentA.id));

  // Cross-faculty action rejection: Faculty B cannot accept Faculty A's assignment
  const crossActionRes = await request(port, 'POST', `/api/v1/faculty/creation-assignments/${assignmentA.id}/action`, facultyTokenB, {
    action: 'ACCEPT',
  });
  assert.equal(crossActionRes.status, 404);

  // 12. Faculty A accepts the assignment
  const acceptRes = await request(port, 'POST', `/api/v1/faculty/creation-assignments/${assignmentA.id}/action`, facultyTokenA, {
    action: 'ACCEPT',
    note: 'Accepted, will complete by Friday.',
  });
  assert.equal(acceptRes.status, 200);
  assert.equal(acceptRes.body.data.assignment.status, 'ACCEPTED');

  // 13. Faculty A creates the Assessment linked to assignment
  const createAssessmentRes = await request(port, 'POST', '/api/v1/faculty/assessments', facultyTokenA, {
    assignmentId: assignmentA.id,
    title: `Algorithms Assessment ${suffix}`,
    durationMinutes: 45,
    maxAttempts: 1,
  });
  assert.equal(createAssessmentRes.status, 201);
  const assessment = createAssessmentRes.body.data.assessment;
  assessmentIds.push(assessment.id);

  // 14. Faculty A adds questions to their Assessment
  const addQuestionRes = await request(port, 'POST', `/api/v1/faculty/assessments/${assessment.id}/questions`, facultyTokenA, {
    questionType: 'SINGLE_CHOICE',
    prompt: 'What is the average time complexity of quicksort?',
    marks: 5,
    gradingMode: 'AUTOMATIC',
    options: [
      { text: 'O(n log n)', isCorrect: true },
      { text: 'O(n^2)', isCorrect: false },
      { text: 'O(log n)', isCorrect: false },
      { text: 'O(1)', isCorrect: false },
    ],
  });
  assert.equal(addQuestionRes.status, 201);

  // Faculty B cannot modify Faculty A's assessment
  const crossAssessMod = await request(port, 'POST', `/api/v1/faculty/assessments/${assessment.id}/questions`, facultyTokenB, {
    questionType: 'DESCRIPTIVE',
    prompt: 'Malicious question',
    marks: 5,
    gradingMode: 'MANUAL',
  });
  assert.equal(crossAssessMod.status, 404);

  // 15. Faculty A submits assessment creation assignment for review
  const submitAssignRes = await request(port, 'POST', `/api/v1/faculty/creation-assignments/${assignmentA.id}/action`, facultyTokenA, {
    action: 'SUBMIT',
    note: 'Assessment ready for admin review.',
  });
  assert.equal(submitAssignRes.status, 200);
  assert.equal(submitAssignRes.body.data.assignment.status, 'SUBMITTED');

  // 16. Admin reviews and approves the assignment
  const approveAssignRes = await request(port, 'POST', `/api/v1/admin/creation-assignments/${assignmentA.id}/action`, adminToken, {
    action: 'APPROVE',
    note: 'Great questions, approved!',
  });
  assert.equal(approveAssignRes.status, 200);
  assert.equal(approveAssignRes.body.data.assignment.status, 'APPROVED');

  // 17. Coding Contest Module: Admin assigns Coding Contest creation to Faculty A
  const createContestAssignRes = await request(port, 'POST', '/api/v1/admin/creation-assignments', adminToken, {
    moduleType: 'CODING_CONTEST',
    facultyId: facultyIdA,
    title: `Competitive Coding Challenge ${suffix}`,
    description: 'Design 2 algorithmic coding problems.',
  });
  assert.equal(createContestAssignRes.status, 201);
  const contestAssignment = createContestAssignRes.body.data.assignment;
  assignmentIds.push(contestAssignment.id);

  // Faculty A accepts contest assignment
  await request(port, 'POST', `/api/v1/faculty/creation-assignments/${contestAssignment.id}/action`, facultyTokenA, {
    action: 'ACCEPT',
  });

  // Faculty A creates the Coding Contest
  const createContestRes = await request(port, 'POST', '/api/v1/faculty/coding-contests', facultyTokenA, {
    assignmentId: contestAssignment.id,
    title: `Spring Hackathon Contest ${suffix}`,
    durationMinutes: 120,
    allowedLanguages: ['javascript', 'python', 'cpp'],
    instructions: 'Submit working solutions passing all hidden test cases.',
  });
  assert.equal(createContestRes.status, 201);
  const contest = createContestRes.body.data.contest;
  contestIds.push(contest.id);
  assert.equal(contest.status, 'DRAFT');

  // Faculty A adds a Problem with test cases
  const addProblemRes = await request(port, 'POST', `/api/v1/faculty/coding-contests/${contest.id}/problems`, facultyTokenA, {
    title: 'Two Sum Problem',
    statement: 'Given an array of integers and a target, return indices of the two numbers that add up to target.',
    difficulty: 'EASY',
    marks: 20,
    languages: ['javascript', 'python', 'cpp'],
    testCases: [
      { input: '[2,7,11,15]\n9', expectedOutput: '[0,1]', isSample: true, weight: 5 },
      { input: '[3,2,4]\n6', expectedOutput: '[1,2]', isSample: false, weight: 15 },
    ],
  });
  assert.equal(addProblemRes.status, 201);
  const problem = addProblemRes.body.data.problem;
  assert.equal(problem.testCases.length, 2);

  // Faculty A submits contest for Admin review
  const submitContestRes = await request(port, 'POST', `/api/v1/faculty/coding-contests/${contest.id}/submit-review`, facultyTokenA);
  assert.equal(submitContestRes.status, 200);
  assert.equal(submitContestRes.body.data.contest.status, 'UNDER_REVIEW');

  // Admin approves the contest
  const approveContestRes = await request(port, 'POST', `/api/v1/admin/coding-contests/${contest.id}/review`, adminToken, {
    action: 'APPROVE',
    reviewNote: 'Problems meet hackathon quality standards.',
  });
  assert.equal(approveContestRes.status, 200);
  assert.equal(approveContestRes.body.data.contest.status, 'APPROVED');

  // Admin publishes the contest
  const publishContestRes = await request(port, 'PATCH', `/api/v1/admin/coding-contests/${contest.id}/status`, adminToken, {
    status: 'PUBLISHED',
  });
  assert.equal(publishContestRes.status, 200);
  assert.equal(publishContestRes.body.data.contest.status, 'PUBLISHED');

  // Faculty cannot publish or release results
  const facultyPublishAttempt = await request(port, 'PATCH', `/api/v1/faculty/coding-contests/${contest.id}/status`, facultyTokenA, {
    status: 'PUBLISHED',
  });
  assert.equal(facultyPublishAttempt.status, 404); // Not mounted or unauthorized

  // 18. Smart Question Bank: Faculty A creates a Question Bank
  const createBankRes = await request(port, 'POST', '/api/v1/faculty/question-banks', facultyTokenA, {
    name: `Faculty A Algorithm Bank ${suffix}`,
    visibility: 'PRIVATE',
  });
  assert.equal(createBankRes.status, 201);
  const bank = createBankRes.body.data.questionBank;
  bankIds.push(bank.id);

  // Save imported questions directly into the bank
  const saveImportRes = await request(port, 'POST', `/api/v1/faculty/question-banks/${bank.id}/import-save`, facultyTokenA, {
    questions: [
      {
        prompt: `What is the worst-case time complexity of binary search? ${suffix}`,
        questionType: 'SINGLE_CHOICE',
        defaultMarks: 2,
        negativeMarks: 0,
        gradingMode: 'AUTOMATIC',
        options: [
          { text: 'O(log n)', isCorrect: true },
          { text: 'O(n)', isCorrect: false },
          { text: 'O(n log n)', isCorrect: false },
          { text: 'O(1)', isCorrect: false },
        ],
      },
      {
        prompt: `Binary search trees are always balanced. ${suffix}`,
        questionType: 'TRUE_FALSE',
        defaultMarks: 1,
        negativeMarks: 0,
        gradingMode: 'AUTOMATIC',
        options: [
          { text: 'True', isCorrect: false },
          { text: 'False', isCorrect: true },
        ],
      },
    ],
  });
  assert.equal(saveImportRes.status, 201);
  assert.equal(saveImportRes.body.data.savedCount, 2);

  // Faculty B cannot modify Faculty A's private question bank
  const crossBankMod = await request(port, 'POST', `/api/v1/faculty/question-banks/${bank.id}/import-save`, facultyTokenB, {
    questions: [
      {
        prompt: 'Intruder question',
        questionType: 'TRUE_FALSE',
        defaultMarks: 1,
        gradingMode: 'AUTOMATIC',
        options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }],
      },
    ],
  });
  assert.equal(crossBankMod.status, 404);

  // 19. Evaluator Separation: Faculty A is NOT automatically an evaluator for unrelated evaluations
  const unauthorizedEvalRes = await request(port, 'GET', `/api/v1/faculty/evaluations/assessments/${assessment.id}`, facultyTokenA);
  assert.equal(unauthorizedEvalRes.status, 403, 'Creation does not grant evaluator permissions without EventFacultyAssignment');
});
