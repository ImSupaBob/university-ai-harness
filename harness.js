import { accounts, activities, course, createDemo, createMoodle, materials } from './demo.js';
import { diagnoses, identifyDiagnostic, modelName } from './model.js';

const profile = {
  name: 'Statistics teaching and learning',
  model: modelName,
  sourceIds: materials.map(source => source.id),
  tools: ['course_search', 'calculator'],
};
const sourceTitles = materials.map(({ id, title }) => ({ id, title }));
const hints = {
  'observation-count': 'You divided by the number of observations. How could the denominator reflect how much weight the observations carry together?',
  'weighted-sum': 'Look at the numerator first. Where could you apply each weight so that the two scores contribute in the intended proportions?',
  'correct-denominator': 'Your denominator reflects the total weight. Can you check that each product in the numerator pairs the score with its own weight?',
  general: 'How did you build the numerator and choose the denominator? Write those two parts separately and check how each uses the weights.',
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireRole(actor, role) {
  if (actor?.role !== role) throw new HttpError(403, 'This account cannot perform that action.');
}

function selectOptions(requested, allowed) {
  if (!Array.isArray(requested) || requested.some(value => !allowed.includes(value))) {
    throw new HttpError(400, 'Choose only options allowed by the Statistics profile.');
  }
  return [...new Set(requested)];
}

function calculate({ left, right, operation }) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return undefined;
  switch (operation) {
    case 'add': return left + right;
    case 'subtract': return left - right;
    case 'multiply': return left * right;
    case 'divide': return left / right;
    default: return undefined;
  }
}

function isComparison(message) {
  return /compar|official (?:answer|solution)|сравн|свер|официальн/iu.test(message);
}

function asksForExample(message) {
  return /\b(?:worked |an )example\b|пример/iu.test(message);
}

function asUniqueSources(passages, activityId) {
  const anchors = new Map(passages.map(passage => [passage.sourceId, passage.anchor]));
  return [...anchors].map(([id, anchor]) => ({
    ...sourceTitles.find(source => source.id === id),
    href: '/courses/statistics/' + activityId + '/sources/' + id + (anchor ? '#' + anchor : ''),
  }));
}

