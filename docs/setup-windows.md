# Windows Server: one-time setup

Liminal Homelab reaches Windows over SSH (the built-in OpenSSH Server) running
PowerShell. Nothing listens on the network for it besides SSH, and nothing on the
machine connects back to it.

## 1. Install and start OpenSSH Server

In an elevated PowerShell on the Windows Server:

```powershell
Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Set-Service -Name sshd -StartupType Automatic
Start-Service sshd
# The capability normally creates this rule open to every address; make sure it exists,
# then limit it to the app's VM (Set-NetFirewallRule changes the rule that is already there):
if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True `
    -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null
}
Set-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -Profile Any -RemoteAddress 192.168.1.50
Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' | Get-NetFirewallAddressFilter | Select-Object RemoteAddress
```

Replace `192.168.1.50` with the address of the Liminal VM. The last line shows that address
only. The built-in rule applies only to the *Private* network profile, and a new server's
network is usually *Public*; `-Profile Any` makes the rule apply there too, still for the app's
VM only. (An earlier version of this guide created the rule with `-ErrorAction
SilentlyContinue`; on Windows Server 2025, where the rule already exists, that did nothing:
SSH stayed unreachable on a Public network, or open to every address on a Private one. Run the
lines above once more if you used it.)

## 2. Authorize the key

Add the target in Liminal first: it generates a key for this machine and shows the
public half. Administrators' keys go in one shared file, which must only be
readable by Administrators and SYSTEM:

```powershell
$key = 'ssh-ed25519 AAAA... liminal-dc01-key'   # paste the public key from the app
Add-Content -Path C:\ProgramData\ssh\administrators_authorized_keys -Value $key
icacls.exe C:\ProgramData\ssh\administrators_authorized_keys /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'
```

Use an account in the local Administrators group (on a domain controller: a
dedicated domain account in the built-in Administrators group). Installing updates
needs administrator rights.

## 3. Optional: PowerShell as the default shell

Not required (the app starts PowerShell itself), but convenient for you:

```powershell
New-ItemProperty -Path 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -Value 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -PropertyType String -Force
```

## 4. Test, confirm the host key, install the helper

In Liminal: Targets > the machine > Test. Compare the host key fingerprint with
`ssh-keygen -lf C:\ProgramData\ssh\ssh_host_ed25519_key.pub` and confirm it.

Windows does not allow installing updates from a remote session, so a small helper
runs them on the machine: Targets > the machine > Helper shows exactly what will be
installed, then installs it over SSH. The connection test reports whether it is
present and its version.

| | |
| --- | --- |
| Folder | `C:\ProgramData\LiminalHelper\` with `bin`, `inbox`, `running`, `done`, `logs` |
| Permissions | only SYSTEM and Administrators (inheritance removed) |
| Scheduled task | `\Liminal\LiminalHelper`, runs as SYSTEM, on demand only, no time trigger |
| Network | none: no listener, no outbound connections, no stored credentials |
| Logs | `logs\<job>.log` (text) and `logs\<job>.jsonl`, pruned after 30 days |

Anyone who can write to the job folders can run code as SYSTEM. That is why only
SYSTEM and Administrators can.

Helper 1.1 (item 16; this version ships 1.1.3) also runs scheduled scripts and software installs: a PowerShell
script with its parameters (read from a file the script's wrapper deletes, never on a
command line), a zip package (its SHA-256 checked before anything is extracted, extracted
to a temporary folder, the install command run as SYSTEM, everything removed afterwards,
also when it fails), and winget packages (winget.exe found inside the installed App
Installer package folder, since it is not on the path for SYSTEM). After a restart of the
machine it starts Windows Update again, but never an interrupted script or install. A
machine with helper 1.0.0 keeps patching; scripts and installs need 1.1.0 or later, and the
preflight says so; winget installs need 1.1.3 (it puts winget's framework packages on its
PATH, without which winget cannot start as SYSTEM). Zip installs with a file rule, winget
installs, PowerShell scripts on a schedule with a secret (a failing one rolled back) and
detection by registry value or command ran for real on Windows Server 2025
(docs/verification-log.md, items 25 to 27 and 48). Windows Server 2019 and 2022 have not: try
a new kind of job on one machine first (docs/first-real-test.md, scenario E).

To deploy the helper by hand or by GPO instead, copy `deploy/windows/helper/` from
the repository and run, as an administrator:

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

To remove it: `powershell -ExecutionPolicy Bypass -File uninstall.ps1`.
