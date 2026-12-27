import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
export default { root: here, publicDir: path.join(here, 'public'), resolve: { alias: { '@': path.resolve(here, '../..') } }, esbuild: { jsx: 'automatic' }, server: { port: 5199, strictPort: true, fs: { strict: false } } };
