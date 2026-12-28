Output examples/demo.gif
Set Shell bash
Set Theme "Catppuccin Mocha"
Set FontSize 22
Set Width 1280
Set Height 620
Set Padding 24
Set WindowBar Colorful
Set Framerate 15
Set TypingSpeed 24ms
Set CursorBlink false

# Run from the repo root after npm ci && npm run build. Work in a fresh directory.
Hide
Set TypingSpeed 1ms
Type `CLI="$PWD/dist/index.js"; work=$(mktemp -d) && mkdir "$work/examples" && cp -R examples/{files.json,call.json,notes} "$work/examples/" && cd "$work" || exit 1`
Enter
Type `mcp-to-skill() { node "$CLI" "$@" 2>server.log || cat server.log; }; PS1='\[\e[1;36m\]$ \[\e[0m\]'`
Enter
Type `mcp-to-skill doctor --config examples/files.json >/dev/null && clear`
Enter
Wait+Line /^\$$/
Set TypingSpeed 24ms
Show
Type "mcp-to-skill generate --mcp-config examples/files.json --output-dir notes"
Enter
Wait+Line /^\$$/
Sleep 1s
Type "grep '^- ' notes/SKILL.md | head -2 | cut -d'`' -f2"
Enter
Sleep 2s
Type "cat examples/call.json"
Enter
Sleep 1s
Type "mcp-to-skill exec --config notes/mcp-config.json --call-file examples/call.json"
Enter
Wait+Line /^\$$/
Sleep 4s
Hide
Type `cd / && rm -r "$work"`
Enter
Sleep 200ms
