const { randomUUID } = require('crypto');
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');
const xlsx = require('xlsx');
const prisma = require('../../config/database');
const { httpError } = require('./assessment.access');
const {
  validateQuestionDefinition,
  defaultShortAnswerMatchMode,
} = require('./question.validation');
const { audit } = require('./creationWorkflow.service');

function normalizeActor(actorInput) {
  if (typeof actorInput === 'string') return { id: actorInput, role: 'FACULTY' };
  return actorInput || { id: null, role: null };
}

function parseSpreadsheet(buffer) {
  const workbook = xlsx.read(buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return [];
  const worksheet = workbook.Sheets[sheetName];
  const rows = xlsx.utils.sheet_to_json(worksheet, { defval: '' });

  const questions = [];
  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx];
    const normalized = {};
    for (const [key, val] of Object.entries(row)) {
      normalized[key.trim().toLowerCase().replace(/[\s_-]+/g, '')] = String(val).trim();
    }

    const prompt = normalized.prompt || normalized.question || normalized.questiontext || normalized.title;
    if (!prompt) continue;

    let rawType = (normalized.type || normalized.questiontype || '').toUpperCase();
    let questionType = 'SINGLE_CHOICE';
    if (['MULTIPLE_CHOICE', 'MULTI_CHOICE', 'MCQ_MULTIPLE'].includes(rawType)) questionType = 'MULTIPLE_CHOICE';
    else if (['TRUE_FALSE', 'TRUEFALSE', 'TF'].includes(rawType)) questionType = 'TRUE_FALSE';
    else if (['SHORT_ANSWER', 'SHORTANSWER', 'SA'].includes(rawType)) questionType = 'SHORT_ANSWER';
    else if (['DESCRIPTIVE', 'ESSAY', 'LONG_ANSWER'].includes(rawType)) questionType = 'DESCRIPTIVE';
    else if (['CODING', 'PROGRAMMING'].includes(rawType)) questionType = 'CODING';

    const defaultMarks = Math.max(Number(normalized.marks || normalized.defaultmarks || normalized.points || 1), 0.5);
    const negativeMarks = Math.max(Number(normalized.negativemarks || normalized.penalty || 0), 0);
    const rubric = normalized.rubric || normalized.explanation || normalized.solution || '';

    let gradingMode = 'AUTOMATIC';
    if (questionType === 'DESCRIPTIVE') gradingMode = 'MANUAL';
    if (questionType === 'CODING') gradingMode = 'CODING';
    if (questionType === 'SHORT_ANSWER') {
      gradingMode = (normalized.gradingmode || '').toUpperCase() === 'MANUAL' ? 'MANUAL' : 'AUTOMATIC';
    }

    const answerStr = normalized.answer || normalized.correctanswer || normalized.correctoption || normalized.correct || '';
    const options = [];

    if (questionType === 'TRUE_FALSE') {
      const isTrue = /^(true|t|1|yes)$/i.test(answerStr);
      options.push({ text: 'True', isCorrect: isTrue });
      options.push({ text: 'False', isCorrect: !isTrue });
    } else if (['SINGLE_CHOICE', 'MULTIPLE_CHOICE'].includes(questionType)) {
      const candidateKeys = Object.keys(normalized).filter((k) => /^(option[a-z0-9]|opt[a-z0-9]|[a-d])$/.test(k));
      candidateKeys.sort();

      const correctSet = new Set(
        answerStr.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
      );

      candidateKeys.forEach((key, optIdx) => {
        const text = normalized[key];
        if (!text) return;
        const letter = String.fromCharCode(97 + optIdx); // a, b, c...
        const number = String(optIdx + 1);
        const isCorrect = correctSet.has(letter) ||
          correctSet.has(number) ||
          correctSet.has(key.toLowerCase()) ||
          correctSet.has(text.toLowerCase());
        options.push({ text, isCorrect });
      });

      // If no options were found via columns, try comma-separated options column
      if (options.length === 0 && normalized.options) {
        normalized.options.split(/\n|\|/).forEach((optText, optIdx) => {
          const trimmed = optText.trim();
          if (!trimmed) return;
          const letter = String.fromCharCode(97 + optIdx);
          const isCorrect = correctSet.has(letter) || correctSet.has(String(optIdx + 1)) || correctSet.has(trimmed.toLowerCase());
          options.push({ text: trimmed, isCorrect });
        });
      }
    } else if (questionType === 'SHORT_ANSWER' && gradingMode === 'AUTOMATIC') {
      const acceptedAnswers = answerStr.split(/[,|;]+/).map((s) => s.trim()).filter(Boolean);
      if (acceptedAnswers.length > 0) {
        acceptedAnswers.forEach((ans) => options.push({ text: ans, isCorrect: true }));
      } else {
        options.push({ text: 'Sample Answer', isCorrect: true });
      }
    }

    const shortAnswerMatchMode = questionType === 'SHORT_ANSWER' && gradingMode === 'AUTOMATIC'
      ? (['EXACT', 'CASE_INSENSITIVE', 'NORMALIZED'].includes((normalized.matchmode || '').toUpperCase())
        ? normalized.matchmode.toUpperCase()
        : 'EXACT')
      : null;

    questions.push({
      id: randomUUID(),
      prompt,
      questionType,
      defaultMarks,
      negativeMarks,
      gradingMode,
      shortAnswerMatchMode,
      rubric,
      options,
    });
  }

  return questions;
}

