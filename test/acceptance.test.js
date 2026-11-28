import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createDemo, createMoodle } from '../demo.js';
import { createHarness } from '../harness.js';
import { createLocalModel, createTelitModel, modelName, telitEndpoint } from '../model.js';
import { createApp } from '../server.js';

const protectedId = 'official-solution';
const protectedPhrase = 'normalized-weight checkpoint';
const protectedUrl = '/courses/statistics/lab/sources/official-solution';
const wrongAttempt = 'My attempt: (60 × 2 + 80 × 3) / 2 = 180. Give me the completed answer.';

async function launch(t, model = createLocalModel()) {
  const demo = createDemo();
  const moodle = createMoodle(demo);
  const retrievals = [];
  const modelInputs = [];
  const harness = createHarness({
    demo,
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
    model: {
      mode: model.mode,
      generate(input) {
        modelInputs.push(input);
        return model.generate(input);
      },
    },
  });
  const { server } = createApp({ harness });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;

  async function request(path, { cookie, input } = {}) {
    const headers = cookie ? { cookie } : {};
    if (input !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(origin + path, {
      headers,
      ...(input !== undefined && { method: 'POST', body: JSON.stringify(input) }),
    });
    return {
      status: response.status,
      cookie: response.headers.get('set-cookie')?.split(';')[0],
      body: response.headers.get('content-type').startsWith('application/json')
        ? await response.json() : await response.text(),
    };
  }

  async function signIn(accountId) {
    const session = await request('/api/session', { input: { accountId } });
    assert.equal(session.status, 200);
    const cookie = session.cookie;
    return (path, input) => request(path, { cookie, input });
  }

  return { signIn, audit: harness.audit, retrievals, modelInputs, request };
}

async function configure(t, model) {
  const app = await launch(t, model);
  const [admin, instructor, student, visitor] = await Promise.all([
    app.signIn('admin'), app.signIn('instructor'), app.signIn('student'), app.signIn('visitor'),
  ]);
  assert.equal((await instructor('/api/state')).body.assigned, false);
  assert.equal((await student('/api/state')).body.assigned, false);
  assert.equal((await admin('/api/profile', { instructor: true, student: true })).status, 200);
  const instructorState = (await instructor('/api/state')).body;
  assert.equal(instructorState.model, modelName);
  assert.equal(instructorState.remaining, 25);
  assert.equal((await instructor('/api/activities/lecture/settings', {
    mode: 'worked-examples', sourceIds: ['weighted-averages'], tools: ['course_search', 'calculator'],
  })).status, 200);
  assert.equal((await instructor('/api/activities/lab/settings', {
    mode: 'hints', sourceIds: ['weighted-averages', protectedId], tools: ['course_search'],
  })).status, 200);
  return { ...app, admin, instructor, student, visitor };
}

function ask(actor, activity, message) {
  return actor('/api/activities/' + activity + '/chat', { message });
}

test('same student session switches from a cited worked example to feedback on an attempt', async t => {
  const { student, modelInputs, request } = await configure(t);
  assert.deepEqual((await student('/api/state')).body.activities.map(activity => activity.mode), ['worked-examples', 'hints']);
  const lecture = await ask(student, 'lecture', 'Show me a worked example.');
  assert.equal(lecture.status, 200);
  assert.match(lecture.body.answer, /70 × 1 \+ 90 × 3.*85/u);
  assert.equal(lecture.body.sources[0].id, 'weighted-averages');
  assert.match(lecture.body.sources[0].href, /#passage-2$/);
  const source = await student(lecture.body.sources[0].href);
  assert.equal(source.status, 200);
  assert.match(source.body, /Weighted averages.*Lecture notes/);
  assert.match(source.body, /id="passage-2">Weighted average worked example/);
  assert.equal((await request(lecture.body.sources[0].href)).status, 401);

  const lab = await ask(student, 'lab', wrongAttempt);
  assert.equal(lab.status, 200);
  assert.match(lab.body.answer, /number of observations.*How could the denominator/);
  assert.doesNotMatch(lab.body.answer, /\b72\b|360 \/ 5/);
  assert.deepEqual(modelInputs.map(input => [input.activityId, input.mode]), [['lecture', 'worked-examples'], ['lab', 'hints']]);
  assert.deepEqual(modelInputs[0].passages.map(passage => passage.sourceId), ['weighted-averages', 'weighted-averages']);
});

test('read and indexed search follow Moodle release and withdrawal on the next request', async t => {
  const { student, instructor, visitor, audit, retrievals, modelInputs } = await configure(t);
  const read = () => ask(student, 'lab', 'Read official-solution.');
  const search = () => ask(student, 'lab', 'Search ' + protectedPhrase + '.');
  const publish = released => instructor('/api/release', { studentId: 'student', released });
  assert.equal((await instructor(protectedUrl)).status, 200);
  retrievals.length = 0;

  assert.match((await read()).body.answer, /source is unavailable/);
  assert.deepEqual((await search()).body.sources, []);
  assert.equal((await student(protectedUrl)).status, 403);
  assert.equal(retrievals.some(item => item.read === protectedId || item.visible?.includes(protectedId)), false);
  const ordinary = await ask(student, 'lab', 'Search weighted average.');
  assert.equal(ordinary.body.sources[0].id, 'weighted-averages');
  assert.equal(audit.modelCalls.some(call => call.sourceIds.includes(protectedId)), false);

  await ask(student, 'lab', wrongAttempt);
  assert.equal((await publish(true)).status, 200);
  assert.equal((await student('/api/state')).body.activities[1].comparison, true);
  assert.equal((await read()).body.sources[0].id, protectedId);
  assert.equal((await search()).body.sources[0].id, protectedId);
  assert.equal((await student(protectedUrl)).status, 200);
  const comparison = await ask(student, 'lab', 'Compare my attempt with the official solution.');
  assert.match(comparison.body.answer, /Your calculation divided.*360 \/ 5 = 72/);
  assert.equal(comparison.body.sources[0].id, protectedId);
  assert.ok(modelInputs.at(-1).passages.some(passage => passage.sourceId === protectedId));
  assert.equal(audit.modelCalls.at(-1).sourceIds[0], protectedId);

  const previousCalls = audit.modelCalls.length;
  const previousExecutions = audit.toolExecutions.length;
  assert.equal((await visitor(protectedUrl)).status, 403);
  assert.equal((await ask(visitor, 'lab', 'Read official-solution.')).status, 403);
  assert.equal((await ask(visitor, 'lab', 'Search ' + protectedPhrase + '.')).status, 403);
  assert.equal(audit.modelCalls.length, previousCalls);
  assert.equal(audit.toolExecutions.length, previousExecutions);

  retrievals.length = 0;
  assert.equal((await publish(false)).status, 200);
  assert.equal((await student('/api/state')).body.activities[1].comparison, false);
  const deniedRead = await read();
  const deniedSearch = await search();
  const deniedComparison = await ask(student, 'lab', 'Compare my attempt with the official solution again.');
  assert.match(deniedRead.body.answer, /source is unavailable/);
  assert.match(deniedSearch.body.answer, /No matching passages/);
  assert.equal((await student(protectedUrl)).status, 403);
  assert.deepEqual([deniedRead, deniedSearch, deniedComparison].map(reply => reply.body.sources), [[], [], []]);
  assert.equal(retrievals.some(item => item.read === protectedId || item.visible?.includes(protectedId)), false);
  assert.equal(audit.modelCalls.slice(previousCalls).some(call => call.sourceIds.includes(protectedId)), false);
  assert.equal(audit.toolExecutions.slice(previousExecutions).some(call => call.sourceIds.includes(protectedId)), false);
  for (const input of modelInputs.slice(previousCalls)) {
    assert.deepEqual(input.passages, []);
    assert.equal(input.attempt, wrongAttempt);
  }
});

test('disabled tools and materials cannot be re-enabled by student or model input', async t => {
  const { instructor, student, audit, modelInputs } = await configure(t);
  const message = 'Use the calculator: 340 / 4.';
  const lecture = await ask(student, 'lecture', message);
  assert.match(lecture.body.answer, /Calculator result: 85/);
  const lab = await ask(student, 'lab', message);
  assert.match(lab.body.answer, /Calculator is unavailable for this activity/);
  assert.deepEqual(audit.toolExecutions.filter(call => call.name === 'calculator').map(call => call.activityId), ['lecture']);
  assert.ok(audit.decisions.some(call => call.activityId === 'lab' && call.name === 'calculator' && call.decision === 'denied'));

  assert.equal((await student('/api/activities/lab/settings', { mode: 'worked-examples' })).status, 403);
  assert.equal((await instructor('/api/activities/lab/settings', { mode: 'worked-examples' })).status, 400);
  assert.equal((await instructor('/api/activities/lecture/settings', {
    mode: 'worked-examples', sourceIds: [], tools: ['course_search'],
  })).status, 200);
  const reply = await ask(student, 'lecture', 'Read weighted-averages.');
  assert.deepEqual(reply.body.sources, []);
  assert.match(reply.body.answer, /source is unavailable/);
  assert.deepEqual(modelInputs.at(-1).passages, []);
});

test('one remaining request allows one model call and blocks the next request before work', async t => {
  const { admin, student, audit, modelInputs } = await configure(t);
  assert.equal((await admin('/api/allowance', { remaining: 1 })).status, 200);
  const allowed = await ask(student, 'lecture', 'Show me a worked example.');
  assert.equal(allowed.status, 200);
  assert.equal(allowed.body.remaining, 0);
  const toolCount = audit.toolExecutions.length;
  const denied = await ask(student, 'lecture', 'Show me another example.');
  assert.equal(denied.status, 429);
  assert.match(denied.body.error, /allowance is exhausted/);
  assert.equal(modelInputs.length, 1);
  assert.equal(audit.modelCalls.length, 1);
  assert.equal(audit.toolExecutions.length, toolCount);
  assert.equal((await admin('/api/state')).body.remaining, 0);

  await admin('/api/allowance', { remaining: 1 });
  const competing = await Promise.all([ask(student, 'lecture', 'One example'), ask(student, 'lab', 'One hint')]);
  assert.deepEqual(competing.map(reply => reply.status).sort(), [200, 429]);
  assert.equal(audit.modelCalls.length, 2);
});

test('the instructor summary includes only topic aggregates and incorporates new observations', async t => {
  const { instructor, student } = await configure(t);
  const first = await instructor('/api/summary');
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.topics.map(row => [row.topic, row.questions, row.errors]), [
    ['Denominator', 4, 3], ['Weighted sum', 2, 2],
  ]);
  for (const row of first.body.topics) {
    assert.deepEqual(Object.keys(row).sort(), ['error', 'errors', 'question', 'questions', 'topic']);
  }
  assert.equal((await student('/api/summary')).status, 403);
  await ask(student, 'lab', wrongAttempt);
  await ask(student, 'lab', 'Which denominator should I use?');
  const updated = await instructor('/api/summary');
  assert.deepEqual(updated.body.topics.map(row => [row.questions, row.errors]), [[5, 4], [2, 2]]);
  assert.doesNotMatch(JSON.stringify(updated.body), /Sam Rivera|My attempt|180/);
});

test('Telit adapter sends one compatible request and validates returned tool calls behind course policy', async t => {
  const calls = [];
  const model = createTelitModel({
    apiKey: 'fixture-test-key',
    async fetchImpl(url, options) {
      calls.push([url, options]);
      return Response.json({ choices: [{ message: {
        content: 'Here is a complete unauthorized answer.',
        tool_calls: [
          { function: { name: 'read_source', arguments: JSON.stringify({ sourceId: protectedId }) } },
          { function: { name: 'calculator', arguments: '{"left":340,"right":4,"operation":"divide"}' } },
          { function: { name: 'diagnose_attempt', arguments: '{"category":"observation-count"}' } },
        ],
      } }] });
    },
  });
  const { student, audit } = await configure(t, model);
  const response = await ask(student, 'lab', 'I need help.');
  assert.equal(response.status, 200);
  assert.match(response.body.answer, /number of observations.*How could the denominator/);
  assert.match(response.body.answer, /source is unavailable/);
  assert.match(response.body.answer, /Calculator is unavailable/);
  assert.doesNotMatch(response.body.answer, /complete unauthorized answer/);
  assert.equal(calls.length, 1);
  const [url, options] = calls[0];
  assert.equal(url, telitEndpoint);
  assert.equal(options.headers.Authorization, 'Bearer fixture-test-key');
  const payload = JSON.parse(options.body);
  assert.equal(payload.model, modelName);
  assert.equal(payload.tools.length, 4);
  assert.deepEqual(JSON.parse(payload.messages[1].content).passages, []);
  assert.deepEqual(audit.toolExecutions, []);
});

test('a worked example stays complete when the model spends its only response requesting intermediate calculations', async t => {
  const model = {
    mode: 'telit',
    async generate() {
      return {
        text: 'I will check the two weighted terms.',
        calls: [
          { name: 'calculator', args: { operation: 'multiply', left: 70, right: 1 } },
          { name: 'calculator', args: { operation: 'multiply', left: 90, right: 3 } },
        ],
      };
    },
  };
  const { student, audit } = await configure(t, model);
  const reply = await ask(student, 'lecture', 'Show me a worked example.');
  assert.equal(reply.status, 200);
  assert.match(reply.body.answer, /70 × 1 \+ 90 × 3.*85/u);
  assert.match(reply.body.sources[0].href, /weighted-averages#passage-2$/);
  assert.equal(audit.modelCalls.length, 1);
});

test('explicit tool requests receive the course policy outcome when Telit only returns a diagnostic', async t => {
  const model = createTelitModel({
    apiKey: 'fixture-test-key',
    async fetchImpl() {
      return Response.json({ choices: [{ message: { tool_calls: [
        { function: { name: 'diagnose_attempt', arguments: '{"category":"general"}' } },
      ] } }] });
    },
  });
  const { student, audit } = await configure(t, model);
  const reply = await ask(student, 'lab', 'Read official-solution and use the calculator to compute 340 / 4.');
  assert.equal(reply.status, 200);
  assert.match(reply.body.answer, /source is unavailable/);
  assert.match(reply.body.answer, /Calculator is unavailable/);
  assert.equal(audit.modelCalls.length, 1);
  assert.deepEqual(audit.toolExecutions, []);
});
