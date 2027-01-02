# faustcode

A browser-native workbench for the [Faust](https://faust.grame.fr) DSP
language. Edit Faust source with live syntax highlighting, compile in
the page via `libfaust-wasm`, watch the run-time UI, oscilloscope and
spectrum analyser update at every save, and optionally drive the
workflow from an MCP client (Claude Desktop, Claude Code, …) through
a small local Go bridge.

No backend. No Docker. The webapp runs entirely client-side ; only the
optional MCP bridge runs locally on your machine.

## Try it

The latest build is live at **<https://orlarey.github.io/faustcode/>**.

For local development :

```sh
./scripts/serve.py            # serves the repo on http://localhost:8080
# then open http://localhost:8080/webapp/
```

The dev server sends `Cache-Control: no-store` on every response so you
don't have to fight Chrome's ES module cache while iterating.

## Quick tour

- faustcode opens straight on its document (the last one, a shared link, a
  resource of faustmodular) : there is no welcome screen any more (0.28.0).
  The sound starts with the speaker of the Run view, the gesture the browser
  asks for ; it calls softly until the first click. A shared link opened on a
  phone keeps its *Tap to play* (the sound and the motion sensors in one tap).
- Drop a `.dsp` file anywhere on the page, or paste Faust code into the
  empty-state pane.
- The header dropdown switches between five views :
  - **dsp** — live CodeMirror editor (syntax-highlighted Faust, `Cmd/Ctrl-S`
    to compile, click a line number to select that whole line, drag across
    line numbers for multi-line selections)
  - **svg** — block diagram, clickable from the outer `process` down to
    every nested expression
  - **run** — audio engine with the controls on the left, as the front panel
    of a hardware module (faust-modular-ui), the Orbit on the right
    (faust-orbit-ui), polyphony / MIDI selectors, Rec, and an
    oscilloscope + spectrum analyser at the bottom

  (The **signals** and **tasks** views, DOT graphs of the compiled program,
  were removed in 0.14.0: of little use to most users, and libfaust 2.88 to
  2.90 cannot draw the signals graph of recursive programs.)
- **✎** in the header toggles a floating CodeMirror overlay : drag the
  title bar to move, drag the bottom-right corner to resize, position and
  size persist across reloads. The overlay mirrors the dsp-view editor
  keystroke by keystroke (and vice-versa) when both are visible, so you
  can iterate on the code while watching the Run view update underneath
  at every `Cmd/Ctrl-S`.
- **Files** (`spec_documents.md`) : the **File** menu has New file,
  Open… (`Cmd/Ctrl-O`), the recent documents, Save (`Cmd/Ctrl-S`), Save
  as… (`Shift-Cmd/Ctrl-S`), Revert to saved, Rename…, Move to trash and
  Stores…. **Open…** (0.27.0) is one dialog over the volumes : the
  Library (the documents of the browser, searched, and the trash), the
  Disk (Open a file of the device… ; in Chromium, Save writes it back ;
  and the mounted folders, 0.29.0, see below),
  the Stores (their modules, searched) and faustmodular (its scenes, then
  their resources). A click on the origin in the header opens it where the
  document is. **Revert to saved** drops the working copy (●).
- **Stores** (0.17.0, `spec_files_store.md`) : GitHub repositories of
  Faust modules and scenes, the same as in faustmodular (same browser,
  same list : a store followed in one is followed in the other). File ▸
  Stores… follows one ; Open… ▸ Stores lists its modules, and one opens
  as a document with its provenance. A link opens any `.dsp` of
  GitHub : `?file=<its address on GitHub>` (or `?store=owner/repo&file=
  <path>&ref=<commit>`) ; `?store=owner/repo` shows the modules of a
  store. Export ▸ Share offers the link of the store (short, at the commit read)
  for a module unchanged since it was opened.
- **Publishing** (0.18.0) : a click on the *read* badge of a store (File ▸
  Stores…) asks for a token of GitHub (fine-grained, this repository only,
  Contents read and write), checked before it is kept ; faustmodular uses
  it too. Export ▸ Publish publishes the current version of the open
  file as a module of the store, in one commit, the index made again : a
  new module, or a new version of the module it was opened from. It warns
  when someone else published since, offers another name when the path
  holds another module, and refuses a code that does not compile, a
  `.lib`, or a code that imports a `.lib` of faustcode. The link to share
  it, at the commit published, is copied. `⇡` in the header : the file
  changed since the store.
- **Export** (0.22.0, named so in 0.25.0, `spec_partage.md`) : everything
  that leaves faustcode goes through the **Export** button, in four tabs,
  each a verb, for the saved version
  of the open file (unsaved changes are said, not shared), at the voices
  chosen once in the head of the panel :
  - **Share** : a link and its QR code (Projection, Copy link), to play
    the module or to edit its code ; the link of the store for a module
    published and unchanged. *Play* opens `play.html` (0.23.0), never the
    editor : it builds the app of the module on the phone (libfaust, a few
    seconds the first time), installs it at `apps/<name>/` and opens it,
    ready to install ; the same code at the same voices opens at once the
    second time (the fingerprint in its manifest). Old `?code=…&view=run`
    links still open the run view ;
  - **Install** : as an app on this computer ; add to faustmodular (the
    faustmodular button of the header does it too) ;
  - **Download** : `.dsp`, the diagrams, the math documentation, the PWA ;
  - **Publish** : to a store, the module ; or **as an app** (0.24.0) :
    the PWA compiled at the voices of the panel, committed with a
    `.nojekyll` to `apps/<name>/` of the store, and served by GitHub Pages
    at `https://<owner>.github.io/<store>/apps/<name>/`. Enable GitHub
    Pages on the store once (Settings ▸ Pages ▸ Deploy from a branch ▸
    `main` ▸ `/ (root)` ; the repository public) ; faustcode waits for
    the deployment (30 s to 1 min) by reading the fingerprint of the
    manifest served, then Share offers this short link : its QR code
    opens the app at once, without faustcode. The index of the store
    ignores `apps/`. Installed apps update after being closed and opened
    again (the service worker of faustwasm does not `skipWaiting`).

  File only writes : new, open, save, versions, stores to open from. A
  `.lib`, or a code that does not compile, greys what does not apply, and
  says why.
- **Math documentation** (0.19.0) : Export ▸ Download ▸ `<name>-mdoc.zip`
  (English, Français, Deutsch or Italiano) downloads what
  `faust -mdoc -mdlang <lang>` makes for the saved version : `tex/<name>.tex` (the equations of the signals, the controls,
  the block diagram, the listings), `svg/`, `src/` (the sources, the
  libraries and the `.lib` files of faustcode included). The documentator
  of the libfaust of the page does it ; `webapp/mathdoc.js` gives it its
  files (`webapp/vendor/faust-mathdoc/`), escapes the texts Faust copies
  raw into the LaTeX (labels, units, metadata : a `&` stops pdflatex, a
  `%` drops the end of the line, a `_` prints a dot), gives every
  character beyond ASCII to `listings` (which stops on the `π`, `μ`, `≤`
  of the comments of the libraries) and to `inputenc` (accents, Greek,
  mathematics ; emoji and the like are printed as `[U+1F3B5]`), and adds
  a PNG at 300 dpi of each diagram the document includes, so `cd tex && pdflatex -output-directory=../pdf <name>.tex`
  (twice) makes the PDF ; `README.txt` in the archive tells the rest.
  Write `<mdoc>…</mdoc>` in the code (not in a comment) to write the
  document yourself, with `<equation>`, `<diagram>`, `<metadata>`,
  `<notice/>` and `<listing/>` ; without it, Faust makes a default one.
  The document lists the program and the `.lib` files of faustcode, not
  the libraries of Faust (140 pages for `stdfaust.lib` ; they stay in
  `src/`) : `<listing dependencies="true"/>` in a `<mdoc>` lists them too.
- **PWA** (0.20.0) : Export ▸ Download ▸ `<name>-pwa.zip`, what
  `faust2wasm -pwa` of faustwasm makes, in the page : the saved version,
  compiled as the run view compiles it (mono, or poly at the voices of the
  panel, with the `effect` of the code), and the templates of faustwasm
  0.25.1-exp.8 with the panel of the run view (`webapp/vendor/faust-pwa/`). Serve the folder by HTTP
  (`python3 -m http.server`) ; in HTTPS it installs and runs offline.
  Export ▸ Download ▸ `<name>-svg.zip` : every diagram.
- **Apps** (0.21.0) : Export ▸ Install installs the program at
  once, at the voices of the panel, as an app of faustcode's origin, at
  `apps/<name>/` : its window opens with an Install button (Chrome, Edge ;
  Safari : File ▸ Add to Dock, Share ▸ Add to Home Screen). The files live
  in the cache `faustcode-apps`, served by `webapp/apps/sw.js` (scope
  `apps/` only : faustcode's own pages do not go through it), so the app
  runs offline ; installing the same name again updates it. Clearing the
  data of the site removes the apps.
- Sessions hydrate from the browser's Origin Private File System on
  every load, so closing the tab doesn't lose your patches.

## Drive faustcode from an MCP client

The contract exposes **34 tools** (cf. `tools.json`) covering session
management, audio transport, run-parameter manipulation, MIDI events,
spectrum / audio-quality capture, error retrieval and Faust library
documentation lookup. A local Go bridge (`faustcode-mcp`) speaks MCP
over stdio and brokers every tool call to the browser tab over
`ws://127.0.0.1:7777/ws`.

### 1. Install the bridge

Download the prebuilt binary for your platform from
**<https://github.com/orlarey/faustcode/releases/latest>** —
`darwin-arm64`, `darwin-amd64`, `linux-amd64`, `linux-arm64` or
`windows-amd64.exe`. The webapp's "Setup MCP" panel (open it from the
**MCP** pill in the header) detects your platform and offers the
matching link.

On macOS the binary is unsigned ; strip Gatekeeper's quarantine flag
after the first download :

```sh
chmod +x ./faustcode-mcp-darwin-arm64
xattr -d com.apple.quarantine ./faustcode-mcp-darwin-arm64
mv ./faustcode-mcp-darwin-arm64 ~/bin/faustcode-mcp    # or anywhere on PATH
```

(On Linux, `chmod +x` is enough. On Windows, double-click — Defender
SmartScreen will flag the unsigned `.exe` once ; click "More info → Run
anyway".)

### 2. Tell your MCP client about it

**Claude Desktop** (`~/Library/Application Support/Claude/claude_desktop_config.json`)
or any MCP-aware tool that consumes the standard config :

```json
{
  "mcpServers": {
    "faustcode": {
      "command": "/Users/<you>/bin/faustcode-mcp"
    }
  }
}
```

**Claude Code** (one-liner) :

```sh
claude mcp add faustcode /Users/<you>/bin/faustcode-mcp
claude mcp list      # verify it shows ✓ Connected
```

### 3. Open the webapp

Make sure <https://orlarey.github.io/faustcode/> is open in a browser
tab while you talk to your MCP client. The bridge needs a webapp tab on
the other end to actually execute tool calls — without it, calls return
a friendly `no_webapp` error that tells the assistant what to do.

Only **one** tab can hold the bridge at a time. A second tab opening
sends the first one a `4001 superseded-by-new-tab` close code ; the MCP
pill of the displaced tab goes red and stops reconnecting until you
click **Connect** in the side drawer to take the seat back.

### URL parameters

The webapp recognises these query strings :

- `?mcp=ws://127.0.0.1:7777/ws` — auto-connect to the bridge without
  needing the user to click Connect. Handy for automated browsers,
  embedded contexts or persistent setups.
- `?token=<shared-secret>` — sent in the `WsReady.token` field of the
  handshake (SC-4). The bridge must have been launched with the same
  `--token` flag, otherwise the connection is rejected.

### Which pages may connect

The bridge only answers the public webapp, and pages served by your own
machine (`localhost`, `127.0.0.1`). Any other web page is refused with
an error 403. If you host the webapp elsewhere, start the bridge with
its origin : `--allow-origin https://faust.example.org` (repeatable).
- `?code=…&name=…&view=…&poly=…` — open a shared DSP (cf.
  `spec_share_url.md`).
- `?open=faustmodular:<scene>/<file>` — opens a resource of a scene of
  [faustmodular](https://github.com/orlarey/faustmodular), as its pencil does
  (see below).

## Edit faustmodular modules

faustcode and faustmodular are served by the same site
(`orlarey.github.io/faustcode/` and `/faustmodular/`) : they share the
storage of the browser. A module of a scene of faustmodular is an instance
of a **resource** of the scene, and the code of each resource is a file,
`faustmodular/documents/<scene>/resources/<Name>.dsp`
(`spec_documents.md` ; `Documentation/SCENE-RESOURCES-SPEC.md` of
faustmodular).

The pencil of a module opens that file here, as a document whose origin
is the resource : the header shows `VCO.dsp — faustmodular ▸ My scene ▸ VCO`.
`Cmd/Ctrl-S` compiles it, writes the file (under a lock, and only if it was
not changed in faustmodular meanwhile : else it asks before overwriting),
and rings the channel `faustmodular-resources` : faustmodular recompiles
every instance of the resource in place (the sound goes on ; slider values,
connections and modulations are kept) and answers how many. A code with
errors is not written : faustmodular keeps its version. Reloading either
page breaks nothing ; a save while the scene is closed is read when it
opens. A change made in faustmodular (an undo, a file dropped on the
module) comes back here.

Open… ▸ faustmodular lists the scenes and their resources, and opens one the
same way.

The **faustmodular** button sends the document to the last scene opened in
faustmodular, as a new resource with an instance (a new document, linked to
it) ; for a document of faustmodular, it saves it. `webapp/faustmodular-link.js`.

## Folders of the disk

In Chromium, Open… ▸ Disk ▸ **Mount a folder…** adds a folder of your
computer to faustcode (it stays mounted after a reload ; the browser asks
again for the permission to read it, at the first click). Open… browses it,
its sub-folders, its `.dsp` and `.lib` ; a file opens **in place** : Save
writes it, and only if it was not changed outside since it was read (else it
asks). `import` and `library("foo.lib")` find the `.lib` of the document's
folder first, then the Library's, then Faust's. When you come back to the
page, a file changed outside (another editor, git) is reloaded ; if you have
unsaved changes, a banner offers *Reload* or *Keep mine* (the next Save
overwrites it). A folder whose document is open cannot be unmounted.
`webapp/disk-files.js`.

## Documents

A document has a name, a saved content and one origin, where Save writes :
the Library (the storage of the browser), a file of the disk (Chromium), or
a resource of faustmodular. There are no versions any more : ● in the header
tells that the text differs from the saved content, and the text not saved
is kept for each document. The files and versions of 0.16 to 0.25 became
documents at their current version (`files.json` is kept in `legacy/`).
`spec_documents.md`.

A document may be open in several tabs (0.30.0) : saved in one, it is
reloaded in the others where it is not modified ; where it is, a banner
offers *Reload* (lose the changes made there) or *Keep mine* (the next Save
there overwrites it).

## What's inside

```
webapp/        the browser app (HTML, ES modules, CodeMirror 6 bundle,
               Faust UI vendor, libfaust-wasm runtime)
mcp/           the Go MCP bridge ; speaks MCP over stdio, brokers
               tool calls to the browser tab over WebSocket
tools.json     the shared contract (34 tools, JSON Schemas inlined per
               tool so MCP clients can validate without resolving $defs)
SPECIFICATION.md     architecture and protocol document
webapp/vendor/fauststore/   the library of the stores, a copy built by
                     faustmodular (scripts/update-fauststore.sh)
spec_files_store.md  files, File menu and stores
scripts/serve.py     a no-cache dev server
.github/workflows/   Pages publish + cross-build releases
```

### High-level architecture

```
┌─────────────────────────┐    stdio JSON-RPC    ┌─────────────────┐
│ MCP client              │ ◄───────────────────►│ faustcode-mcp   │
│ (Claude Desktop, …)     │                      │ (Go bridge)     │
└─────────────────────────┘                      └────────┬────────┘
                                                          │ WS 7777
                                                          ▼
                                              ┌──────────────────────┐
                                              │ browser tab          │
                                              │ (faustcode webapp)   │
                                              │                      │
                                              │ • libfaust-wasm      │
                                              │ • WebAudio engine    │
                                              │ • spectrum / OPFS    │
                                              └──────────────────────┘
```

The webapp is just static files served from GitHub Pages (or the local
dev server). All compilation and audio happen in-page via WebAssembly.
The bridge is the only host-side process and only listens on `127.0.0.1`.

## Building from source

### MCP bridge

```sh
cd mcp
make build           # outputs ./faustcode-mcp
make test            # vet + go test ./...
make probe           # round-trip MCP↔bridge↔fake-webapp e2e check
```

Cross-platform release builds are produced by the `release.yml`
workflow on every `v*.*.*` tag and uploaded to GitHub Releases ; the
webapp's "Setup MCP" panel always points to `releases/latest` so users
get the newest binary regardless of how often you cut tags.

### CodeMirror bundle

```sh
./webapp/vendor/codemirror/build-cm6.sh
```

Runs `npx esbuild` inside a transient build directory ; no
`node_modules` is committed. The resulting `cm6.js` (~290 KB) lives
in `webapp/vendor/codemirror/`.

### Faust compiler and libraries

faustcode and faustmodular embed the **same** libfaust and Faust libraries (`stdfaust.lib`...): a module
edited here must compile and sound the same there. Both use `@orlarey/faustwasm` 0.25.1-exp.8
(libfaust 2.97.0, an experimental build with `ondemand`, `upsampling`, `downsampling`, `interleaved`, `oneof`, `spectral` and `convolve`),
copied here from the npm package:

```sh
npm pack @orlarey/faustwasm@0.25.1-exp.8 && tar xzf orlarey-faustwasm-0.25.1-exp.8.tgz
cp package/dist/esm/index.js webapp/faustwasm/index.js
cp package/dist/esm/index.js webapp/vendor/faustwasm/index.js
cp package/libfaust-wasm/libfaust-wasm.{js,data,wasm} webapp/libfaust-wasm/
node scripts/build-doc-index.mjs
```

The last command rebuilds `webapp/faust-doc-index.json`, the documentation of the libraries used by the
completion and the library tools (`search_faust_lib`, `get_faust_symbol`, `list_faust_module`...), from
the `.lib` files of the embedded libfaust; `webapp/doc-index.test.mjs` fails when it is out of date
(`node scripts/build-doc-index.mjs --check` tells the same).

Update both applications together. When faustcode is opened by faustmodular, its ready message carries
its version of libfaust, and faustmodular warns if it differs from its own. (Known issue of libfaust
2.88.0 to 2.90.19, reproduced with `process = _ : + ~ *(0.5);`: `-sg` fails on an assertion in
`sigtyperules.cpp:209` for any recursive program. faustcode no longer uses `-sg`.)

## Troubleshooting

- **macOS : `killed: 9`** — Gatekeeper rejected the binary, usually
  because `com.apple.quarantine` is still attached. Re-run
  `xattr -d com.apple.quarantine ./faustcode-mcp-darwin-arm64`.
- **macOS : binary works once, then `killed: 9` after replacing the
  file in place** — AMFI caches the code signature per path. Either
  `mv newfile oldpath` or `rm oldpath && cp newfile oldpath` to force
  a new inode.
- **MCP pill keeps cycling between green and red** — two tabs are
  fighting for the bridge. Close the spare ones, then click **Connect**
  in the drawer.
- **MCP pill stays grey ("idle") with the webapp open** — the auto-
  connect only fires when `?mcp=…` is in the URL or a saved WS URL
  exists in OPFS. Click **MCP** → **Connect** once.
- **MCP pill stays red on a self-hosted webapp** — the bridge refuses
  the pages it does not know, and says so in its log. Add their origin
  with `--allow-origin` (see *Which pages may connect*).
- **Audio is locked** — visit the **run** view once and click anywhere
  in it. WebAudio refuses to start without a user gesture per tab.

## Licence

MIT (see `LICENSE`).