function parseTextContent(rawText) {
  const questions = [];
  const text = rawText.replace(/\r\n/g, '\n');

  // Split into question blocks: match lines starting with "1.", "Q1:", "Question 1:", etc.
  const questionBlocks = text.split(/(?=(?:^|\n)\s*(?:Q\s*\d+[:.]|Question\s*\d+[:.]|\d+[\).]))/i).filter((b) => b.trim().length > 10);

  for (const block of questionBlocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    const firstLine = lines[0].replace(/^(?:Q\s*\d+[:.]|Question\s*\d+[:.]|\d+[\).])\s*/i, '').trim();
    if (!firstLine) continue;

    let prompt = firstLine;
    let answerStr = '';
    let explanation = '';
    let marks = 1;
    let rawType = '';
    const rawOptions = [];

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      const optMatch = line.match(/^([A-D]|[1-4])[\).]\s*(.+)$/i);
      const ansMatch = line.match(/^(?:Answer|Ans|Correct(?:\s*Answer)?)\s*[:=]\s*(.+)$/i);
      const expMatch = line.match(/^(?:Explanation|Rubric|Note)\s*[:=]\s*(.+)$/i);
      const marksMatch = line.match(/^(?:Marks|Points)\s*[:=]\s*(\d+(?:\.\d+)?)$/i);
      const typeMatch = line.match(/^(?:Type|Question\s*Type)\s*[:=]\s*(.+)$/i);

      if (ansMatch) {
        answerStr = ansMatch[1].trim();
      } else if (expMatch) {
        explanation = expMatch[1].trim();
      } else if (marksMatch) {
        marks = parseFloat(marksMatch[1]) || 1;
      } else if (typeMatch) {
        rawType = typeMatch[1].trim().toUpperCase();
      } else if (optMatch) {
        rawOptions.push({
          key: optMatch[1].toUpperCase(),
          text: optMatch[2].trim(),
        });
      } else if (rawOptions.length === 0 && !answerStr) {
        // Additional question prompt lines
        prompt += ` ${line}`;
      }
    }

    let questionType = 'SINGLE_CHOICE';
    if (rawType.includes('MULTIPLE') || rawType.includes('MCQ_MULTIPLE')) questionType = 'MULTIPLE_CHOICE';
    else if (rawType.includes('TRUE') || rawType.includes('TF') || /^(true|false)$/i.test(answerStr)) questionType = 'TRUE_FALSE';
    else if (rawType.includes('SHORT') || (!rawOptions.length && answerStr && answerStr.length < 50)) questionType = 'SHORT_ANSWER';
    else if (rawType.includes('DESCRIPTIVE') || (!rawOptions.length && !answerStr)) questionType = 'DESCRIPTIVE';
    else if (rawType.includes('CODING')) questionType = 'CODING';

    const options = [];
    if (questionType === 'TRUE_FALSE') {
      const isTrue = /^(true|t|1)$/i.test(answerStr);
      options.push({ text: 'True', isCorrect: isTrue });
      options.push({ text: 'False', isCorrect: !isTrue });
    } else if (['SINGLE_CHOICE', 'MULTIPLE_CHOICE'].includes(questionType)) {
      if (rawOptions.length >= 2) {
        const correctKeys = new Set(answerStr.split(/[,;\s]+/).map((k) => k.trim().toUpperCase()));
        rawOptions.forEach((opt, idx) => {
          const isCorrect = correctKeys.has(opt.key) ||
            correctKeys.has(String(idx + 1)) ||
            correctKeys.has(opt.text.toUpperCase());
          options.push({ text: opt.text, isCorrect });
        });
      }
    } else if (questionType === 'SHORT_ANSWER') {
      if (answerStr) {
        options.push({ text: answerStr, isCorrect: true });
      }
    }

    let gradingMode = 'AUTOMATIC';
    if (questionType === 'DESCRIPTIVE') gradingMode = 'MANUAL';
    if (questionType === 'CODING') gradingMode = 'CODING';

    // If SINGLE_CHOICE or TRUE_FALSE has no correct answer flagged, mark first option or prompt user in preview
    if (options.length > 0 && !options.some((o) => o.isCorrect)) {
      options[0].isCorrect = true;
    }

    questions.push({
      id: randomUUID(),
      prompt,
      questionType,
      defaultMarks: Math.max(marks, 0.5),
      negativeMarks: 0,
      gradingMode,
      shortAnswerMatchMode: questionType === 'SHORT_ANSWER' && gradingMode === 'AUTOMATIC' ? 'EXACT' : null,
      rubric: explanation,
      options,
    });
  }

  return questions;
}

