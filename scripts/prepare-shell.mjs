// Claerbout 0.2.23 only writes UTF-8. Until the shared shell ships PNG
// writes, adapt Knuth's installed dependency (also copied by package.mjs).
// Keep the shell's existing path checks and atomic replacement.
import { readFileSync, writeFileSync } from 'node:fs';

const main = new URL('../node_modules/claerbout/main.js', import.meta.url);
const source = readFileSync(main, 'utf8');
const guard = "if (typeof text !== 'string') return { error: 'text must be a string' };";
const dispatch = 'return FileOps.write(message.path, message.text);';
if (!source.includes('message.png ?? message.text')) {
  if (!source.includes(guard) || !source.includes(dispatch)) {
    throw new Error('Claerbout file writes changed. Check PNG support before packaging Knuth.');
  }
  const patched = source
    .replace(guard, `const png = file.endsWith('.png') && text instanceof Uint8Array &&
      Buffer.from(text.buffer, text.byteOffset, text.byteLength).subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    if (typeof text !== 'string' && !png) return { error: 'expected text or PNG bytes' };`)
    .replace(dispatch, 'return FileOps.write(message.path, message.png ?? message.text);');
  writeFileSync(main, patched);
}
