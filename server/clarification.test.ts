import test from "node:test";
import assert from "node:assert/strict";
import { uniqueClarifyingQuestions } from "../shared/clarification";

test("duplicate question IDs stay distinct, deterministic, and collision-free", () => {
  const questions = [
    { id: "q1", question: "What is your role?" },
    { id: "q1", question: "What outcome do you want?" },
    { id: "question-2", question: "What is your jurisdiction?" },
  ];
  const normalized = uniqueClarifyingQuestions(questions);
  assert.equal(new Set(normalized.map(question => question.id)).size, 3);
  assert.equal(normalized[0].id, "q1");
  assert.equal(normalized[2].id, "question-2");
  assert.deepEqual(uniqueClarifyingQuestions(questions), normalized);
  assert.deepEqual(uniqueClarifyingQuestions(normalized), normalized);
  assert.equal(questions[1].id, "q1", "normalization should not mutate saved data");
  const answers = Object.fromEntries(normalized.map((question, index) => [question.id, `answer-${index}`]));
  assert.deepEqual(normalized.map(question => answers[question.id]), ["answer-0", "answer-1", "answer-2"]);
});
