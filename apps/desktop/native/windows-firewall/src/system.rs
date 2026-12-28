//! Windows Firewall through its COM interface (`HNetCfg.FwPolicy2`), which gives
//! rules as values, not as text in the language of the system.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use windows::Win32::Foundation::{
    CloseHandle, ERROR_CANCELLED, VARIANT_BOOL, VARIANT_FALSE, VARIANT_TRUE,
};
use windows::Win32::NetworkManagement::WindowsFirewall::*;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance,
    CoInitializeEx, IDispatch,
};
use windows::Win32::System::Ole::IEnumVARIANT;
use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Shell::{
    SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;
use windows::core::{BSTR, HSTRING, Interface, PCWSTR, Result, w};

use crate::policy::{self, Profile, Rule, State};

const DECLINED: u8 = 2;
const FAILED: u8 = 1;
const ELEVATED_WAIT_MS: u32 = 30_000;

/// `status`, `allow` and `remove` run as the person and print one JSON line;
/// `apply` and `clear` are their halves that run as administrator.
pub fn run(arguments: Vec<String>) -> ExitCode {
    let [command, app] = arguments.as_slice() else {
        return ExitCode::from(FAILED);
    };
    let Some(program) = installed_app(app) else {
        return ExitCode::from(FAILED);
    };
    // SAFETY: the first and only initialization of this thread's COM.
    if unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }.is_err() {
        return ExitCode::from(FAILED);
    }
    match command.as_str() {
        "status" => print("state", read_state(&program).map_or("unknown", State::word)),
        "allow" => {
            let outcome = elevate("apply", app);
            // What Windows says now counts, not that the command ran.
            let word = match (outcome, read_state(&program)) {
                (Elevated::Declined, _) => "declined",
                (_, Ok(state)) => state.word(),
                (_, Err(_)) => "unknown",
            };
            print("state", word)
        }
        "remove" => {
            // Uninstalling asks for nothing when there is nothing to remove.
            let ours = read_rules(&program).is_ok_and(|rules| {
                let name = policy::rule_name(app);
                rules.iter().any(|(_, rule_name, _)| *rule_name == name)
            });
            if !ours {
                return ExitCode::SUCCESS;
            }
            match elevate("clear", app) {
                Elevated::Done => ExitCode::SUCCESS,
                Elevated::Declined => ExitCode::from(DECLINED),
                Elevated::Failed => ExitCode::from(FAILED),
            }
        }
        "apply" => exit(clear(&program, app).and_then(|()| add(&program, app))),
        "clear" => exit(clear(&program, app)),
        _ => ExitCode::from(FAILED),
    }
}

fn exit(result: Result<()>) -> ExitCode {
    if result.is_ok() {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(FAILED)
    }
}

/// Both words are this program's own: nothing in them needs escaping.
fn print(key: &str, word: &str) -> ExitCode {
    println!("{{\"{key}\":\"{word}\"}}");
    ExitCode::SUCCESS
}

/// The app this tool was installed with: `<install>\resources\<this>.exe` and
/// `<install>\<app>.exe`.
fn installed_app(app: &str) -> Option<PathBuf> {
    let app = policy::app_file_name(app)?;
    let own = std::env::current_exe().ok()?;
    let program = own.parent()?.parent()?.join(app);
    program.is_file().then_some(program)
}

fn firewall() -> Result<INetFwPolicy2> {
    // SAFETY: COM is initialized on this thread.
    unsafe { CoCreateInstance(&NetFwPolicy2, None, CLSCTX_INPROC_SERVER) }
}

fn is(value: VARIANT_BOOL) -> bool {
    value != VARIANT_FALSE
}

fn read_state(program: &Path) -> Result<State> {
    let policy = firewall()?;
    // SAFETY: calls on the live interface, with values it defines.
    let (profiles, may_change) = unsafe {
        let current = policy.CurrentProfileTypes()?;
        let mut profiles = Vec::new();
        for kind in [
            NET_FW_PROFILE2_DOMAIN,
            NET_FW_PROFILE2_PRIVATE,
            NET_FW_PROFILE2_PUBLIC,
        ] {
            if current & kind.0 != 0 {
                profiles.push(Profile {
                    kind: kind.0,
                    firewall_on: is(policy.get_FirewallEnabled(kind)?),
                    blocks_all: is(policy.get_BlockAllInboundTraffic(kind)?),
                    allows_by_default: policy.get_DefaultInboundAction(kind)?
                        == NET_FW_ACTION_ALLOW,
                });
            }
        }
        (
            profiles,
            policy.LocalPolicyModifyState()? == NET_FW_MODIFY_STATE_OK,
        )
    };
    let rules: Vec<Rule> = read_rules(program)?
        .into_iter()
        .map(|(_, _, rule)| rule)
        .collect();
    Ok(policy::state(&profiles, &rules, may_change))
}

