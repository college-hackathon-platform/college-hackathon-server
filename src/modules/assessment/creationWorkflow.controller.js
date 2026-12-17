const creationWorkflowService = require('./creationWorkflow.service');
const { asyncController } = require('./assessment.http');

const list = asyncController(async (req) => {
  const { items, pagination } = await creationWorkflowService.list(req.user, req.query);
  return {
    statusCode: 200,
    message: 'Creation assignments retrieved successfully.',
    data: { items, pagination },
  };
});

const getById = asyncController(async (req) => {
  const assignment = await creationWorkflowService.getById(req.user, req.params.assignmentId);
  return {
    statusCode: 200,
    message: 'Creation assignment retrieved successfully.',
    data: { assignment },
  };
});

const create = asyncController(async (req) => {
  const assignment = await creationWorkflowService.create(req.user, req.body);
  return {
    statusCode: 201,
    message: 'Creation assignment created successfully.',
    data: { assignment },
  };
});

const action = asyncController(async (req) => {
  const assignment = await creationWorkflowService.action(req.user, req.params.assignmentId, req.body);
  return {
    statusCode: 200,
    message: `Assignment action "${req.body.action}" completed successfully.`,
    data: { assignment },
  };
});

module.exports = {
  list,
  getById,
  create,
  action,
};
