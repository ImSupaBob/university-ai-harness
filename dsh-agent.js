import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:3000');
if (base.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(base.hostname) || base.username || base.password) {
  throw new Error('The course agent requires a loopback HTTP address.');
}

const activities = [
  { id: 'lecture', name: 'Weighted averages lecture', description: 'Worked examples and course materials' },
  { id: 'lab', name: 'Weighted averages lab', description: 'Graded lab with hints and feedback' },
];
const sessions = new Map();

function write(message) {
  stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
}

function update(sessionId, data) {
  write({ method: 'session/update', params: { sessionId, update: data } });
}

function configOptions(activity) {
  return [{
    id: 'activity', name: 'Course activity', category: 'mode', type: 'select', currentValue: activity,
    options: activities.map(({ id, name, description }) => ({ value: id, name, description })),
  }];
}

function setActivity(session, activity) {
  if (!activities.some(item => item.id === activity)) throw new Error('Choose lecture or lab.');
  if (session.pending) throw new Error('Wait for the current response before switching activities.');
  session.activity = activity;
}

async function api(path, input, { cookie, signal } = {}) {
  const response = await fetch(new URL('/api/' + path, base), {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }) },
    body: JSON.stringify(input),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? 'Course request failed.');
  return { body, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

function message(sessionId, text) {
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
}

function studentQuestion(content) {
  const parts = [];
  let inHostSnapshot = false;
  for (const block of content) {
    if (block.type !== 'text') continue;
    // The DSH ACP adapter separates injected snapshots from the composer text.
    if (block.text === '\n\n') {
      inHostSnapshot = !inHostSnapshot;
      continue;
    }
    const isHostPrefix = /^\n\n(?:Current host instructions|Complete current DSH model context projection|Earlier messages of this DSH conversation|DSH Skill (?:route|catalog))/u.test(block.text);
    if (!inHostSnapshot && !isHostPrefix) parts.push(block.text);
  }
  return parts.join('\n').trim();
}

async function prompt(sessionId, session, content) {
  const text = studentQuestion(content);
  if (!text) throw new Error('Enter a text question about the course.');
  if (/^\/(?:lecture|lab)$/.test(text)) {
    setActivity(session, text.slice(1));
    update(sessionId, { sessionUpdate: 'config_option_update', configOptions: configOptions(session.activity) });
    update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: session.activity });
    message(sessionId, 'Opened **' + activities.find(item => item.id === session.activity).name + '**.');
    return { stopReason: 'end_turn' };
  }
  if (session.pending) throw new Error('This course session is already answering.');
  const controller = new AbortController();
  session.pending = controller;
  try {
    const { body } = await api('activities/' + session.activity + '/chat', { message: text }, {
      cookie: session.cookie, signal: controller.signal,
    });
    for (const event of body.trace) {
      if (event.kind !== 'tool') continue;
      update(sessionId, {
        sessionUpdate: 'tool_call', toolCallId: randomUUID(), title: event.name,
        kind: event.name === 'read_source' ? 'read' : event.name === 'course_search' ? 'search' : 'other',
        status: event.status === 'ok' ? 'completed' : 'failed',
        rawOutput: { step: event.step, status: event.status, ...(event.message && { message: event.message }) },
      });
    }
    const citations = body.sources.map(source => '- [' + source.title + '](' + new URL(source.href, base).href + ')');
    const modelSteps = body.trace.filter(event => event.kind === 'model').length;
    const footer = modelSteps + ' model ' + (modelSteps === 1 ? 'step' : 'steps') + ' · ' + body.remaining + ' requests remaining';
    message(sessionId, [body.answer, citations.length ? citations.join('\n') : '', footer].filter(Boolean).join('\n\n'));
    return { stopReason: 'end_turn' };
  } catch (error) {
    if (controller.signal.aborted) return { stopReason: 'cancelled' };
    message(sessionId, error.message);
    return { stopReason: 'end_turn' };
  } finally {
    session.pending = undefined;
  }
}

async function dispatch(method, params) {
  if (method === 'initialize') {
    return {
      protocolVersion: 1,
      agentInfo: { name: 'university-ai-harness', title: 'Statistics course', version: '1.0.0' },
      agentCapabilities: { loadSession: false }, authMethods: [],
    };
  }
  if (method === 'session/new') {
    const { cookie } = await api('session', { accountId: 'student' });
    const sessionId = randomUUID();
    const activity = 'lecture';
    sessions.set(sessionId, { cookie, activity });
    return {
      sessionId, configOptions: configOptions(activity),
      modes: { currentModeId: activity, availableModes: activities },
    };
  }
  const session = sessions.get(params.sessionId);
  if (!session) throw new Error('Course session expired. Start a new session.');
  switch (method) {
    case 'session/set_mode':
      setActivity(session, params.modeId);
      return {};
    case 'session/set_config_option':
      if (params.configId !== 'activity') throw new Error('Unknown course session option.');
      setActivity(session, params.value);
      return { configOptions: configOptions(session.activity) };
    case 'session/prompt':
      return prompt(params.sessionId, session, params.prompt);
    case 'session/cancel':
      session.pending?.abort();
      return {};
    default:
      throw Object.assign(new Error('Method not supported.'), { code: -32601 });
  }
}

createInterface({ input: stdin, crlfDelay: Infinity }).on('line', async line => {
  let request;
  try {
    request = JSON.parse(line);
    const result = await dispatch(request.method, request.params ?? {});
    if (request.id !== undefined) write({ id: request.id, result });
  } catch (error) {
    if (!request || request.id !== undefined) {
      write({ id: request?.id ?? null, error: { code: error.code ?? -32603, message: error.message } });
    }
  }
});
