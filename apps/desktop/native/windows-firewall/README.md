# Ryco's rules in Windows Firewall

Windows keeps the account's other devices from reaching Ryco on this PC until a rule lets them in.
Its own prompt asks once, and dismissing it writes rules that _block_ the program, which win over any
rule that allows it. This tool reads how things stand, and changes it once the person pressed the
button and agreed to Windows' prompt for administrators (UAC).

    ryco-windows-firewall status "Ryco.exe"   {"state":"open|closed|public-network|managed|unknown"}
    ryco-windows-firewall allow "Ryco.exe"    asks, then the same answer, or {"state":"declined"}
    ryco-windows-firewall remove "Ryco.exe"   for the uninstaller; asks only if the rules exist

`allow` starts the tool again as administrator. That run

- takes only the app's file name, and finds the app one folder above itself: it cannot be pointed at
  another program;
- removes this program's inbound block rules and Ryco's earlier ones, and nothing else;
- adds two rules named "Ryco (local network)": TCP 3783-3797 and UDP 5353, for this program, on
  private networks, from the local subnet.

It speaks to the firewall's COM interface, so nothing depends on the language of the system, and no
shell or PowerShell is started. `src/policy.rs` holds what a state means and runs its tests on any
system. The test that writes rules needs an administrator and is skipped unless asked for:
`cargo test -- --ignored`.
