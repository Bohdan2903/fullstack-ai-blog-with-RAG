import { fileURLToPath } from 'node:url';

// Paths are resolved from this file, not from the directory the server is started in, so
// `node src/index.ts`, npm scripts, tests and the Docker image (WORKDIR /app) agree.
export const ROOT_DIR = fileURLToPath(new URL('../../', import.meta.url));

// Uploaded pictures (local disk storage). The Docker image and compose files mount a volume here.
export const STATIC_DIR = fileURLToPath(new URL('../../static/', import.meta.url));
