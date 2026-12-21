const assert = require('node:assert/strict');
const test = require('node:test');
const xlsx = require('xlsx');
const { extractQuestionsFromDocument } = require('./smartQuestionBank.service');

test('Smart Question Bank Document Parsers', async (t) => {
  await t.test('CSV / Spreadsheet format parsing', async () => {
    const rows = [
      {
        Prompt: 'What is the capital of France?',
        Type: 'SINGLE_CHOICE',
        OptionA: 'Paris',
        OptionB: 'London',
        OptionC: 'Berlin',
        OptionD: 'Rome',
        Answer: 'A',
        Marks: 2,
        Explanation: 'Paris is the capital of France.',
      },
      {
        Prompt: 'JavaScript is a compiled language.',
        Type: 'TRUE_FALSE',
        Answer: 'False',
        Marks: 1,
      },
      {
        Prompt: 'What is HTTP?',
        Type: 'SHORT_ANSWER',
        Answer: 'HyperText Transfer Protocol',
        Marks: 3,
      },
    ];

    const ws = xlsx.utils.json_to_sheet(rows);
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, 'Questions');
    const buffer = xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });

    const result = await extractQuestionsFromDocument({
      originalname: 'sample_quiz.xlsx',
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer,
    });

    assert.equal(result.totalExtracted, 3);
    assert.equal(result.fileType, 'XLSX');
    assert.equal(result.aiGenerationAvailable, false);
    assert.ok(result.questions[0].prompt.includes('capital of France'));
    assert.equal(result.questions[0].questionType, 'SINGLE_CHOICE');
    assert.equal(result.questions[0].options.find((o) => o.text === 'Paris')?.isCorrect, true);
    assert.equal(result.questions[1].questionType, 'TRUE_FALSE');
    assert.equal(result.questions[1].options.find((o) => o.text === 'False')?.isCorrect, true);
    assert.equal(result.questions[2].questionType, 'SHORT_ANSWER');
  });

  await t.test('Text format parsing', async () => {
    const textContent = `
1. What is the complexity of binary search?
A) O(1)
B) O(log n)
C) O(n)
D) O(n log n)
Answer: B
Marks: 2
Explanation: Divide and conquer algorithm.

2. A graph can contain cycles.
Type: TRUE_FALSE
Answer: True
Marks: 1

3. Describe Dijkstra algorithm.
Type: DESCRIPTIVE
Marks: 5
Explanation: Shortest path algorithm on non-negative weighted graphs.
`;

    const result = await extractQuestionsFromDocument({
      originalname: 'quiz.txt',
      mimetype: 'text/plain',
      buffer: Buffer.from(textContent, 'utf8'),
    });

    assert.equal(result.totalExtracted, 3);
    assert.equal(result.fileType, 'TXT');
    assert.equal(result.questions[0].questionType, 'SINGLE_CHOICE');
    assert.equal(result.questions[0].options.find((o) => o.text === 'O(log n)')?.isCorrect, true);
    assert.equal(result.questions[1].questionType, 'TRUE_FALSE');
    assert.equal(result.questions[1].options.find((o) => o.text === 'True')?.isCorrect, true);
    assert.equal(result.questions[2].questionType, 'DESCRIPTIVE');
  });

  await t.test('Scanned / Empty PDF detection', async () => {
    const result = await extractQuestionsFromDocument({
      originalname: 'empty.pdf',
      mimetype: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n%EOF', 'utf8'),
    });

    assert.equal(result.isScannedPdf, true);
    assert.equal(result.totalExtracted, 0);
  });

  await t.test('Unsupported format rejection', async () => {
    await assert.rejects(
      async () => {
        await extractQuestionsFromDocument({
          originalname: 'malicious.exe',
          mimetype: 'application/octet-stream',
          buffer: Buffer.from('4D5A', 'hex'),
        });
      },
      { statusCode: 422 },
    );
  });
});
