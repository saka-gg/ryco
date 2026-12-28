/// What a request can fail with. The desktop hears only these words, never a
/// status code, a path or anything of the request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HelperError {
    InvalidRequest,
    /// No TPM, or one that cannot hold a P-256 key.
    Unavailable,
    /// The TPM works and no longer knows this key: it was cleared, or replaced.
    KeyLost,
    OperationFailed,
}

impl HelperError {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid_request",
            Self::Unavailable => "unavailable",
            Self::KeyLost => "key_lost",
            Self::OperationFailed => "operation_failed",
        }
    }
}

pub type Result<T> = std::result::Result<T, HelperError>;
