import { defineConfig } from 'vite'; import react from '@vitejs/plugin-react'; import { resolve } from 'node:path';
export default defineConfig({ plugins:[react()], base:'./',
  build:{ outDir: resolve(__dirname,'../extension'), emptyOutDir:false,
    rollupOptions:{ input:{ popup: resolve(__dirname,'popup.html'), options: resolve(__dirname,'options.html') } } } });
