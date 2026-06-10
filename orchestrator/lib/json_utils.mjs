export function extractJsonFromText(text) {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('Expected JSON output but got empty text');
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    // continue
  }

  const objectStart = trimmed.indexOf('{');
  const arrayStart = trimmed.indexOf('[');
  const starts = [objectStart, arrayStart].filter(index => index >= 0).sort((a, b) => a - b);
  for (const start of starts) {
    for (let end = trimmed.length; end > start; end -= 1) {
      const candidate = trimmed.slice(start, end).trim();
      if (!candidate) continue;
      try {
        return JSON.parse(candidate);
      } catch {
        // keep trying
      }
    }
  }

  throw new Error(`Unable to parse JSON from text: ${trimmed.slice(0, 400)}`);
}
