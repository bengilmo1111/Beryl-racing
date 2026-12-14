import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

// Relative base ('./') so the built asset URLs resolve correctly BOTH ways:
//   • directly at https://beryl-racing.vercel.app/   (project root), and
//   • via the gateway at https://gilmore.games/beryl-racing/  (which strips the
//     /beryl-racing prefix before proxying to this project).
//
// An absolute base like '/beryl-racing/' only works through the gateway and
// 404s at the project root; an absolute '/' only works at the root and breaks
// through the gateway. Relative paths satisfy both, as long as the page is
// served with a trailing slash (the directory card links to /beryl-racing/).
// See PRD.md §11 and gilmore-directory/docs/ADDING_A_GAME.md ("prefer relative
// paths").
export default defineConfig(() => ({
  base: './',
  // The race renderer is lazy. Discover its loaders before the first lap so
  // Vite won't reload a running game when it first encounters these imports.
  optimizeDeps: { include: ['three/addons/loaders/GLTFLoader.js', 'three/addons/utils/BufferGeometryUtils.js'] },
  define: { __BUILD_SHA__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || 'development') },
  plugins: [{
    name: 'publish-game-manifest',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'game-manifest.json',
        source: readFileSync(new URL('./game-manifest.json', import.meta.url), 'utf8') });
    },
  }],
  build: {
    outDir: 'dist',
    target: 'es2019',
  },
}));
