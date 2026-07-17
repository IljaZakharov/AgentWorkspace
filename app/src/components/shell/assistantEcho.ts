export function isLikelyAssistantEcho(transcript: string, assistantText: string) {
  const normalize = (value: string) => value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  const heard = normalize(transcript);
  const spoken = normalize(assistantText);
  if (!heard || !spoken) return false;
  if (heard.length < 12) return heard === spoken;
  return spoken.includes(heard) || heard.includes(spoken);
}
