import type OpenAI from "openai";

export function validateCompletion(response: OpenAI.Chat.Completions.ChatCompletion, json: boolean): string {
  const choice = response.choices?.[0];
  if (!choice || choice.finish_reason !== "stop" || choice.message.refusal) {
    throw new Error(choice?.finish_reason === "length"
      ? "Analysis incomplete: model output was truncated. Please retry."
      : "Analysis incomplete: the AI service did not return a usable assessment.");
  }
  const text = choice.message.content?.trim();
  if (!text) throw new Error("Analysis incomplete: the AI service returned no content. Please retry.");
  if (json) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error("Analysis incomplete: invalid JSON response. Please retry."); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Object.keys(parsed).length) {
      throw new Error("Analysis incomplete: empty assessment. Please retry.");
    }
  }
  return text;
}
