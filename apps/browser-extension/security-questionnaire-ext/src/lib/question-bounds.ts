import type { DetectedQuestion } from './types';

// Keeps a page-supplied sync well under the chrome.storage.session quota
// (10 MB), so a page cannot make the queue save fail.
export const MAX_SYNCED_QUESTIONS = 1000;
export const MAX_QUESTION_CHARS = 1000;
export const MAX_VALUE_CHARS = 1000;
const MAX_ID_CHARS = 200;
const MAX_TAG_CHARS = 40;

export function boundQuestionText(question: string): string {
  return question.slice(0, MAX_QUESTION_CHARS);
}

export function boundDetectedQuestions(
  questions: DetectedQuestion[],
): DetectedQuestion[] {
  return questions
    .filter((question) => question.id.length <= MAX_ID_CHARS)
    .slice(0, MAX_SYNCED_QUESTIONS)
    .map((question) => ({
      id: question.id,
      question: boundQuestionText(question.question),
      value: question.value.slice(0, MAX_VALUE_CHARS),
      isEmpty: question.isEmpty,
      tag: question.tag.slice(0, MAX_TAG_CHARS),
    }));
}

export function isSameQuestion(params: {
  detected: string;
  expected: string;
}): boolean {
  return boundQuestionText(params.detected).trim() === params.expected.trim();
}
