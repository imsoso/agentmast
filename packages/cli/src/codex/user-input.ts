export type CodexQuestion = {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: Array<{ label: string; description: string }> | null;
};

type Obj = Record<string, unknown>;
function object(value: unknown): Obj | undefined { return value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : undefined; }
function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value);
}

/** Unknown, nonblocking or ambiguous question formats are deliberately unsupported. */
export function parseCodexQuestions(value: unknown): CodexQuestion[] | undefined {
  const params = object(value);
  if (!params || params.isBlocking !== true || !Array.isArray(params.questions) || params.questions.length < 1 || params.questions.length > 4) return;
  const result: CodexQuestion[] = [];
  const ids = new Set<string>();
  for (const raw of params.questions) {
    const q = object(raw);
    if (!q || Object.keys(q).some(key => !['id', 'header', 'question', 'isOther', 'isSecret', 'options'].includes(key))
      || !validId(q.id) || ids.has(q.id) || typeof q.header !== 'string' || q.header.length > 200
      || typeof q.question !== 'string' || !q.question.trim() || q.question.length > 2000
      || typeof q.isOther !== 'boolean' || typeof q.isSecret !== 'boolean'
      || (q.options !== null && !Array.isArray(q.options))) return;
    ids.add(q.id);
    let options: CodexQuestion['options'] = null;
    if (Array.isArray(q.options)) {
      if (q.options.length < 1 || q.options.length > 10) return;
      options = [];
      const labels = new Set<string>();
      for (const rawOption of q.options) {
        const option = object(rawOption);
        if (!option || Object.keys(option).some(key => !['label', 'description'].includes(key))
          || typeof option.label !== 'string' || !option.label.trim() || option.label.length > 200 || labels.has(option.label)
          || typeof option.description !== 'string' || option.description.length > 1000) return;
        labels.add(option.label);
        options.push({ label: option.label, description: option.description });
      }
    }
    result.push({ id: q.id, header: q.header, question: q.question, isOther: q.isOther, isSecret: q.isSecret, options });
  }
  return result;
}

/** Constructs exactly the upstream answer format, without retaining answer values. */
export function codexAnswers(questions: CodexQuestion[], input: unknown): { answers: Record<string, { answers: string[] }> } | undefined {
  const source = object(input);
  if (!source || Object.keys(source).length !== questions.length) return;
  const answers: Record<string, { answers: string[] }> = Object.create(null);
  for (const question of questions) {
    if (!Object.hasOwn(source, question.id)) return;
    const value = source[question.id];
    if (typeof value !== 'string' || !value.trim() || value.length > 2000) return;
    if (question.options && !question.isOther && !question.options.some(option => option.label === value)) return;
    answers[question.id] = { answers: [value] };
  }
  return { answers };
}
