import { it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { createAutomationRegistry } from '../editor/core/automation';
import { classifyCommand } from '../editor/core/automation/paletteForms';
it('dump', () => {
  const lines: string[] = [];
  for (const c of createAutomationRegistry().schema()) {
    const req = c.args.required ?? [];
    const props = Object.entries(c.args.properties ?? {}).map(([k, s]: [string, any]) => `${req.includes(k) ? '*' : ''}${k}:${s.enum ? 'enum' : Array.isArray(s.type) ? s.type.join('|') : s.type ?? '?'}${s.type === 'array' ? '<' + (s.items?.type ?? '?') + '>' : ''}`);
    lines.push(`${classifyCommand(c).padEnd(6)} ${c.name} (${props.join(', ')})`);
  }
  writeFileSync('C:/Users/nithi/AppData/Local/Temp/regdump.txt', lines.join('\n'));
});
