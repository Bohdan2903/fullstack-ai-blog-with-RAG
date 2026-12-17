import { fileURLToPath } from 'node:url';

// Uploaded pictures (local disk storage). The Docker image and the compose files mount a volume
// here. The path is resolved from this file, not from the directory the server was started in, so
// `node src/index.ts`, the npm scripts, the tests and the image (WORKDIR /app) all agree.
export const STATIC_DIR = fileURLToPath(new URL('../../static/', import.meta.url));
