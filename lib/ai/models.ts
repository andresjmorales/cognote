/**
 * The model each provider is asked for, in one place because providers retire
 * models on their own schedule. Last checked December 2026:
 *   https://developers.openai.com/api/docs/deprecations
 *   https://platform.claude.com/docs/en/about-claude/model-deprecations
 *
 * A self-hosted install can switch models without waiting for a release by
 * setting the environment variable.
 */
const AI_MODELS = {
  openai: { env: "COGNOTE_OPENAI_MODEL", model: "gpt-6-luna" },
  anthropic: { env: "COGNOTE_ANTHROPIC_MODEL", model: "claude-haiku-5-5" },
} as const;

export type AiModelProvider = keyof typeof AI_MODELS;

export function aiModel(provider: AiModelProvider): string {
  const { env, model } = AI_MODELS[provider];
  return process.env[env]?.trim() || model;
}

export function aiModelEnvVar(provider: AiModelProvider): string {
  return AI_MODELS[provider].env;
}
