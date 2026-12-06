import { describe, it, expect } from 'vitest';
import { askUserQuestionInputSchema, preToolUseHookSchema } from '../driver-hooks.js';

describe('askUserQuestionInputSchema', () => {
  it('parses a valid AskUserQuestion input', () => {
    const input = {
      questions: [
        {
          question: 'Which track next?',
          header: 'Next',
          options: [{ label: 'Track 2', description: 'Usage gate' }, { label: 'Stop' }],
          multiSelect: false,
        },
      ],
    };
    expect(askUserQuestionInputSchema.parse(input).questions[0]?.options).toHaveLength(2);
  });

  it('rejects empty questions', () => {
    expect(askUserQuestionInputSchema.safeParse({ questions: [] }).success).toBe(false);
  });

  it('rejects a question without options', () => {
    expect(askUserQuestionInputSchema.safeParse({ questions: [{ question: 'Q?' }] }).success).toBe(
      false,
    );
  });
});

describe('preToolUseHookSchema', () => {
  it('rejects a payload without tool_name', () => {
    const r = preToolUseHookSchema.safeParse({
      session_id: '11111111-1111-4111-8111-111111111111',
      tool_input: {},
    });
    expect(r.success).toBe(false);
  });

  it('parses a payload and keeps extra fields', () => {
    const r = preToolUseHookSchema.parse({
      session_id: '11111111-1111-4111-8111-111111111111',
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
      cwd: '/x',
    });
    expect(r.tool_name).toBe('Bash');
    expect(r.cwd).toBe('/x');
  });
});
