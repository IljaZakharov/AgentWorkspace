import { describe, expect, it } from 'vitest';
import { extractAvatarCues, sanitizeAssistantVisibleText } from '@/lib/assistantText';

describe('assistant text sanitizer', () => {
  it('removes avatar cue protocol lines from visible/TTS text', () => {
    expect(sanitizeAssistantVisibleText('avatar_cue: {"emotion":"happy"}\nUpload is ready.')).toBe('Upload is ready.');
    expect(sanitizeAssistantVisibleText('```avatar_cue\n{"motion":"wave"}\n```\nHello Ilia')).toBe('Hello Ilia');
  });

  it('keeps normal prose while dropping standalone stage directions', () => {
    expect(sanitizeAssistantVisibleText('(smiles)\nI found the room.\n[thinking]')).toBe('I found the room.');
    expect(sanitizeAssistantVisibleText('(smiles) I found the room. [nods]')).toBe('I found the room.');
    expect(sanitizeAssistantVisibleText('Use (parentheses) in this sentence.')).toBe('Use (parentheses) in this sentence.');
  });

  it('extracts avatar cue diagnostics separately from visible text', () => {
    expect(extractAvatarCues('avatar_cue: {"emotion":"happy"}\nUpload is ready.')).toEqual([
      { kind: 'avatar_cue', payload: '{"emotion":"happy"}' },
    ]);
    expect(extractAvatarCues('```motion\nwave\n```\nHello')).toEqual([
      { kind: 'motion', payload: 'wave' },
    ]);
  });
});
