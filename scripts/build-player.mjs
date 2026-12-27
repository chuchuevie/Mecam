// The player build: same app, but the developer tools (Lab) are left out of the page. Used for GitHub Pages and
// the download package; the developer launcher keeps building the full app with `npm run build`.
import { build } from 'vite';
process.env.MECAM_PLAYER = '1';
await build();
