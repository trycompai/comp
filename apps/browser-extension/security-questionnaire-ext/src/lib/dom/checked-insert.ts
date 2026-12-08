import { isSameQuestion } from '../question-bounds';
import type { InsertAnswerRequest } from '../types';
import { insertAnswerIntoField } from './field-actions';
import type { FieldCandidate, WritableField } from './field-detection';

// Field ids are page-settable, so a field gets an answer only while it still
// asks the question the answer was approved for.
export function insertCheckedAnswers(params: {
  answers: InsertAnswerRequest[];
  findCandidate(fieldId: string): FieldCandidate | null;
  onInserted(fieldId: string): void;
}): { ok: true; insertedCount: number; failedIds: string[] } {
  const failedIds: string[] = [];
  for (const answer of params.answers) {
    const candidate = params.findCandidate(answer.fieldId);
    if (!candidate || !canInsert({ candidate, answer })) {
      failedIds.push(answer.fieldId);
      continue;
    }
    insertAnswerIntoField({ field: candidate.element, answer: answer.answer });
    flashField(candidate.element);
    params.onInserted(answer.fieldId);
  }
  return {
    ok: true,
    insertedCount: params.answers.length - failedIds.length,
    failedIds,
  };
}

function canInsert(params: {
  candidate: FieldCandidate;
  answer: InsertAnswerRequest;
}): boolean {
  if (params.answer.question === undefined) return false;
  return isSameQuestion({
    detected: params.candidate.question,
    expected: params.answer.question,
  });
}

export function flashField(field: WritableField): void {
  field.classList.add('comp-sq-flash');
  window.setTimeout(() => field.classList.remove('comp-sq-flash'), 900);
}
