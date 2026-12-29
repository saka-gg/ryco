#[cfg(windows)]
fn main() -> std::io::Result<()> {
    use ryco_desktop_security_helper::{protocol, tpm::Tpm, windows_store::WindowsStore};

    let arguments: Vec<_> = std::env::args_os().skip(1).collect();
    let (input, output) = (std::io::stdin().lock(), std::io::stdout().lock());
    match arguments.as_slice() {
        [] => protocol::serve(&Tpm, input, output),
        [store] if store == "--windows-store" => protocol::serve(&WindowsStore, input, output),
        _ => std::process::exit(2),
    }
}

#[cfg(not(windows))]
fn main() {
    // macOS has its own helper over the Secure Enclave; other systems have none.
    eprintln!("The Ryco security helper runs on Windows only.");
    std::process::exit(1);
}
