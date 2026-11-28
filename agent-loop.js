const maxSteps = 5;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function argumentsFor(call) {
  try {
    const args = JSON.parse(call.function.arguments);
    if (args && typeof args === 'object' && !Array.isArray(args)) return args;
  } catch {
    // The model gets a tool result for malformed input and can correct it.
  }
  return null;
}

export async function runAgent({ model, instruction, history, question, tools, checkScope, charge, dispatch, clientSignal }) {
  const prefix = [{ role: 'system', content: instruction }, ...history];
  const messages = [...prefix, { role: 'user', content: question }];
  const trace = [];
  const passages = [];
  const seenCalls = new Set();
  const deadline = AbortSignal.timeout(60_000);
  const signal = clientSignal ? AbortSignal.any([clientSignal, deadline]) : deadline;

  for (let step = 1; step <= maxSteps; step++) {
    if (signal.aborted) throw new HttpError(499, 'The assistant request was interrupted.');
    checkScope();
    charge(passages);
    let result;
    try {
      result = await model.complete({ messages: [...messages], tools, signal });
    } catch {
      if (clientSignal?.aborted) throw new HttpError(499, 'The assistant request was cancelled.');
      throw new HttpError(502, 'The university model could not complete the request.');
    }
    if (signal.aborted) throw new HttpError(499, 'The assistant request was interrupted.');
    checkScope();
    const { message, tokens } = result;
    messages.push(message);
    trace.push({ kind: 'model', step, ...(Number.isSafeInteger(tokens) && { tokens }) });
    const calls = message.tool_calls ?? [];
    if (!calls.length) {
      return { answer: message.content.trim(), passages, trace, messages: messages.slice(prefix.length) };
    }
    if (step === maxSteps) break;

    for (const call of calls) {
      checkScope();
      const name = call.function.name;
      const args = argumentsFor(call);
      const signature = JSON.stringify([name, args && Object.entries(args).sort()]);
      let output;
      if (!args) {
        output = { status: 'denied', message: 'Expected a JSON object of tool arguments.' };
      } else if (seenCalls.has(signature)) {
        output = { status: 'denied', message: 'This tool call has already been answered. Use its existing result.' };
      } else {
        seenCalls.add(signature);
        output = dispatch(name, args);
      }
      passages.push(...(output.passages ?? []));
      trace.push({ kind: 'tool', step, name, status: output.status, ...(output.message && { message: output.message }) });
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(output) });
    }
  }
  throw new HttpError(502, 'The assistant reached its tool step limit before completing the answer.');
}
