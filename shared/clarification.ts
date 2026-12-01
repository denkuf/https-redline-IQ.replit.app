import type { ClarifyingQuestion } from "./schema";

// Preserve existing IDs where possible, while making every question independently answerable.
export function uniqueClarifyingQuestions(questions: ClarifyingQuestion[] = []): ClarifyingQuestion[] {
  const used = new Set<string>();
  const reserved = new Set(questions.map(question => question.id));
  return questions.map((question, index) => {
    let id = question.id || `question-${index + 1}`;
    if (used.has(id)) {
      id = `question-${index + 1}`;
      while (used.has(id) || reserved.has(id)) id += "-";
    }
    used.add(id);
    return { ...question, id };
  });
}