/// Every enabled inbound rule for this program, or for any, with its name.
fn read_rules(program: &Path) -> Result<Vec<(INetFwRule, String, Rule)>> {
    let mut found = Vec::new();
    for_each_rule(&firewall()?, |rule| {
        // SAFETY: calls on the live interface.
        unsafe {
            if rule.Direction()? != NET_FW_RULE_DIR_IN || !is(rule.Enabled()?) {
                return Ok(());
            }
            let application = text(rule.ApplicationName());
            let service = text(rule.ServiceName());
            if !(is_program(&application, program)
                || (application.is_empty() && service.is_empty()))
            {
                return Ok(());
            }
            let described = Rule {
                blocks: rule.Action()? == NET_FW_ACTION_BLOCK,
                profiles: rule.Profiles()?,
                protocol: rule.Protocol()?,
                local_ports: text(rule.LocalPorts()),
                remote_addresses: text(rule.RemoteAddresses()),
            };
            found.push((rule.clone(), text(rule.Name()), described));
        }
        Ok(())
    })?;
    Ok(found)
}

fn text(value: Result<BSTR>) -> String {
    value.map(|value| value.to_string()).unwrap_or_default()
}

/// Windows writes paths as it likes, in lower case too.
fn is_program(application: &str, program: &Path) -> bool {
    !application.is_empty()
        && application.to_lowercase() == program.to_string_lossy().to_lowercase()
}

fn for_each_rule(
    policy: &INetFwPolicy2,
    mut visit: impl FnMut(&INetFwRule) -> Result<()>,
) -> Result<()> {
    // SAFETY: the enumerator writes one variant per call into `item`.
    unsafe {
        let rules: IEnumVARIANT = policy.Rules()?._NewEnum()?.cast()?;
        loop {
            let mut item = [VARIANT::default()];
            let mut fetched = 0;
            if rules.Next(&mut item, &mut fetched).is_err() || fetched == 0 {
                return Ok(());
            }
            // A rule this Windows cannot describe is not one of Ryco's.
            if let Ok(rule) = IDispatch::try_from(&item[0]).and_then(|item| item.cast()) {
                visit(&rule).ok();
            }
        }
    }
}

/// Takes away Ryco's own rules, and the ones Windows wrote against this app when
/// its prompt was dismissed: a block wins over every allow.
fn clear(program: &Path, app: &str) -> Result<()> {
    let policy = firewall()?;
    let name = policy::rule_name(app);
    // SAFETY: calls on the live interfaces.
    unsafe {
        let rules = policy.Rules()?;
        for (index, (rule, rule_name, described)) in read_rules(program)?.into_iter().enumerate() {
            let ours = is_program(&text(rule.ApplicationName()), program);
            if !ours || !(described.blocks || rule_name == name) {
                continue;
            }
            // Rules are removed by name, and Windows' own share theirs with
            // others: this one gets a name of its own first.
            let own = BSTR::from(format!("{name} (removed {} {index})", std::process::id()));
            rule.SetName(&own)?;
            rules.Remove(&own)?;
        }
    }
    Ok(())
}

fn add(program: &Path, app: &str) -> Result<()> {
    let policy = firewall()?;
    for (protocol, ports) in [
        (policy::TCP, policy::TCP_PORTS),
        (policy::UDP, policy::UDP_PORTS),
    ] {
        let rule = new_rule()?;
        // SAFETY: calls on a new rule and the live collection.
        unsafe {
            rule.SetName(&BSTR::from(policy::rule_name(app)))?;
            rule.SetDescription(&BSTR::from(
                "Your other devices reach Ryco on this PC over the local network.",
            ))?;
            rule.SetApplicationName(&BSTR::from(program.to_string_lossy().as_ref()))?;
            // The protocol first: the ports are checked against it.
            rule.SetProtocol(protocol)?;
            rule.SetLocalPorts(&BSTR::from(ports))?;
            rule.SetRemoteAddresses(&BSTR::from(policy::LOCAL_SUBNET))?;
            rule.SetDirection(NET_FW_RULE_DIR_IN)?;
            rule.SetProfiles(policy::PRIVATE)?;
            rule.SetAction(NET_FW_ACTION_ALLOW)?;
            rule.SetEnabled(VARIANT_TRUE)?;
            policy.Rules()?.Add(&rule)?;
        }
    }
    Ok(())
}

