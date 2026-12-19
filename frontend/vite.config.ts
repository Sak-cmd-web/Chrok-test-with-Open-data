import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Relative base keeps the build working from any hosting path.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    sourcemap: false,
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    modulePreload: {
      // Never preload MapPage, MapLibre, or secondary auth screens in the initial HTML so signed-out loads stay lean.
      resolveDependencies: (filename, deps) =>
        filename.endsWith('.html')
          ? deps.filter((dep) => !dep.includes('maplibre') && !dep.includes('MapPage') && !dep.includes('auth-screens'))
          : deps,
    },
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ },
            { name: 'react-vendor', test: /node_modules[\\/](react|react-dom|scheduler)/ },
            {
              name: 'auth-screens',
              test: /src[\\/]pages[\\/]LoginPage[\\/](screens|components[\\/](Field|GoogleDialog|OtpInput|PasswordStrength|ScreenSection|Segment|StatusBanner))/,
            },
          ],
        },
      },
    },
  },
});