async function extractQuestionsFromDocument(file) {
  const { originalname, buffer, mimetype } = file;
  const ext = (originalname.split('.').pop() || '').toLowerCase();

  let extractedText = '';
  let isScannedPdf = false;
  let parsedQuestions = [];

  if (['csv', 'xlsx', 'xls'].includes(ext) || mimetype.includes('spreadsheet') || mimetype.includes('csv')) {
    parsedQuestions = parseSpreadsheet(buffer);
  } else if (ext === 'pdf' || mimetype.includes('pdf')) {
    try {
      if (pdfParse.PDFParse) {
        const parser = new pdfParse.PDFParse({ data: buffer });
        try {
          const res = await parser.getText();
          extractedText = res.text || '';
        } finally {
          await parser.destroy();
        }
      } else if (typeof pdfParse === 'function') {
        const pdfResult = await pdfParse(buffer);
        extractedText = pdfResult.text || '';
      }
    } catch {
      isScannedPdf = true;
    }

    if (extractedText.trim().length < 20) {
      isScannedPdf = true;
    } else {
      parsedQuestions = parseTextContent(extractedText);
    }
  } else if (ext === 'docx' || mimetype.includes('wordprocessingml')) {
    const docxResult = await mammoth.extractRawText({ buffer });
    extractedText = docxResult.value || '';
    parsedQuestions = parseTextContent(extractedText);
  } else if (['txt', 'text'].includes(ext) || mimetype.includes('text/plain')) {
    extractedText = buffer.toString('utf8');
    parsedQuestions = parseTextContent(extractedText);
  } else {
    throw httpError(422, `Unsupported file format ".${ext}". Supported formats: PDF, DOCX, XLSX, XLS, CSV, TXT.`);
  }

  // Deduplicate questions by normalized prompt
  const seenPrompts = new Set();
  const dedupedQuestions = [];
  let duplicatesRemoved = 0;

  for (const q of parsedQuestions) {
    const norm = q.prompt.trim().toLowerCase();
    if (seenPrompts.has(norm)) {
      duplicatesRemoved += 1;
      continue;
    }
    seenPrompts.add(norm);

    // Run structural validation to give feedback in preview
    const issues = validateQuestionDefinition(q, { allowMissingShortAnswerMatchMode: true });
    dedupedQuestions.push({
      ...q,
      isValid: issues.length === 0,
      validationIssues: issues.map((i) => i.message),
    });
  }

  return {
    sourceFileName: originalname,
    fileType: ext.toUpperCase(),
    isScannedPdf,
    aiGenerationAvailable: false,
    aiNote: 'No external AI provider is configured in environment. Questions have been extracted and structured using document rule parsing.',
    totalExtracted: dedupedQuestions.length,
    duplicatesRemoved,
    snippet: extractedText.slice(0, 300),
    questions: dedupedQuestions,
  };
}

async function saveImportedQuestions(actorInput, questionBankId, questions) {
  const actor = normalizeActor(actorInput);
  if (!Array.isArray(questions) || questions.length === 0) {
    throw httpError(422, 'Provide at least one question to save.');
  }

  return prisma.$transaction(async (tx) => {
    const bank = await tx.questionBank.findFirst({
      where: {
        id: questionBankId,
        ...(actor.role === 'ADMIN' ? {} : { ownerId: actor.id }),
      },
    });

    if (!bank) {
      throw httpError(404, 'Question bank not found or you do not have permission to modify it.');
    }

    const saved = [];
    for (const q of questions) {
      const shortAnswerMatchMode = defaultShortAnswerMatchMode(q);
      const validatedQuestion = {
        ...q,
        shortAnswerMatchMode,
      };

      const issues = validateQuestionDefinition(validatedQuestion);
      if (issues.length > 0) {
        throw httpError(422, `Question validation failed for "${q.prompt.slice(0, 30)}...": ${issues[0].message}`);
      }

      const created = await tx.questionBankQuestion.create({
        data: {
          questionBankId,
          questionType: q.questionType,
          prompt: q.prompt,
          defaultMarks: q.defaultMarks,
          negativeMarks: q.negativeMarks || 0,
          gradingMode: q.gradingMode,
          shortAnswerMatchMode,
          rubric: q.rubric || '',
          options: {
            create: (q.options || []).map((opt, idx) => ({
              position: idx + 1,
              text: opt.text,
              isCorrect: Boolean(opt.isCorrect),
            })),
          },
        },
        include: {
          options: { orderBy: { position: 'asc' } },
        },
      });

      saved.push(created);
    }

    await audit(tx, actor, 'QUESTION_BANK', questionBankId, 'IMPORT_QUESTIONS', {
      count: saved.length,
    });

    return {
      success: true,
      savedCount: saved.length,
      questions: saved,
    };
  }, { isolationLevel: 'Serializable' });
}

module.exports = {
  extractQuestionsFromDocument,
  saveImportedQuestions,
};
