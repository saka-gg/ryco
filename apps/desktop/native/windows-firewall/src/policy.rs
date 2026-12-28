//! What the rules say, apart from how Windows is asked for them.

/// Where Ryco takes connections of the account's own devices
/// (`LOCAL_NETWORK_PORTS`), and of the app that adds this PC (`NEARBY_PORTS`),
/// in `packages/shared/src/localNetworkAddresses.ts`.
pub const TCP_PORTS: &str = "3783-3797";
/// Multicast DNS: the question which devices wait to be added.
pub const UDP_PORTS: &str = "5353";
/// The port that decides whether the account's devices reach this PC.
const MAIN_PORT: u16 = 3783;
pub const LOCAL_SUBNET: &str = "LocalSubnet";

pub const TCP: i32 = 6;
pub const UDP: i32 = 17;
const ANY_PROTOCOL: i32 = 256;

pub const DOMAIN: i32 = 1;
pub const PRIVATE: i32 = 2;
pub const PUBLIC: i32 = 4;

/// An inbound rule, enabled, as far as it matters here.
#[derive(Debug, Clone)]
pub struct Rule {
    pub blocks: bool,
    /// Bits of the network profiles it holds on.
    pub profiles: i32,
    pub protocol: i32,
    /// `*`, or ports and ranges with commas between them.
    pub local_ports: String,
    pub remote_addresses: String,
}

/// One kind of network this PC is on right now.
#[derive(Debug, Clone, Copy)]
pub struct Profile {
    pub kind: i32,
    pub firewall_on: bool,
    /// "Block all incoming connections, including those in the list of allowed apps".
    pub blocks_all: bool,
    pub allows_by_default: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    /// The other devices reach this PC.
    Open,
    /// No rule lets them in, or one keeps them out: `allow` changes that.
    Closed,
    /// This PC treats its network as a public one, where Ryco opens nothing.
    PublicNetwork,
    /// An administrator, or a setting above the rules, decides.
    Managed,
}

impl State {
    pub fn word(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Closed => "closed",
            Self::PublicNetwork => "public-network",
            Self::Managed => "managed",
        }
    }
}

/// `rules`: the ones for Ryco's program, or for any program. `may_change`: a rule added on this PC
/// counts, no policy of an organization stands above it.
pub fn state(active: &[Profile], rules: &[Rule], may_change: bool) -> State {
    let open = |profile: &Profile| {
        !profile.firewall_on || {
            let mut matching = rules
                .iter()
                .filter(|rule| applies(rule, profile.kind))
                .peekable();
            let allowed = matching.peek().is_some() || profile.allows_by_default;
            // A block wins over any allow.
            !profile.blocks_all && allowed && matching.all(|rule| !rule.blocks)
        }
    };
    if active.iter().any(open) {
        return State::Open;
    }
    // The rules hold on a private network only.
    let mut home = active
        .iter()
        .filter(|profile| profile.kind == PRIVATE)
        .peekable();
    if home.peek().is_none() && active.iter().all(|profile| profile.kind == PUBLIC) {
        return State::PublicNetwork;
    }
    if !may_change || home.all(|profile| profile.blocks_all) {
        return State::Managed;
    }
    State::Closed
}

fn applies(rule: &Rule, profile: i32) -> bool {
    rule.profiles & profile != 0
        && (rule.protocol == TCP || rule.protocol == ANY_PROTOCOL)
        && covers(&rule.local_ports, MAIN_PORT)
        // One that lets in a few addresses says nothing about the network's.
        && (rule.blocks || reaches_the_network(&rule.remote_addresses))
}

fn covers(ports: &str, port: u16) -> bool {
    let ports = ports.trim();
    ports.is_empty()
        || ports.split(',').map(str::trim).any(|part| {
            part == "*"
                || part.parse() == Ok(port)
                || part.split_once('-').is_some_and(|(first, last)| {
                    matches!(
                        (first.trim().parse::<u16>(), last.trim().parse::<u16>()),
                        (Ok(first), Ok(last)) if (first..=last).contains(&port)
                    )
                })
        })
}

fn reaches_the_network(addresses: &str) -> bool {
    let addresses = addresses.trim();
    addresses.is_empty()
        || addresses.split(',').map(str::trim).any(|address| {
            address == "*"
                || address.eq_ignore_ascii_case("any")
                || address.eq_ignore_ascii_case(LOCAL_SUBNET)
        })
}

