#[cfg(windows)]
fn main() -> std::process::ExitCode {
    ryco_windows_firewall::system::run(std::env::args().skip(1).collect())
}

#[cfg(not(windows))]
fn main() {
    eprintln!("Windows Firewall is on Windows only.");
    std::process::exit(1);
}
