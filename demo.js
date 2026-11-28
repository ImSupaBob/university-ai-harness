export const course = { id: 'statistics', title: 'Statistics', code: 'STAT 101' };

export const accounts = [
  { id: 'admin', name: 'Alex Morgan', role: 'administrator', enrolled: false },
  { id: 'instructor', name: 'Dr. Elena Novak', role: 'instructor', enrolled: true },
  { id: 'student', name: 'Sam Rivera', role: 'student', enrolled: true },
  { id: 'visitor', name: 'Jamie Chen', role: 'student', enrolled: false },
];

export const activities = [
  { id: 'lecture', title: 'Weighted averages', mode: 'worked-examples', modes: ['worked-examples', 'hints'] },
  { id: 'lab', title: 'Weighted averages lab', mode: 'hints', modes: ['hints'] },
];

export const materials = [
  {
    id: 'weighted-averages',
    title: 'Weighted averages · Lecture notes',
    passages: [
      'A weighted average is the sum of the products of each value and its weight, divided by the sum of the weights. When weights differ, the number of observations is not the denominator.',
      'Weighted average worked example: scores of 70 and 90 with weights 1 and 3 give (70 × 1 + 90 × 3) / (1 + 3) = 85.',
    ],
  },
  {
    id: 'official-solution',
    title: 'Official solution · Weighted averages lab',
    passages: [
      'Normalized-weight checkpoint. For scores of 60 and 80 with weights 2 and 3, the weighted sum is 60 × 2 + 80 × 3 = 360. Divide by the total weight, 2 + 3 = 5, to get 72. Dividing by the observation count, 2, yields 180.',
    ],
  },
];

const topicRows = {
  denominator: { topic: 'Denominator', question: 'Which denominator should I use?', error: 'Divided by the observation count' },
  weightedSum: { topic: 'Weighted sum', question: 'When do I multiply by the weights?', error: 'Added scores before applying their weights' },
};

const seededLabWork = [
  { questions: ['denominator', 'weightedSum'], errors: ['denominator'] },
  { questions: ['denominator'], errors: ['denominator', 'weightedSum'] },
  { questions: ['denominator', 'weightedSum'], errors: ['weightedSum'] },
  { questions: ['denominator'], errors: ['denominator'] },
];

export function createDemo() {
  const summary = Object.fromEntries(Object.entries(topicRows).map(([id, row]) =>
    [id, { ...row, questions: 0, errors: 0 }]));
  for (const { questions, errors } of seededLabWork) {
    for (const topic of questions) summary[topic].questions += 1;
    for (const topic of errors) summary[topic].errors += 1;
  }
  return {
    assignments: { instructor: false, student: false },
    remaining: 25,
    settings: new Map(activities.map(activity => [activity.id, {
      mode: activity.mode,
      sourceIds: activity.id === 'lecture' ? ['weighted-averages'] : materials.map(source => source.id),
      tools: activity.id === 'lecture' ? ['course_search'] : ['course_search', 'calculator'],
    }])),
    releases: new Set(),
    summary,
  };
}

export function createMoodle(demo) {
  const index = materials.flatMap(source =>
    source.passages.map((text, number) => ({ sourceId: source.id, anchor: 'passage-' + (number + 1), text })));

  return {
    resolve(accountId) {
      return accounts.find(account => account.id === accountId);
    },
    canOpenCourse(actor) {
      return Boolean(actor?.enrolled);
    },
    canRead(actor, sourceId) {
      return this.canOpenCourse(actor) && materials.some(source => source.id === sourceId)
        && (sourceId !== 'official-solution' || actor.role === 'instructor' || demo.releases.has(actor.id));
    },
    read(sourceId) {
      return index.filter(record => record.sourceId === sourceId);
    },
    search(query, visibleIds) {
      const terms = (query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
        .filter(term => term.length > 2)
        .map(term => term.length > 4 ? term.replace(/s$/, '') : term);
      if (!terms.length) return [];
      return index.filter(record => visibleIds.has(record.sourceId))
        .filter(record => terms.every(term => record.text.toLowerCase().includes(term)))
        .slice(0, 3);
    },
  };
}
