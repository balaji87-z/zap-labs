// Hardware AI service abstraction.
// Phase 1: stub that returns structured proposals from templates.
// Future: replace `propose()` with real LLM call + schema validation.

/**
 * Generate a structured hardware proposal from a user prompt.
 * Stub implementation — returns a placeholder proposal.
 *
 * @param {string} prompt - User's natural-language description
 * @param {object} context - Current project state (components, nets, etc.)
 * @returns {object} Structured proposal matching the AI proposal schema
 */
async function propose(prompt, context = {}) {
  // TODO: Replace with real LLM call + schema validation.
  // The LLM should return a JSON object matching this shape:
  // {
  //   project_requirements: {},
  //   components: [{ type, name, partNumber, properties }],
  //   connections: [{ from: {componentId, pinId}, to: {componentId, pinId} }],
  //   power_domains: [],
  //   firmware_targets: [],
  //   simulation_scenarios: [],
  //   pcb_constraints: [],
  //   assumptions: [],
  //   warnings: [],
  //   unresolved_questions: []
  // }

  return {
    project_requirements: {
      prompt: prompt || '',
      targetPlatform: context.targetPlatform || 'esp32',
    },
    components: [],
    connections: [],
    power_domains: [],
    firmware_targets: [],
    simulation_scenarios: [],
    pcb_constraints: [],
    assumptions: ['AI service not yet configured — this is a stub proposal'],
    warnings: [],
    unresolved_questions: [],
  };
}

/**
 * Validate a proposal against the structured schema.
 * Returns { valid: true } or { valid: false, errors: [...] }
 *
 * @param {object} proposal - The proposal to validate
 * @returns {object} Validation result
 */
function validateProposal(proposal) {
  const errors = [];
  if (!proposal || typeof proposal !== 'object') {
    return { valid: false, errors: ['Proposal must be an object'] };
  }
  const requiredKeys = [
    'project_requirements', 'components', 'connections',
    'power_domains', 'firmware_targets', 'simulation_scenarios',
    'pcb_constraints', 'assumptions', 'warnings', 'unresolved_questions',
  ];
  for (const key of requiredKeys) {
    if (!(key in proposal)) {
      errors.push(`Missing required key: ${key}`);
    }
  }
  if (!Array.isArray(proposal.components)) errors.push('components must be an array');
  if (!Array.isArray(proposal.connections)) errors.push('connections must be an array');
  return { valid: errors.length === 0, errors };
}

module.exports = { propose, validateProposal };