/// The app's own file name, or nothing for anything that could be a path, a
/// switch or a second argument.
pub fn app_file_name(name: &str) -> Option<&str> {
    let stem = name.strip_suffix(".exe")?;
    let plain = !stem.is_empty()
        && stem.len() <= 64
        && stem.starts_with(|first: char| first.is_ascii_alphanumeric())
        && stem.ends_with(|last: char| last.is_ascii_alphanumeric())
        && stem
            .chars()
            .all(|char| char.is_ascii_alphanumeric() || " -_".contains(char));
    plain.then_some(name)
}

/// "Ryco (local network)": what Windows lists the rules under.
pub fn rule_name(app: &str) -> String {
    format!("{} (local network)", app.trim_end_matches(".exe"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on(kind: i32) -> Profile {
        Profile {
            kind,
            firewall_on: true,
            blocks_all: false,
            allows_by_default: false,
        }
    }

    fn rule(blocks: bool, profiles: i32, local_ports: &str) -> Rule {
        Rule {
            blocks,
            profiles,
            protocol: TCP,
            local_ports: local_ports.into(),
            remote_addresses: "*".into(),
        }
    }

    fn ours() -> Rule {
        Rule {
            remote_addresses: LOCAL_SUBNET.into(),
            ..rule(false, PRIVATE, TCP_PORTS)
        }
    }

    #[test]
    fn is_closed_until_a_rule_lets_the_network_in() {
        assert_eq!(state(&[on(PRIVATE)], &[], true), State::Closed);
        assert_eq!(state(&[on(PRIVATE)], &[ours()], true), State::Open);
        // What Windows' own prompt writes: the program, every port, one protocol.
        assert_eq!(
            state(&[on(PRIVATE)], &[rule(false, PRIVATE, "*")], true),
            State::Open
        );
        let udp = Rule {
            protocol: UDP,
            ..rule(false, PRIVATE, "*")
        };
        assert_eq!(state(&[on(PRIVATE)], &[udp], true), State::Closed);
        let one_address = Rule {
            remote_addresses: "192.168.1.7/32".into(),
            ..ours()
        };
        assert_eq!(state(&[on(PRIVATE)], &[one_address], true), State::Closed);
        assert_eq!(
            state(&[on(PRIVATE)], &[rule(false, PRIVATE, "80,443")], true),
            State::Closed
        );
    }

    #[test]
    fn a_dismissed_prompt_keeps_devices_out_whatever_else_allows_them() {
        let dismissed = rule(true, PRIVATE | PUBLIC, "*");
        assert_eq!(
            state(&[on(PRIVATE)], &[ours(), dismissed], true),
            State::Closed
        );
    }

    #[test]
    fn a_public_network_stays_closed_unless_the_person_opened_it() {
        assert_eq!(state(&[on(PUBLIC)], &[ours()], true), State::PublicNetwork);
        assert_eq!(
            state(&[on(PUBLIC)], &[rule(false, PUBLIC, "*")], true),
            State::Open
        );
        // A virtual adapter's public network beside the one at home.
        assert_eq!(
            state(&[on(PUBLIC), on(PRIVATE)], &[ours()], true),
            State::Open
        );
        assert_eq!(state(&[on(PUBLIC), on(PRIVATE)], &[], true), State::Closed);
    }

    #[test]
    fn a_firewall_that_is_off_or_managed_is_said_so() {
        let off = Profile {
            firewall_on: false,
            ..on(PRIVATE)
        };
        assert_eq!(state(&[off], &[], true), State::Open);
        let shut = Profile {
            blocks_all: true,
            ..on(PRIVATE)
        };
        assert_eq!(state(&[shut], &[ours()], true), State::Managed);
        assert_eq!(state(&[on(PRIVATE)], &[], false), State::Managed);
        // An organization's own network.
        assert_eq!(state(&[on(DOMAIN)], &[], true), State::Managed);
        let lax = Profile {
            allows_by_default: true,
            ..on(PRIVATE)
        };
        assert_eq!(state(&[lax], &[], true), State::Open);
    }

    #[test]
    fn takes_a_plain_file_name_only() {
        assert_eq!(app_file_name("Ryco Nightly.exe"), Some("Ryco Nightly.exe"));
        assert_eq!(
            rule_name("Ryco Nightly.exe"),
            "Ryco Nightly (local network)"
        );
        for bad in [
            "",
            ".exe",
            "Ryco",
            "..\\Ryco.exe",
            "C:Ryco.exe",
            "Ry\"co.exe",
            "-x.exe ",
            " a.exe",
            "a/b.exe",
        ] {
            assert_eq!(app_file_name(bad), None, "{bad}");
        }
    }
}
