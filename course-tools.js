function tool(name, description, properties) {
  return {
    type: 'function',
    function: {
      name, description,
      parameters: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
    },
  };
}

export const courseTools = [
  tool('read_source', 'Read a course material by its exact source ID.', { sourceId: { type: 'string' } }),
  tool('course_search', 'Find passages in accessible course materials. Use concise keywords.', { query: { type: 'string' } }),
  tool('calculator', 'Apply one arithmetic operation to two numbers.', {
    operation: { type: 'string', enum: ['add', 'subtract', 'multiply', 'divide'] },
    left: { type: 'number' },
    right: { type: 'number' },
  }),
];

export function calculate({ left, right, operation }) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return undefined;
  switch (operation) {
    case 'add': return left + right;
    case 'subtract': return left - right;
    case 'multiply': return left * right;
    case 'divide': return left / right;
    default: return undefined;
  }
}
