# faust-pwa

The templates of `faust2wasm -pwa` (`assets/standalone/` of
[@orlarey/faustwasm](https://www.npmjs.com/package/@orlarey/faustwasm)
0.25.1-exp.9), with another interface.

The interface is the panel of the run view, `vendor/faust-modular-ui/`, in the
place of `faust-ui` : it draws the graphs. So `create-node.js` makes this panel,
gives it the values of the graphs and fits it to the window, `index-pwa.html`
has no style sheet to load, and `service-worker.js` keeps its modules.

`webapp/pwa-export.js` fills them as `copyWebPWAAssets` does
(`FAUST_DSP_NAME`, `VERSION_DATE`, `FAUST_DSP_PWA`, `FAUST_DSP_VOICES`,
`FAUST_DSP_HAS_EFFECT`)
and adds `faustwasm/index.js` (the one of the page) and the compiled DSP.

| here | in the PWA |
|---|---|
| `index-pwa.html` | `index.html` |
| `index-pwa.js` | `index.js` |
| `faust-pwa.js`, `create-node.js`, `service-worker.js`, `manifest.json`, `icon.png` | same names |
| `../faust-modular-ui/*.js` | `faust-modular-ui/` |

Copyright (C) 2021-2026 GRAME, Centre National de Création Musicale ;
LGPL-2.1 (the license of faustwasm). Update them with faustwasm.
