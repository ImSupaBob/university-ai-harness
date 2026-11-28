export const modelName = 'deepseek-v4.1-flash';
export const telitEndpoint = 'https://api.telit-hackathon2026.com/v1/chat/completions';

function assistantMessage(choice) {
  const message = choice?.message;
  const calls = message?.tool_calls ?? [];
  if (!message || !Array.isArray(calls) || calls.length > 8 || calls.some(call =>
    typeof call.id !== 'string' || !call.id || call.type !== 'function'
    || typeof call.function?.name !== 'string' || typeof call.function?.arguments !== 'string')
    || new Set(calls.map(call => call.id)).size !== calls.length) {
    throw new Error('Invalid model response');
  }
  const content = typeof message.content === 'string' ? message.content : null;
  if (!calls.length && (!content?.trim() || choice.finish_reason === 'length')) {
    throw new Error('Incomplete model response');
  }
  return {
    role: 'assistant',
    content,
    ...(typeof message.reasoning_content === 'string' && { reasoning_content: message.reasoning_content }),
    ...(calls.length && { tool_calls: calls }),
  };
}

export function createTelitModel({ apiKey, fetchImpl = fetch }) {
  return {
    mode: 'telit',
    async complete({ messages, tools, signal }) {
      const response = await fetchImpl(telitEndpoint, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        body: JSON.stringify({
          model: modelName, max_tokens: 3000, messages, ...(tools.length && { tools }),
        }),
      });
      if (!response.ok) throw new Error('Model request failed with HTTP ' + response.status);
      const body = await response.json();
      return { message: assistantMessage(body.choices?.[0]), tokens: body.usage?.total_tokens };
    },
  };
}
