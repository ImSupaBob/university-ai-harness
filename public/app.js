const main = document.querySelector('#main');
const accountBar = document.querySelector('#account');
const notice = document.querySelector('#notice');

let state;
let activityId = location.pathname.endsWith('/lab') ? 'lab' : 'lecture';
let instructorView = 'settings';
let summary;
let sessionVersion = 0;
const conversations = new Map();
const pending = new Set();

const roleNames = { administrator: 'Administrator', instructor: 'Instructor', student: 'Student' };
const toolNames = { course_search: 'Course search', calculator: 'Calculator' };
const helpNames = { 'worked-examples': 'Worked examples', hints: 'Hints and feedback' };
const examples = {
  lecture: ['Show me a worked example.', 'Use the calculator: 340 / 4.'],
  lab: ['My attempt: (60 × 2 + 80 × 3) / 2 = 180. Is this right?', 'Read official-solution.', 'Search normalized-weight checkpoint.'],
};

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value).replace(/[&<>"']/g, character => entities[character]);
}

async function api(path, payload) {
  const response = await fetch('/api/' + path, payload === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

let noticeTimer;
function notify(message, isError = false) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.classList.toggle('error', isError);
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 6000);
}

function checkbox(name, value, label, checked) {
  return `<label class="check"><input type="checkbox" name="${name}" value="${escapeHtml(value)}" ${checked ? 'checked' : ''}><span>${escapeHtml(label)}</span></label>`;
}

function heading(kicker, title, detail = '') {
  return `<div class="page-heading">
    <p class="eyebrow">${escapeHtml(kicker)}</p><h1>${escapeHtml(title)}</h1>
    ${detail ? '<p class="lede">' + escapeHtml(detail) + '</p>' : ''}
  </div>`;
}

function renderSignIn() {
  return `<div class="welcome">
    <div class="welcome-copy">
      ${heading('Campus test sign-in', 'University AI Harness', 'Explore how the Statistics assistant changes its help, sources and tools as a student moves from lecture to lab.')}
      <div class="welcome-course"><span class="course-symbol" aria-hidden="true">∑</span><div><strong>Statistics</strong><span>STAT 101 · Moodle demo</span></div></div>
    </div>
    <section class="card sign-in" aria-labelledby="sign-in-title">
      <h2 id="sign-in-title">Choose a test account</h2>
      <div class="account-list">
        ${state.accounts.map(actor => `<button class="account-button" data-account="${actor.id}">
          <span class="avatar" aria-hidden="true">${actor.name.split(' ').slice(-1)[0][0]}</span>
          <span><strong>${escapeHtml(actor.name)}</strong><small>${roleNames[actor.role]}${actor.id === 'visitor' ? ' · Not enrolled' : ''}</small></span>
          <span class="arrow" aria-hidden="true">→</span>
        </button>`).join('')}
      </div>
    </section>
  </div>`;
}

function renderAdmin() {
  const { profile, assignments, remaining } = state;
  return `<div class="workspace">
    ${heading('Administration', 'Statistics profile')}
    <div class="admin-layout">
      <section class="card section-card">
        <h2>Course role assignments</h2>
        <p class="muted">${escapeHtml(profile.name)}</p>
        <dl class="details">
          <div><dt>Approved model</dt><dd><code>${escapeHtml(profile.model)}</code></dd></div>
          <div><dt>Approved tools</dt><dd>${profile.tools.map(tool => toolNames[tool]).join(', ')}</dd></div>
        </dl>
        <form id="profile-form">
          <fieldset><legend>Assign profile to</legend>
            ${checkbox('roles', 'instructor', 'Instructor', assignments.instructor)}
            ${checkbox('roles', 'student', 'Student', assignments.student)}
          </fieldset>
          <button class="primary">Save assignments</button>
        </form>
      </section>
      <section class="card section-card">
        <h2>University allowance</h2>
        <div class="budget-number">${remaining}</div>
        <p class="muted">Model requests remaining for Statistics</p>
        <form id="allowance-form">
          <label for="remaining">Set remaining requests</label>
          <div class="inline-form"><input id="remaining" name="remaining" type="number" value="${remaining}" min="0" step="1" required><button class="primary">Set allowance</button></div>
        </form>
      </section>
    </div>
  </div>`;
}

function renderActivitySettings(activity) {
  return `<form class="card section-card" id="settings-form" data-id="${activity.id}">
    <h2>${escapeHtml(activity.title)}</h2>
    <label for="mode">Assistance level</label>
    <select id="mode" name="mode">
      ${activity.modes.map(mode => `<option value="${mode}" ${mode === activity.mode ? 'selected' : ''}>${helpNames[mode]}</option>`).join('')}
    </select>
    <fieldset><legend>Course materials</legend>
      ${state.sourceTitles.filter(source => state.profile.sourceIds.includes(source.id)).map(source =>
        checkbox('sources', source.id, source.title, activity.sourceIds.includes(source.id))).join('')}
    </fieldset>
    <fieldset><legend>Tools</legend>
      ${state.profile.tools.map(tool => checkbox('tools', tool, toolNames[tool], activity.tools.includes(tool))).join('')}
    </fieldset>
    <button class="primary">Save activity settings</button>
  </form>`;
}

function renderRelease() {
  return `<section class="card section-card">
    <h2>Official solution</h2>
    <p class="muted">Manage Moodle visibility for each enrolled student.</p>
    ${state.releases.map(student => `<div class="release-row">
      <div><strong>${escapeHtml(student.name)}</strong><small class="muted">${student.released ? 'Released' : 'Hidden from student'}</small></div>
      <button class="secondary" data-release="${student.id}" data-status="${student.released}">${student.released ? 'Withdraw' : 'Release'}</button>
    </div>`).join('')}
  </section>`;
}

function renderSummary() {
  return `<section class="card section-card">
    <h2>Weighted averages lab · Topic summary</h2>
    <p class="muted">Aggregate observations from lab questions and attempts.</p>
    <div class="table-scroll"><table>
      <thead><tr><th scope="col">Topic</th><th scope="col">Recurring question</th><th scope="col">Questions</th><th scope="col">Common error</th><th scope="col">Errors</th></tr></thead>
      <tbody>${summary.map(row => `<tr><th scope="row">${escapeHtml(row.topic)}</th><td>${escapeHtml(row.question)}</td>
        <td class="count">${row.questions}</td><td>${escapeHtml(row.error)}</td><td class="count">${row.errors}</td></tr>`).join('')}</tbody>
    </table></div>
  </section>`;
}

function activityNav() {
  return `<nav class="activity-list" aria-label="Course activities">
    ${state.activities.map(activity => `<a href="/courses/statistics/${activity.id}" data-activity="${activity.id}" ${activity.id === activityId ? 'aria-current="page"' : ''}>
      <span class="activity-icon ${activity.id}" aria-hidden="true">${activity.id === 'lecture' ? '≡' : '∑'}</span>
      <span><small>${activity.id === 'lecture' ? 'Lecture' : 'Graded lab'}</small><strong>${escapeHtml(activity.title)}</strong></span>
    </a>`).join('')}
  </nav>`;
}

function renderInstructor(activity) {
  return `<div class="workspace">
    ${heading('STAT 101 · Instructor', 'Statistics')}
    <div class="tabs" aria-label="Instructor views">
      <button data-view="settings" aria-pressed="${instructorView === 'settings'}">Activity settings</button>
      <button data-view="summary" aria-pressed="${instructorView === 'summary'}">Lab summary</button>
    </div>
    ${instructorView === 'summary' ? renderSummary() : `<div class="course-layout">
      <aside class="course-sidebar">
        ${activityNav()}
        <dl class="details"><div><dt>Approved model</dt><dd><code>${escapeHtml(state.model)}</code></dd></div>
          <div><dt>Course allowance</dt><dd>${state.remaining} requests remaining</dd></div></dl>
      </aside>
      <div class="stack">${renderActivitySettings(activity)}${activity.id === 'lab' ? renderRelease() : ''}</div>
    </div>`}
  </div>`;
}

function renderConversation(activity) {
  const allowed = new Set(activity.sources.map(source => source.id));
  const turns = (conversations.get(activity.id) ?? []).filter(turn =>
    !turn.dependsOn?.some(id => !allowed.has(id)));
  return turns.map(turn => `<article class="turn ${turn.type}">
    <p class="turn-label">${{ user: 'You', assistant: 'Course assistant', error: 'Request unavailable' }[turn.type]}</p>
    <p class="turn-text">${escapeHtml(turn.text)}</p>
    ${turn.sources?.length ? '<ul class="source-list">' + turn.sources.map(source =>
      `<li><a href="${escapeHtml(source.href)}" target="_blank" rel="noopener">${escapeHtml(source.title)} ↗</a></li>`).join('') + '</ul>' : ''}
    ${turn.trace?.length ? renderTrace(turn.trace) : ''}
  </article>`).join('');
}

function renderTrace(trace) {
  const count = trace.filter(event => event.kind === 'model').length;
  return `<details class="run-trace"><summary>${count} model ${count === 1 ? 'step' : 'steps'}</summary><ol>
    ${trace.map(event => {
      const label = event.kind === 'model'
        ? 'Model request ' + event.step + (event.tokens === undefined ? '' : ' · ' + event.tokens + ' tokens')
        : event.name + ' · ' + (event.status === 'ok' ? 'Executed' : 'Denied') + (event.message ? ' · ' + event.message : '');
      return '<li>' + escapeHtml(label) + '</li>';
    }).join('')}
  </ol></details>`;
}

function renderStudent(activity) {
  const busy = pending.has(activity.id);
  const modelUnavailable = state.modelMode === 'unavailable';
  const hasTurns = Boolean(conversations.get(activity.id)?.length);
  const suggestions = activity.comparison ? ['Compare my attempt with the official solution.', ...examples.lab] : examples[activity.id];
  const help = activity.comparison ? 'Hints, feedback and solution comparison' : helpNames[activity.mode];
  return `<div class="workspace">
    ${heading('STAT 101 · Moodle', 'Statistics')}
    <div class="course-layout">
      <aside class="course-sidebar">
        ${activityNav()}
        <div class="sidebar-section"><h2>Available tools</h2>
          ${activity.tools.length ? `<ul>${activity.tools.map(tool => '<li>' + toolNames[tool] + '</li>').join('')}</ul>` : '<p>None enabled</p>'}
        </div>
        <div class="sidebar-section"><h2>Course materials</h2>
          ${activity.sources.length ? `<ul>${activity.sources.map(source =>
            `<li><a href="${escapeHtml(source.href)}" target="_blank" rel="noopener">${escapeHtml(source.title)} ↗</a></li>`).join('')}</ul>` : '<p>No materials available</p>'}
        </div>
      </aside>
      <section class="card assistant" aria-labelledby="activity-title">
        <header class="assistant-heading">
          <div><p class="eyebrow">${activity.id === 'lecture' ? 'Lecture' : 'Graded lab'}</p><h2 id="activity-title">${escapeHtml(activity.title)}</h2></div>
          <span class="pill">${help}</span>
        </header>
        <div class="thread" role="log" aria-label="Course assistant conversation">
          ${renderConversation(activity) || `<div class="empty-thread">
            <h3>Ask the course assistant</h3>
            <p>${activity.id === 'lecture' ? 'Explore how weights change the contribution of each score.' : 'Show your calculation to get feedback on your approach.'}</p>
            <div class="suggestions">${suggestions.map(text => `<button type="button" class="suggestion" data-suggest="${escapeHtml(text)}">${escapeHtml(text)}</button>`).join('')}</div>
          </div>`}
          ${busy ? '<p class="thinking" role="status">Preparing a response…</p>' : ''}
        </div>
        <form class="composer" id="chat-form">
          ${hasTurns && activity.comparison ? '<button class="suggestion follow-up" type="button" data-suggest="Compare my attempt with the official solution.">Compare with the official solution</button>' : ''}
          <label class="sr-only" for="message">Message the course assistant</label>
          <div class="composer-row"><textarea id="message" name="message" maxlength="2000" placeholder="Ask about this activity…" rows="2" required ${busy || modelUnavailable ? 'disabled' : ''}></textarea>
            <button class="primary" ${busy || modelUnavailable ? 'disabled' : ''}>Send</button></div>
          ${modelUnavailable ? '<small>The server needs TELIT_API_KEY to start the assistant.</small>' : ''}
          <small>${state.remaining} university-funded requests remaining</small>
        </form>
      </section>
    </div>
  </div>`;
}

function render() {
  const actor = state.actor;
  const modelLabel = state.modelMode === 'telit' ? 'University model' : 'Model unavailable';
  accountBar.innerHTML = `<span class="model-status"><span aria-hidden="true"></span>${modelLabel}</span>`
    + (actor ? `<span class="account-name">${escapeHtml(actor.name)}</span><button type="button" class="sign-out" data-signout>Sign out</button>` : '');
  if (!actor) main.innerHTML = renderSignIn();
  else if (actor.role === 'administrator') main.innerHTML = renderAdmin();
  else if (!state.activities) {
    const message = state.enrolled ? 'An administrator needs to assign the Statistics profile to this role.' : 'This account is not enrolled in Statistics.';
    main.innerHTML = `<div class="workspace">${heading('STAT 101 · Moodle', 'Course access', message)}
      <button type="button" class="secondary" data-refresh>Refresh access</button></div>`;
  } else {
    const activity = state.activities.find(item => item.id === activityId);
    main.innerHTML = actor.role === 'instructor' ? renderInstructor(activity) : renderStudent(activity);
    const thread = main.querySelector('.thread');
    if (thread) thread.scrollTop = thread.scrollHeight;
  }
}

function changeActivity(id) {
  activityId = id;
  instructorView = 'settings';
  history.pushState(null, '', '/courses/statistics/' + id);
  render();
}

document.addEventListener('click', async event => {
  const control = event.target.closest('button, [data-activity]');
  if (!control) return;
  const { account, activity, view, release, status, suggest } = control.dataset;
  if (activity && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
  try {
    if (account) {
      state = await api('session', { accountId: account });
      sessionVersion += 1;
      render();
    } else if ('signout' in control.dataset) {
      state = await api('signout', {});
      sessionVersion += 1;
      conversations.clear();
      pending.clear();
      instructorView = 'settings';
      activityId = 'lecture';
      history.replaceState(null, '', '/');
      render();
    } else if (activity) {
      event.preventDefault();
      changeActivity(activity);
      state = await api('state');
      render();
    } else if (view) {
      if (view === 'summary') summary = (await api('summary')).topics;
      instructorView = view;
      render();
    } else if (release) {
      state = await api('release', { studentId: release, released: status === 'false' });
      render();
      notify(status === 'false' ? 'Solution released in Moodle.' : 'Solution withdrawn in Moodle.');
    } else if (suggest) {
      const input = document.querySelector('#message');
      input.value = suggest;
      input.focus();
    } else if ('refresh' in control.dataset) {
      state = await api('state');
      render();
    }
  } catch (error) {
    notify(error.message, true);
  }
});

async function chat(message) {
  const currentActivity = activityId;
  if (!message.trim() || pending.has(currentActivity)) return;
  const version = sessionVersion;
  const turns = conversations.get(currentActivity) ?? [];
  turns.push({ type: 'user', text: message });
  conversations.set(currentActivity, turns);
  pending.add(currentActivity);
  render();
  try {
    const reply = await api('activities/' + currentActivity + '/chat', { message });
    if (sessionVersion !== version) return;
    state.remaining = reply.remaining;
    turns.push({ type: 'assistant', text: reply.answer, sources: reply.sources, dependsOn: reply.dependsOn, trace: reply.trace });
  } catch (error) {
    turns.push({ type: 'error', text: error.message });
  }
  if (sessionVersion === version) {
    try {
      const updated = await api('state');
      if (sessionVersion === version) state = updated;
    } catch (error) {
      notify(error.message, true);
    }
    if (sessionVersion === version) {
      pending.delete(currentActivity);
      render();
      if (activityId === currentActivity) document.querySelector('#message')?.focus();
    }
  }
}

document.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  const values = new FormData(form);
  if (form.id === 'chat-form') return chat(values.get('message') ?? '');
  try {
    if (form.id === 'profile-form') {
      const roles = values.getAll('roles');
      state = await api('profile', { instructor: roles.includes('instructor'), student: roles.includes('student') });
      notify('Profile assignments saved.');
    } else if (form.id === 'allowance-form') {
      state = await api('allowance', { remaining: Number(values.get('remaining')) });
      notify('Course allowance updated.');
    } else if (form.id === 'settings-form') {
      state = await api('activities/' + form.dataset.id + '/settings', {
        mode: values.get('mode'), tools: values.getAll('tools'), sourceIds: values.getAll('sources'),
      });
      notify('Activity settings saved.');
    }
    render();
  } catch (error) {
    notify(error.message, true);
  }
});

window.addEventListener('popstate', () => {
  activityId = location.pathname.endsWith('/lab') ? 'lab' : 'lecture';
  render();
});

try {
  state = await api('state');
  render();
} catch (error) {
  main.textContent = error.message;
}
