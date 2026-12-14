// tsc does not copy the icons: put each node's SVG next to its compiled file.
import { copyFileSync, mkdirSync } from 'node:fs';
for (const [from, to] of [
  ['nodes/Camly/camly.svg', 'dist/nodes/Camly/camly.svg'],
  ['nodes/CamlyTrigger/camly.svg', 'dist/nodes/CamlyTrigger/camly.svg'],
  ['nodes/Camly/camly.svg', 'dist/credentials/camly.svg'],
]) {
  mkdirSync(to.replace(/\/[^/]+$/, ''), { recursive: true });
  copyFileSync(from, to);
}