fn new_rule() -> Result<INetFwRule> {
    // SAFETY: COM is initialized on this thread.
    unsafe { CoCreateInstance(&NetFwRule, None, CLSCTX_INPROC_SERVER) }
}

enum Elevated {
    Done,
    Declined,
    Failed,
}

/// This program once more, as administrator. Windows asks the person first.
fn elevate(command: &str, app: &str) -> Elevated {
    let Ok(own) = std::env::current_exe() else {
        return Elevated::Failed;
    };
    let file = HSTRING::from(own.as_os_str());
    // `app` passed `policy::app_file_name`: letters, digits, spaces, - and _.
    let parameters = HSTRING::from(format!("{command} \"{app}\""));
    let mut request = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC,
        lpVerb: w!("runas"),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(parameters.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    // SAFETY: the structure and the strings it points to outlive the call.
    if let Err(error) = unsafe { ShellExecuteExW(&mut request) } {
        let declined = error.code() == ERROR_CANCELLED.to_hresult();
        return if declined {
            Elevated::Declined
        } else {
            Elevated::Failed
        };
    }
    if request.hProcess.is_invalid() {
        return Elevated::Failed;
    }
    let mut code = u32::MAX;
    // SAFETY: the process handle is ours to wait on, read and close.
    unsafe {
        WaitForSingleObject(request.hProcess, ELEVATED_WAIT_MS);
        GetExitCodeProcess(request.hProcess, &mut code).ok();
        CloseHandle(request.hProcess).ok();
    }
    if code == 0 {
        Elevated::Done
    } else {
        Elevated::Failed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const APP: &str = "Ryco CI.exe";

    /// As Windows does when its prompt is dismissed: one rule per protocol, all
    /// ports, both under the program's description.
    fn dismissed(program: &str) {
        for protocol in [policy::TCP, policy::UDP] {
            let rule = new_rule().unwrap();
            // SAFETY: calls on a new rule and the live collection.
            unsafe {
                rule.SetName(&BSTR::from("Ryco CI")).unwrap();
                rule.SetApplicationName(&BSTR::from(program)).unwrap();
                rule.SetProtocol(protocol).unwrap();
                rule.SetDirection(NET_FW_RULE_DIR_IN).unwrap();
                rule.SetProfiles(policy::PRIVATE | policy::PUBLIC).unwrap();
                rule.SetAction(NET_FW_ACTION_BLOCK).unwrap();
                rule.SetEnabled(VARIANT_TRUE).unwrap();
                firewall().unwrap().Rules().unwrap().Add(&rule).unwrap();
            }
        }
    }

    fn of(program: &Path) -> Vec<Rule> {
        read_rules(program)
            .unwrap()
            .into_iter()
            // SAFETY: a call on the live interface.
            .filter(|(rule, _, _)| is_program(&text(unsafe { rule.ApplicationName() }), program))
            .map(|(_, _, rule)| rule)
            .collect()
    }

    #[test]
    #[ignore = "changes this PC's firewall rules: run as administrator"]
    fn replaces_what_kept_devices_out_and_leaves_other_programs_alone() {
        // SAFETY: the first initialization of this thread's COM.
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.unwrap();
        let program = PathBuf::from(r"C:\Ryco CI\Ryco CI.exe");
        let other = PathBuf::from(r"C:\Ryco CI\Another.exe");
        dismissed(r"c:\ryco ci\ryco ci.exe");
        dismissed(r"C:\Ryco CI\Another.exe");
        assert_eq!(of(&program).len(), 2);

        // Twice, as after a second press.
        for _ in 0..2 {
            clear(&program, APP).unwrap();
            add(&program, APP).unwrap();
            let rules = of(&program);
            assert_eq!(rules.len(), 2);
            for rule in rules {
                assert!(!rule.blocks);
                assert_eq!(rule.profiles, policy::PRIVATE);
                assert_eq!(rule.remote_addresses, policy::LOCAL_SUBNET);
                let ports = if rule.protocol == policy::TCP {
                    policy::TCP_PORTS
                } else {
                    policy::UDP_PORTS
                };
                assert_eq!(rule.local_ports, ports);
            }
        }
        assert_eq!(of(&other).len(), 2);
        assert_ne!(read_state(&program).unwrap(), State::Closed);
        clear(&program, APP).unwrap();
        clear(&other, "Another.exe").unwrap();
        assert!(of(&program).is_empty() && of(&other).is_empty());
    }
}