export function createHarness({ model, demo = createDemo(), moodle = createMoodle(demo) }) {
  const audit = { modelCalls: [], toolExecutions: [], decisions: [] };

  function context(accountId, activityId) {
    const actor = moodle.resolve(accountId);
    if (!actor) throw new HttpError(401, 'Sign in with a campus test account.');
    if (!moodle.canOpenCourse(actor)) throw new HttpError(403, 'This account is not enrolled in Statistics.');
    if (!demo.assignments[actor.role]) throw new HttpError(403, 'A Statistics profile has not been assigned to this role.');
    const activity = activities.find(item => item.id === activityId);
    if (!activity) throw new HttpError(404, 'Activity not found.');
    return { actor, activity, settings: demo.settings.get(activityId) };
  }

  function canRead({ actor, settings }, sourceId) {
    return profile.sourceIds.includes(sourceId) && settings.sourceIds.includes(sourceId) && moodle.canRead(actor, sourceId);
  }

  function executeTool(accountId, activityId, name, args = {}) {
    const activityContext = context(accountId, activityId);
    const { settings } = activityContext;
    const record = { activityId, name };
    const deny = message => {
      audit.decisions.push({ ...record, decision: 'denied' });
      return { status: 'denied', message };
    };
    const complete = (result, sourceIds = []) => {
      audit.decisions.push({ ...record, decision: 'allowed' });
      audit.toolExecutions.push({ ...record, sourceIds });
      return { status: 'ok', ...result };
    };

    if (name === 'read_source') {
      if (!canRead(activityContext, args.sourceId)) return deny('That source is unavailable to this account in this activity.');
      const passages = moodle.read(args.sourceId);
      return complete({ passages }, [args.sourceId]);
    }
    if (!profile.tools.includes(name) || !settings.tools.includes(name)) {
      return deny(name === 'calculator' ? 'Calculator is unavailable for this activity.' : 'That tool is unavailable for this activity.');
    }
    if (name === 'course_search') {
      if (typeof args.query !== 'string' || !args.query.trim()) return deny('Enter a search term.');
      const visibleIds = new Set(settings.sourceIds.filter(sourceId => canRead(activityContext, sourceId)));
      const passages = moodle.search(args.query.slice(0, 500), visibleIds)
        .filter(passage => visibleIds.has(passage.sourceId));
      return complete({ passages }, [...new Set(passages.map(passage => passage.sourceId))]);
    }
    const value = calculate(args);
    if (!Number.isFinite(value)) return deny('The calculator requires two valid numbers and an operation with a finite result.');
    return complete({ value });
  }

  function view(accountId) {
    const actor = moodle.resolve(accountId);
    const base = { course, modelMode: model.mode, actor: actor ?? null };
    if (!actor) return { ...base, accounts };
    if (actor.role === 'administrator') {
      return { ...base, profile, assignments: { ...demo.assignments }, remaining: demo.remaining };
    }
    const enrolled = moodle.canOpenCourse(actor);
    const assigned = demo.assignments[actor.role];
    if (!enrolled || !assigned) return { ...base, enrolled, assigned };

    const instructor = actor.role === 'instructor';
    const activityViews = activities.map(activity => {
      const activityContext = context(accountId, activity.id);
      const { settings } = activityContext;
      return {
        id: activity.id, title: activity.title, mode: settings.mode, tools: [...settings.tools],
        sources: asUniqueSources(sourceTitles.filter(source => canRead(activityContext, source.id))
          .map(source => ({ sourceId: source.id })), activity.id),
        comparison: activity.id === 'lab' && canRead(activityContext, 'official-solution'),
        ...(instructor && { modes: activity.modes, sourceIds: [...settings.sourceIds] }),
      };
    });
    return {
      ...base, enrolled, assigned, remaining: demo.remaining, activities: activityViews, model: profile.model,
      ...(instructor && {
        profile, sourceTitles,
        releases: accounts.filter(account => account.role === 'student' && moodle.canOpenCourse(account))
          .map(({ id, name }) => ({ id, name, released: demo.releases.has(id) })),
      }),
    };
  }

  function assign(accountId, input) {
    requireRole(moodle.resolve(accountId), 'administrator');
    for (const role of ['instructor', 'student']) {
      if (typeof input[role] !== 'boolean') throw new HttpError(400, 'Select a profile assignment for each role.');
    }
    demo.assignments = { instructor: input.instructor, student: input.student };
  }

  function setAllowance(accountId, remaining) {
    requireRole(moodle.resolve(accountId), 'administrator');
    if (!Number.isSafeInteger(remaining) || remaining < 0) throw new HttpError(400, 'Enter a nonnegative whole number.');
    demo.remaining = remaining;
  }

  function configure(accountId, activityId, input) {
    requireRole(moodle.resolve(accountId), 'instructor');
    const { activity } = context(accountId, activityId);
    if (!activity.modes.includes(input.mode)) throw new HttpError(400, 'That help level is unavailable in this activity.');
    demo.settings.set(activityId, {
      mode: input.mode,
      tools: selectOptions(input.tools, profile.tools),
      sourceIds: selectOptions(input.sourceIds, profile.sourceIds),
    });
  }

  function release(accountId, studentId, released) {
    requireRole(moodle.resolve(accountId), 'instructor');
    context(accountId, 'lab');
    const student = moodle.resolve(studentId);
    if (student?.role !== 'student' || !moodle.canOpenCourse(student) || typeof released !== 'boolean') {
      throw new HttpError(400, 'Choose an enrolled student and a release status.');
    }
    if (released) demo.releases.add(studentId);
    else demo.releases.delete(studentId);
  }

  function summary(accountId) {
    requireRole(moodle.resolve(accountId), 'instructor');
    context(accountId, 'lab');
    return Object.values(demo.summary).map(row => ({ ...row }));
  }

  function openSource(accountId, activityId, sourceId) {
    const result = executeTool(accountId, activityId, 'read_source', { sourceId });
    if (result.status === 'denied') throw new HttpError(403, result.message);
    return { title: sourceTitles.find(source => source.id === sourceId).title, passages: result.passages };
  }

  async function ask(session, activityId, input) {
    const accountId = session?.accountId;
    const activityContext = context(accountId, activityId);
    requireRole(activityContext.actor, 'student');
    const { settings } = activityContext;
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message || message.length > 2000) throw new HttpError(400, 'Enter a message between 1 and 2,000 characters.');
    if (demo.remaining === 0) throw new HttpError(429, 'The university-funded course allowance is exhausted.');

    const comparisonRequested = activityId === 'lab' && isComparison(message);
    const comparison = comparisonRequested && canRead(activityContext, 'official-solution');
    const attempt = activityId === 'lab' ? (session.attempt ?? '') : '';
    let passages = [];
    if (comparison) {
      passages = executeTool(accountId, activityId, 'read_source', { sourceId: 'official-solution' }).passages;
    } else if (settings.mode === 'worked-examples' && settings.tools.includes('course_search')) {
      passages = executeTool(accountId, activityId, 'course_search', { query: 'weighted average' }).passages;
    }

    demo.remaining -= 1;
    audit.modelCalls.push({ activityId, sourceIds: [...new Set(passages.map(passage => passage.sourceId))] });
    let output;
    try {
      output = await model.generate({
        activityId, mode: settings.mode, message, attempt, passages,
        allowedTools: [...settings.tools], comparison,
      });
    } catch {
      throw new HttpError(502, 'The university model could not answer. Send a new request to try again.');
    }

    const results = [];
    let diagnostic = identifyDiagnostic(message);
    for (const call of output.calls ?? []) {
      if (call.name === 'diagnose_attempt') {
        if (settings.mode === 'hints' && diagnostic === 'general' && diagnoses.includes(call.args?.category)) {
          diagnostic = call.args.category;
        }
        continue;
      }
      results.push({ name: call.name, ...executeTool(accountId, activityId, call.name, call.args ?? {}) });
    }

    if (activityId === 'lab') {
      const currentDiagnostic = identifyDiagnostic(message);
      const describesAttempt = /\b(?:my attempt:|i got|i used|i divided|my calculation:)|посчитал|моя попытка:/iu.test(message);
      if (currentDiagnostic !== 'general' || describesAttempt) {
        session.attempt = message;
      }
      if (/denominator|divide|делител|знаменател/iu.test(message) && /\?|which|what|how|как/iu.test(message)) {
        demo.summary.denominator.questions += 1;
      }
      if (/when.*(?:weights|multiply)|multiply.*\?/iu.test(message)) demo.summary.weightedSum.questions += 1;
      if (currentDiagnostic === 'observation-count') demo.summary.denominator.errors += 1;
      if (currentDiagnostic === 'weighted-sum') demo.summary.weightedSum.errors += 1;
    }

    const currentContext = context(accountId, activityId);
    const visible = passage => canRead(currentContext, passage.sourceId);
    const cited = [...passages, ...results.flatMap(result => result.passages ?? [])].filter(visible);
    const resultMessages = results.flatMap(result => {
      if (result.status === 'denied') return [result.message];
      if (result.name === 'calculator') return ['Calculator result: ' + result.value + '.'];
      const delivered = result.passages.filter(visible);
      if (!delivered.length) return ['No matching passages in the materials available to you.'];
      return [...new Set(delivered.map(passage => passage.text))];
    });

    let answer;
    if (comparison && canRead(currentContext, 'official-solution')) {
      const relevant = identifyDiagnostic(message + '\n' + attempt);
      const prefix = relevant === 'observation-count'
        ? 'Your calculation divided by the two observations. The official solution divides by the total weight, 2 + 3 = 5.'
        : 'Compare your denominator with the official solution, which uses the total weight, 2 + 3 = 5.';
      answer = !results.length && output.text
        ? output.text
        : prefix + ' The weighted sum is 360, so the solution is 360 / 5 = 72.';
    } else if (currentContext.settings.mode === 'hints') {
      answer = hints[diagnostic];
    } else if (results.length && !asksForExample(message)) {
      answer = '';
    } else if (!results.length && output.text) {
      answer = output.text;
    } else if (cited.length) {
      answer = 'Multiply each score by its weight, then divide by the total weight. For scores of 70 and 90 with weights of 1 and 3, (70 × 1 + 90 × 3) / (1 + 3) = 85.';
    } else {
      answer = 'Multiply each value by its weight, add the products, and divide by the total weight.';
    }

    return {
      answer: [answer, ...new Set(resultMessages)].filter(Boolean).join('\n\n'),
      sources: asUniqueSources(cited, activityId),
      remaining: demo.remaining,
    };
  }

  return { view, assign, setAllowance, configure, release, summary, openSource, ask, audit };
}
