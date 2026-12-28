#[cfg(windows)]
fn main() -> std::io::Result<()> {
    use ryco_desktop_security_helper::{protocol, tpm::Tpm};

    protocol::serve(&Tpm, std::io::stdin().lock(), std::io::stdout().lock())
}

#[cfg(not(windows))]
fn main() {
    // macOS has its own helper over the Secure Enclave; other systems have none.
    eprintln!("The Ryco security helper runs on Windows only.");
    std::process::exit(1);
}
