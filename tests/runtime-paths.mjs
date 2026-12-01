import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const configured = process.env.CCV_RUN_ROOT;
if (configured) assert(path.isAbsolute(configured), 'CCV_RUN_ROOT must be absolute.');
export const runtimeRoot = path.resolve(configured || path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'CodexContextViewer-Dev'));
assert.notEqual(runtimeRoot, path.parse(runtimeRoot).root, 'Use a dedicated Viewer runtime.');

export function pathBelow(base, candidate) {
  const relative = path.relative(base, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export async function fixtureOutput(candidate) {
  const output = path.resolve(candidate);
  assert(pathBelow(runtimeRoot, output), 'Fixture output must stay inside the Viewer runtime.');
  if (process.env.USERPROFILE) {
    const hostStore = path.join(process.env.USERPROFILE, '.codex');
    assert(output !== hostStore && !pathBelow(hostStore, output), 'Fixture output must stay outside the host data store.');
  }
  for (let current = output;; current = path.dirname(current)) {
    try { assert(!(await fs.lstat(current)).isSymbolicLink(), 'Fixture output cannot traverse links.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (current === path.dirname(current)) break;
  }
  return output;
}
