const {
  bankQuestionIdSchema,
  createOptionSchema,
  createQuestionBankQuestionSchema,
  createQuestionBankSchema,
  listBankQuestionsSchema,
  listQuestionBanksSchema,
  optionIdSchema,
  questionBankIdSchema,
  updateOptionSchema,
  updateQuestionBankQuestionSchema,
  updateQuestionBankSchema,
} = require('./question.validation');
const {
  serializeBankOption,
  serializeBankQuestionForAdmin,
  serializeQuestionBank,
} = require('./assessment.serializers');
const questionBankService = require('./questionBank.service');
const smartQuestionBankService = require('./smartQuestionBank.service');
const { asyncController } = require('./assessment.http');
const { httpError } = require('./assessment.access');

const createBank = asyncController(async (req) => {
  const payload = createQuestionBankSchema.parse(req.body);
  const bank = await questionBankService.createQuestionBank(req.user, payload);
  return {
    statusCode: 201,
    message: 'Question bank created successfully.',
    data: { questionBank: serializeQuestionBank(bank) },
  };
});

const listBanks = asyncController(async (req) => {
  const filters = listQuestionBanksSchema.parse(req.query);
  const result = await questionBankService.listQuestionBanks(req.user, filters);
  return {
    statusCode: 200,
    message: 'Question banks retrieved successfully.',
    data: { ...result, items: result.items.map(serializeQuestionBank) },
  };
});

const getBank = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const bank = await questionBankService.getQuestionBank(req.user, bankId);
  return {
    statusCode: 200,
    message: 'Question bank retrieved successfully.',
    data: { questionBank: serializeQuestionBank(bank) },
  };
});

const updateBank = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const payload = updateQuestionBankSchema.parse(req.body);
  const bank = await questionBankService.updateQuestionBank(req.user, bankId, payload);
  return {
    statusCode: 200,
    message: 'Question bank updated successfully.',
    data: { questionBank: serializeQuestionBank(bank) },
  };
});

const listQuestions = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const filters = listBankQuestionsSchema.parse(req.query);
  const result = await questionBankService.listBankQuestions(req.user, bankId, filters);
  return {
    statusCode: 200,
    message: 'Question bank questions retrieved successfully.',
    data: { ...result, items: result.items.map(serializeBankQuestionForAdmin) },
  };
});

const createQuestion = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const payload = createQuestionBankQuestionSchema.parse(req.body);
  const question = await questionBankService.createBankQuestion(req.user, bankId, payload);
  return {
    statusCode: 201,
    message: 'Question added to question bank successfully.',
    data: { question: serializeBankQuestionForAdmin(question) },
  };
});

const updateQuestion = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const questionId = bankQuestionIdSchema.parse(req.params.questionId);
  const payload = updateQuestionBankQuestionSchema.parse(req.body);
  const question = await questionBankService.updateBankQuestion(req.user, bankId, questionId, payload);
  return {
    statusCode: 200,
    message: 'Question bank question updated successfully.',
    data: { question: serializeBankQuestionForAdmin(question) },
  };
});

const removeQuestion = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const questionId = bankQuestionIdSchema.parse(req.params.questionId);
  const result = await questionBankService.deleteBankQuestion(req.user, bankId, questionId);
  return { statusCode: 200, message: 'Question deleted successfully.', data: result };
});

const addOption = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const questionId = bankQuestionIdSchema.parse(req.params.questionId);
  const payload = createOptionSchema.parse(req.body);
  const option = await questionBankService.createBankOption(req.user, bankId, questionId, payload);
  return {
    statusCode: 201,
    message: 'Question option added successfully.',
    data: { option: serializeBankOption(option) },
  };
});

const updateOption = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const questionId = bankQuestionIdSchema.parse(req.params.questionId);
  const optionId = optionIdSchema.parse(req.params.optionId);
  const payload = updateOptionSchema.parse(req.body);
  const option = await questionBankService.updateBankOption(
    req.user,
    bankId,
    questionId,
    optionId,
    payload,
  );
  return {
    statusCode: 200,
    message: 'Question option updated successfully.',
    data: { option: serializeBankOption(option) },
  };
});

const removeOption = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const questionId = bankQuestionIdSchema.parse(req.params.questionId);
  const optionId = optionIdSchema.parse(req.params.optionId);
  const result = await questionBankService.deleteBankOption(req.user, bankId, questionId, optionId);
  return { statusCode: 200, message: 'Question option removed successfully.', data: result };
});

const previewDocumentImport = asyncController(async (req) => {
  if (!req.file) throw httpError(400, 'Upload a valid document file (PDF, DOCX, XLSX, XLS, CSV, TXT).');
  const result = await smartQuestionBankService.extractQuestionsFromDocument(req.file);
  return {
    statusCode: 200,
    message: 'Document parsed successfully.',
    data: result,
  };
});

const saveImportedQuestions = asyncController(async (req) => {
  const bankId = questionBankIdSchema.parse(req.params.bankId);
  const { questions } = req.body;
  if (!Array.isArray(questions) || questions.length === 0) {
    throw httpError(422, 'Provide an array of questions to save.');
  }
  const result = await smartQuestionBankService.saveImportedQuestions(req.user, bankId, questions);
  return {
    statusCode: 201,
    message: 'Imported questions saved successfully.',
    data: result,
  };
});

module.exports = {
  addOption,
  createBank,
  createQuestion,
  getBank,
  listBanks,
  listQuestions,
  previewDocumentImport,
  removeOption,
  removeQuestion,
  saveImportedQuestions,
  updateBank,
  updateOption,
  updateQuestion,
};
