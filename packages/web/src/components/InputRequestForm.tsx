import { useState } from 'react';
import type { InputRequest } from '@agentdeck/shared';

export function InputRequestForm({ request, connected, onAnswer }: {
  request: InputRequest; connected: boolean; onAnswer: (id: string, answers?: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[][]>(() => request.questions.map(() => []));
  const [other, setOther] = useState<string[]>(() => request.questions.map(() => ''));
  const answers = request.questions.map((_, index) => [...selected[index], other[index].trim()].filter(Boolean).join(', '));
  const ready = answers.every(answer => answer.length > 0 && answer.length <= 2000);
  return (
    <form className="mt-4 space-y-4 rounded-xl border border-sky-500/30 bg-sky-500/5 p-4 text-sm" onSubmit={event => {
      event.preventDefault();
      if (connected && ready) onAnswer(request.id, answers);
    }}>
      {request.questions.map((question, index) => (
        <fieldset key={index} className="space-y-2">
          <legend className="font-semibold text-sky-200">{question.question}</legend>
          {question.options.map(option => (
            <label key={option.label} className="flex items-start gap-2 text-zinc-200">
              <input type={question.multiSelect ? 'checkbox' : 'radio'} name={`${request.id}-${index}`} checked={selected[index].includes(option.label)}
                onChange={event => {
                  const checked = event.target.checked;
                  setSelected(current => current.map((value, i) => i !== index ? value : question.multiSelect
                    ? checked ? [...value, option.label] : value.filter(label => label !== option.label) : [option.label]));
                  if (!question.multiSelect) setOther(current => current.map((value, i) => i === index ? '' : value));
                }} />
              <span>{option.label}{option.description && <span className="block text-xs text-zinc-400">{option.description}</span>}</span>
            </label>
          ))}
          <label className="block text-xs text-zinc-400">Other answer
            <input className="mt-1 w-full rounded border border-zinc-700 bg-zinc-900 p-2 text-sm text-zinc-100" value={other[index]} maxLength={2000}
              onChange={event => { const value = event.target.value; setOther(current => current.map((item, i) => i === index ? value : item));
                if (!question.multiSelect && value) setSelected(current => current.map((item, i) => i === index ? [] : item)); }} />
          </label>
        </fieldset>
      ))}
      <div className="flex gap-2">
        <button className="deck-button deck-button-approve" disabled={!connected || !ready}>Send answer</button>
        <button type="button" className="deck-button" disabled={!connected} onClick={() => onAnswer(request.id)}>Use Claude Code</button>
      </div>
    </form>
  );
}
