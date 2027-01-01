/**
 * Puts a skill command in front of what the user has already typed, replacing any earlier command.
 * `example` is only used when there is no text to keep.
 */
export function fillSkillCommand(current: string, slashCommand: string, example = ''): string {
  const typed = current.replace(/^\s*\/\S*\s*/, '').trim();
  return `${slashCommand} ${typed || example}`;
}
