const { z } = require('zod');

const assessmentIdSchema = z.string().uuid('Invalid assessment ID.');
const attemptIdSchema = z.string().uuid('Invalid attempt ID.');
const assessmentQuestionIdSchema = z.string().uuid('Invalid assessment question ID.');

const saveAnswerSchema = z.object({
  expectedRevision: z.number().int().min(0),
  answerText: z.string().max(20000, 'Answer text is too long.').nullable().optional(),
  selectedOptionIds: z.array(z.string().uuid('Invalid option ID.')).max(20).optional(),
}).strict().superRefine((value, context) => {
  if (value.answerText === undefined && value.selectedOptionIds === undefined) {
    context.addIssue({
      code: 'custom',
      path: ['answerText'],
      message: 'Provide an answer or an empty selection to clear the response.',
    });
  }
  if (
    value.selectedOptionIds
    && new Set(value.selectedOptionIds).size !== value.selectedOptionIds.length
  ) {
    context.addIssue({
      code: 'custom',
      path: ['selectedOptionIds'],
      message: 'An option cannot be selected more than once.',
    });
  }
});

module.exports = {
  assessmentIdSchema,
  assessmentQuestionIdSchema,
  attemptIdSchema,
  saveAnswerSchema,
};
