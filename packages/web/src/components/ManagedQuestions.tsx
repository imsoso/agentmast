import { useState } from 'react';

type Question = { id: string; header: string; question: string; isOther: boolean; isSecret: boolean; options: Array<{ label: string; description: string }> | null };
export type ManagedInput = { id: string; threadId: string; status: 'pending' | 'submitting' | 'expiring'; questions: Question[] };

export function ManagedQuestions({ request, busy, onAnswer }: { request: ManagedInput; busy: boolean; onAnswer: (answers: Record<string, string>) => Promise<void> }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const ready = request.questions.every(question => !!answers[question.id]?.trim());
  return <form className="space-y-3 rounded border border-sky-500 p-3" onSubmit={event => {
    event.preventDefault();
    if (ready && !busy && request.status === 'pending') void onAnswer(answers).then(() => setAnswers({})).catch(() => {});
  }}>
    <strong>Codex question · {request.status}</strong>
    {request.questions.map(question => <fieldset key={question.id} className="space-y-2">
      <legend className="font-medium">{question.header && `${question.header}: `}{question.question}</legend>
      {question.options && !question.isSecret && question.options.map(option => <label key={option.label} className="flex gap-2">
        <input type="radio" name={`${request.id}-${question.id}`} checked={answers[question.id] === option.label}
          onChange={() => setAnswers(previous => ({ ...previous, [question.id]: option.label }))} />
        <span>{option.label}{option.description && <span className="block text-xs text-zinc-400">{option.description}</span>}</span>
      </label>)}
      {question.isSecret && question.options && <ul className="text-xs text-zinc-400">{question.options.map(option => <li key={option.label}>{option.label}{option.description && ` — ${option.description}`}</li>)}</ul>}
      {(question.isSecret || !question.options || question.isOther) && <input type={question.isSecret ? 'password' : 'text'} autoComplete="off" maxLength={2000} aria-label={question.question}
        placeholder={question.options && !question.isSecret ? 'Other answer' : 'Answer'} value={question.options?.some(option => option.label === answers[question.id]) && !question.isSecret ? '' : answers[question.id] ?? ''}
        className="w-full rounded bg-zinc-900 p-2" onChange={event => setAnswers(previous => ({ ...previous, [question.id]: event.target.value }))} />}
    </fieldset>)}
    <button disabled={busy || !ready || request.status !== 'pending'} className="rounded bg-sky-800 px-3 py-1 disabled:opacity-40">Send answer</button>
  </form>;
}
