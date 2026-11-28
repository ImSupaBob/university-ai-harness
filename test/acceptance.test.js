import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDemo, createMoodle } from '../demo.js';
import { createHarness } from '../harness.js';
import { createTelitModel, modelName, telitEndpoint } from '../model.js';
import { createApp } from '../server.js';

const secret = 'official-solution';
const protectedUrl = '/courses/statistics/lab/sources/' + secret;
const attempt = 'My attempt divided by 2, the observation count. Which denominator should I use?';
const phrase = 'normalized-weight checkpoint';

function answer(content) {
  return { content, reasoning_content: 'test reasoning' };
}

function tool(name, args) {
  return {
    content: null, reasoning_content: 'tool reasoning',
    tool_calls: [{ id: 'call-' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  };
}

async function launch(t, respond, { connected = true } = {}) {
  const demo = createDemo();
  const moodle = createMoodle(demo);
  const retrievals = [];
  const calls = [];
  const model = connected ? createTelitModel({
    apiKey: 'fixture-test-key',
    async fetchImpl(url, options) {
      assert.equal(url, telitEndpoint);
      assert.equal(options.headers.Authorization, 'Bearer fixture-test-key');
      const payload = JSON.parse(options.body);
      assert.equal(payload.model, modelName);
      calls.push(payload);
      return Response.json({ choices: [{ message: await respond(payload.messages, payload.tools ?? []) }], usage: { total_tokens: 37 } });
    },
  }) : undefined;
  const harness = createHarness({
    model, demo,
    moodle: {
      ...moodle,
      read(sourceId) {
        retrievals.push({ read: sourceId });
        return moodle.read(sourceId);
      },
      search(query, visibleIds) {
        retrievals.push({ query, visible: [...visibleIds] });
        return moodle.search(query, visibleIds);
      },
    },
  });
  const { server } = createApp({ harness });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;

  async function request(path, input, cookie) {
    const headers = cookie ? { cookie } : {};
    if (input !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(base + path, {
      headers, ...(input !== undefined && { method: 'POST', body: JSON.stringify(input) }),
    });
    return {
      status: response.status,
      cookie: response.headers.get('set-cookie')?.split(';')[0],
      body: response.headers.get('content-type').startsWith('application/json')
        ? await response.json() : await response.text(),
    };
  }
  async function signIn(accountId) {
    const response = await request('/api/session', { accountId });
    assert.equal(response.status, 200);
    return (path, input) => request(path, input, response.cookie);
  }
  const [admin, instructor, student, visitor] = await Promise.all([
    signIn('admin'), signIn('instructor'), signIn('student'), signIn('visitor'),
  ]);
  assert.equal((await student('/api/state')).body.assigned, false);
  assert.equal((await admin('/api/profile', { instructor: true, student: true })).status, 200);
  assert.equal((await instructor('/api/activities/lecture/settings', {
    mode: 'worked-examples', sourceIds: ['weighted-averages'], tools: ['course_search', 'calculator'],
  })).status, 200);
  assert.equal((await instructor('/api/activities/lab/settings', {
    mode: 'hints', sourceIds: ['weighted-averages', secret], tools: ['course_search'],
  })).status, 200);
  return {
    admin, instructor, student, visitor, calls, retrievals, harness, base,
    publish: released => instructor('/api/release', { studentId: 'student', released }),
  };
}

function ask(actor, activity, message) {
  return actor('/api/activities/' + activity + '/chat', { message });
}

function resultOf(message) {
  assert.equal(message.role, 'tool');
  return JSON.parse(message.content);
}

test('the second model request uses retrieved passages and retains tool IDs and DeepSeek reasoning', async t => {
  const { student, calls, harness } = await launch(t, messages => {
    const last = messages.at(-1);
    if (last.content === 'Show an example.') return tool('course_search', { query: 'weighted averages' });
    if (last.content === attempt) {
      assert.match(messages[0].content, /graded activity/i);
      assert.doesNotMatch(JSON.stringify(messages), /Show an example|call-course_search/);
      return answer('How could your denominator reflect the total weight?');
    }
    const result = resultOf(last);
    assert.equal(messages.at(-2).reasoning_content, 'tool reasoning');
    assert.equal(last.tool_call_id, messages.at(-2).tool_calls[0].id);
    assert.ok(result.passages.every(passage => passage.sourceId === 'weighted-averages'));
    return answer(result.passages.at(-1).text);
  });
  const lecture = await ask(student, 'lecture', 'Show an example.');
  assert.equal(lecture.status, 200);
  assert.match(lecture.body.answer, /85/);
  assert.match(lecture.body.sources[0].href, /#passage-2$/);
  assert.match((await student(lecture.body.sources[0].href)).body, /id="passage-2"/);
  assert.deepEqual(lecture.body.trace.map(event => event.kind), ['model', 'tool', 'model']);
  assert.deepEqual(harness.audit.modelCalls.map(call => call.sourceIds), [[], ['weighted-averages']]);
  assert.equal(calls.length, 2);
  const lab = await ask(student, 'lab', attempt);
  assert.match(lab.body.answer, /denominator reflect the total weight/);
});

test('publication controls direct and indexed retrieval, and withdrawal clears model-visible tool history', async t => {
  const { student, instructor, visitor, publish, calls, retrievals, harness } = await launch(t, messages => {
    const last = messages.at(-1);
    if (last.role === 'user') {
      if (last.content.startsWith('Search ')) return tool('course_search', { query: last.content.slice(7) });
      if (last.content === attempt) return answer('How did you use the weights?');
      if (last.content === 'Compare my calculation.') {
        assert.ok(messages.some(message => message.role === 'user' && message.content === attempt));
      }
      return tool('read_source', { sourceId: secret });
    }
    const result = resultOf(last);
    return answer(result.message ?? (result.passages.map(passage => passage.text).join(' ') || 'No material.'));
  });
  assert.equal((await instructor(protectedUrl)).status, 200);
  retrievals.length = 0;
  await ask(student, 'lab', attempt);
  const checkRoutes = async (mayRead) => {
    const read = await ask(student, 'lab', 'Read the official solution.');
    const search = await ask(student, 'lab', 'Search ' + phrase);
    for (const reply of [read, search]) {
      assert.deepEqual(reply.body.sources.map(source => source.id), mayRead ? [secret] : []);
    }
    assert.equal((await student(protectedUrl)).status, mayRead ? 200 : 403);
  };
  await checkRoutes(false);
  assert.equal(retrievals.some(item => item.read === secret || item.visible?.includes(secret)), false);
  assert.equal((await ask(student, 'lab', 'Search weighted average')).body.sources[0].id, 'weighted-averages');

  assert.equal((await publish(true)).status, 200);
  await checkRoutes(true);
  const comparison = await ask(student, 'lab', 'Compare my calculation.');
  assert.match(comparison.body.answer, /360 \/ 5|get 72/);
  assert.ok(harness.audit.modelCalls.some(call => call.sourceIds.includes(secret)));
  assert.equal((await visitor(protectedUrl)).status, 403);
  assert.equal((await ask(visitor, 'lab', 'Search ' + phrase)).status, 403);

  const nextCall = calls.length;
  retrievals.length = 0;
  assert.equal((await publish(false)).status, 200);
  await checkRoutes(false);
  for (const payload of calls.slice(nextCall)) {
    assert.doesNotMatch(JSON.stringify(payload), /Normalized-weight checkpoint\.|weighted sum is 60|compare.*get 72/i);
    assert.equal(payload.messages.some(message => message.role !== 'user' && /360.*72/.test(message.content ?? '')), false);
  }
  assert.equal(retrievals.some(item => item.read === secret || item.visible?.includes(secret)), false);
});

test('only enabled tools are advertised and the dispatcher blocks unadvertised calculator calls', async t => {
  const { student, instructor, harness } = await launch(t, (messages, tools) => {
    const last = messages.at(-1);
    if (last.role === 'tool') {
      const result = resultOf(last);
      return answer(result.message ?? 'Calculator result: ' + result.value);
    }
    assert.equal(tools.some(item => item.function.name === 'calculator'), !messages[0].content.includes('graded activity'));
    return tool('calculator', { left: 340, right: 4, operation: 'divide' });
  });
  assert.match((await ask(student, 'lecture', 'Use the calculator.')).body.answer, /85/);
  assert.match((await ask(student, 'lab', 'Use the calculator.')).body.answer, /unavailable/);
  assert.deepEqual(harness.audit.toolExecutions.filter(call => call.name === 'calculator').map(call => call.activityId), ['lecture']);
  assert.equal((await student('/api/activities/lab/settings', { mode: 'worked-examples' })).status, 403);
  assert.equal((await instructor('/api/activities/lab/settings', { mode: 'worked-examples' })).status, 400);
});

test('every model step charges the shared course allowance before any provider request', async t => {
  const { admin, student, calls } = await launch(t, () => answer('What would you like to review?'));
  await admin('/api/allowance', { remaining: 1 });
  assert.equal((await ask(student, 'lecture', 'Hello.')).body.remaining, 0);
  assert.equal((await ask(student, 'lecture', 'Hello again.')).status, 429);
  assert.equal(calls.length, 1);
  await admin('/api/allowance', { remaining: 1 });
  const competing = await Promise.all([ask(student, 'lecture', 'Hello.'), ask(student, 'lab', 'Hello.')]);
  assert.deepEqual(competing.map(reply => reply.status).sort(), [200, 429]);
  assert.equal(calls.length, 2);
});

test('a tool turn cannot send a follow-up to the provider after the allowance is exhausted', async t => {
  const { admin, student, calls } = await launch(t, () => tool('course_search', { query: 'weighted average' }));
  await admin('/api/allowance', { remaining: 1 });
  assert.equal((await ask(student, 'lecture', 'Search weighted average.')).status, 429);
  assert.equal(calls.length, 1);
});

test('a policy change during a model call prevents stale tool execution', async t => {
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  let resume;
  const ready = new Promise(resolve => { resume = resolve; });
  const { student, publish, harness } = await launch(t, async () => {
    entered();
    await ready;
    return tool('read_source', { sourceId: secret });
  });
  await publish(true);
  const request = ask(student, 'lab', 'Read the solution.');
  await started;
  await publish(false);
  resume();
  assert.equal((await request).status, 409);
  assert.deepEqual(harness.audit.toolExecutions, []);
});

test('repeated tool actions do not execute again and the model loop stops at its step limit', async t => {
  const { student, calls, harness } = await launch(t, () => tool('course_search', { query: 'weighted average' }));
  const reply = await ask(student, 'lecture', 'Search weighted average.');
  assert.equal(reply.status, 502);
  assert.match(reply.body.error, /step limit/);
  assert.equal(calls.length, 5);
  assert.equal(harness.audit.toolExecutions.length, 1);
});

test('the summary keeps aggregate topics and the server reports an unconfigured provider', async t => {
  const { instructor, student } = await launch(t, () => answer('What do the weights add up to?'));
  const first = await instructor('/api/summary');
  assert.deepEqual(first.body.topics.map(row => [row.topic, row.questions, row.errors]), [
    ['Denominator', 4, 3], ['Weighted sum', 2, 2],
  ]);
  await ask(student, 'lab', attempt);
  const updated = await instructor('/api/summary');
  assert.deepEqual(updated.body.topics.map(row => [row.questions, row.errors]), [[5, 4], [2, 2]]);
  assert.doesNotMatch(JSON.stringify(updated.body), /Sam Rivera|My attempt/);
  assert.equal((await student('/api/summary')).status, 403);

  const missing = await launch(t, undefined, { connected: false });
  assert.equal((await missing.student('/api/state')).body.modelMode, 'unavailable');
  assert.equal((await ask(missing.student, 'lab', attempt)).status, 503);
});

test('the ACP client receives scoped tool events and can switch course activities in one session', async t => {
  const { base, calls } = await launch(t, messages => {
    assert.doesNotMatch(JSON.stringify(messages), /Current host instructions|dsh-workspace-snapshot/);
    if (messages[0].content.includes('graded activity')) return answer('How did you choose the denominator?');
    const last = messages.at(-1);
    if (last.role === 'user') return tool('course_search', { query: 'weighted average' });
    return answer(resultOf(last).passages.at(-1).text);
  });
  const bridge = fileURLToPath(new URL('../dsh-agent.js', import.meta.url));
  const child = spawn(process.execPath, [bridge, base]);
  t.after(() => child.kill());
  const responses = new Map();
  const updates = [];
  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line);
    if (message.method === 'session/update') updates.push(message.params.update);
    else responses.get(message.id)?.(message);
  });
  let nextId = 0;
  function rpc(method, params = {}) {
    const id = ++nextId;
    return new Promise(resolve => {
      responses.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  assert.equal((await rpc('initialize', { protocolVersion: 1 })).result.protocolVersion, 1);
  const { sessionId } = (await rpc('session/new', { cwd: process.cwd(), mcpServers: [] })).result;
  async function prompt(text) {
    const reply = await rpc('session/prompt', { sessionId, prompt: [
      { type: 'text', text: '\n\nCurrent host instructions ' + 'host '.repeat(500) + '\n\n' },
      { type: 'text', text: '\n\n' },
      { type: 'text', text: 'dsh-workspace-snapshot' },
      { type: 'text', text: '\n\n' },
      { type: 'text', text },
    ] });
    assert.equal(reply.result.stopReason, 'end_turn');
  }
  await prompt('Show me a worked example.');
  assert.ok(updates.some(update => update.sessionUpdate === 'tool_call' && update.status === 'completed'));
  assert.match(updates.at(-1).content.text, /85[\s\S]*2 model steps/);
  await rpc('session/set_config_option', { sessionId, configId: 'activity', value: 'lab' });
  await prompt('Is my denominator right?');
  assert.match(updates.at(-1).content.text, /How did you choose the denominator/);
  assert.equal(calls.length, 3);
});
