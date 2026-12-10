# desk-autopilot: memory on WSL

Part of desk-autopilot, read at Stage 0b before starting the memory watch, only where config §2
"Running on WSL?" is `yes`, alongside `concurrency-and-memory.md`. It binds exactly as the core
`SKILL.md` does.

### On WSL (config §2 "Running on WSL?" = yes)

`free -h` and the guest's `MemTotal` report the `.wslconfig` grant, but VmmemWSL can only grow as far
as **Windows has free RAM**, and nothing in the guest can see that. On a 31.7GB host with ~13GB held
by Windows and a 24GB grant, the working ceiling was ~16GB, ~19GB on swap, and concurrency 4 tripped
host exhaustion within 15 minutes while guest `avail` still read 7.4GB, so the ladder alone said only
"hold". What you watch on the host follows the mem lease kind's mode (`desk-env lease mode mem`):

- **`shadow` or `on`**: start no `Monitor` on Windows free memory. The pass reads it itself: each
  pass on WSL reads it (the `powershell.exe` command below) and holds every spawn while it is under
  2GB, naming the reading (`memory: Windows free memory is 1.2G, under 2G on this WSL host`), whatever
  vmmem reads against its grant: on 8 Dec Windows fell to 0.3GB free with vmmem under the VMMEM-HIGH
  line, and the `/mnt/c` mount then failed with EIO and stopped every session until `wsl --shutdown`.
  Once held, the hold stays until two readings in a row are back over 2GB. A reading that fails holds
  nothing, and the pass says the figure could not be read. The other signals that came before real
  harm are the guest's; `desk-env mem watch` reads them on every Linux host
  (concurrency-and-memory.md says what each line asks), and the pass holds spawns on them too.
- **`off`**: the pass ignores those signals, so run a third `Monitor` on the host figure as before:
  Windows free under 3GB for 2 minutes:

  ```bash
  powershell.exe -NoProfile -Command "(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB"
  ```

Before acting on an alert, split it: a large `Cached` with low `AnonPages` in `/proc/meminfo` is page
cache WSL returns lazily (`autoMemoryReclaim=gradual` in `.wslconfig` helps). If the host is low while
VmmemWSL is under the ceiling, the pressure is on the Windows side and lowering concurrency will not
fix it.
