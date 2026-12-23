# Host scripts

| Script | Role |
|---|---|
| `suspend-game.sh`, `resume-game.sh` | Freeze / unfreeze one game plus Steam (SIGSTOP / SIGCONT) |
| `gamectl` | Inspect parked games, `resume-all` rescue |
| `sync-steam-apps.py` | Installed-game list and box art (also generates Sunshine entries when run directly) |
| `test-quick-resume.sh <appidA> <appidB>` | 30-assertion suite, needs two running games |

The launcher uses these when `~/moonlight` does not provide its own. `gamectl verify`
also checks Sunshine wiring that is specific to the original machine; those lines can
fail elsewhere.
