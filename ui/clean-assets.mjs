// Vite writes into ../extension with emptyOutDir:false (manifest etc.
// live there), so old hashed bundles would pile up and the shipped
// extension could keep serving a stale UI. Remove prior generated
// assets before every build; vite regenerates exactly one set.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'assets');
if (fs.existsSync(assets)) {
  for (const f of fs.readdirSync(assets)) {
    if (/^(main|pod-icon-(dark|light))-[\w-]+\.(js|css|png)$/.test(f)) {
      fs.rmSync(path.join(assets, f));
    }
  }
}
