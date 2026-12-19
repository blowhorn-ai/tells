// Integer 1 matches schemas/v1/. Bump it only when the report or check schema breaks.
// It lives outside src/worker.js because workerd accepts only handlers (functions or handler objects) as named
// exports of the Worker's main module; a constant exported there stops wrangler dev from starting.
export const SCHEMA_VERSION = 1;
