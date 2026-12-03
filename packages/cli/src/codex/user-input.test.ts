import { describe, expect, it } from 'vitest';
import { codexAnswers, parseCodexQuestions } from './user-input.js';

const question = { id: 'choice', header: 'Choose', question: 'Which?', isOther: false, isSecret: false, options: [{ label: 'A', description: 'Option A' }, { label: 'B', description: 'Option B' }] };
const secret = { id: 'secret', header: 'Secret', question: 'Value?', isOther: true, isSecret: true, options: null };

describe('Codex structured questions', () => {
  it('validates each ID and constructs the protocol answer without joining values', () => {
    const questions = parseCodexQuestions({ isBlocking: true, questions: [question, secret] })!;
    const result = codexAnswers(questions, { choice: 'A', secret: 'fixture-secret' });
    expect(JSON.parse(JSON.stringify(result))).toEqual({ answers: { choice: { answers: ['A'] }, secret: { answers: ['fixture-secret'] } } });
    expect(codexAnswers(questions, { choice: 'C', secret: 'x' })).toBeUndefined();
    expect(codexAnswers(questions, { choice: 'A' })).toBeUndefined();
    expect(codexAnswers(questions, { choice: 'A', secret: 'x', extra: 'x' })).toBeUndefined();
  });
  it('rejects nonblocking, ambiguous, unknown and dangerous questions', () => {
    expect(parseCodexQuestions({ isBlocking: false, questions: [question] })).toBeUndefined();
    expect(parseCodexQuestions({ questions: [question] })).toBeUndefined();
    expect(parseCodexQuestions({ isBlocking: true, questions: [question, question] })).toBeUndefined();
    expect(parseCodexQuestions({ isBlocking: true, questions: [{ ...question, id: '__proto__' }] })).toBeUndefined();
    expect(parseCodexQuestions({ isBlocking: true, questions: [{ ...question, unknown: true }] })).toBeUndefined();
  });
});
