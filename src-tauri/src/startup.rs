use std::{ffi::OsString, path::Path};

/// Accept a single source path from a desktop launch or a command line.
pub(crate) fn requested_tex_path(mut arguments: impl Iterator<Item = OsString>) -> Option<String> {
    let first = arguments.next()?;
    let path = if first == "--" { arguments.next()? } else { first };
    if arguments.next().is_some() {
        return None;
    }
    let extension = Path::new(&path).extension()?.to_str()?;
    if extension != "tex" {
        return None;
    }
    path.into_string().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(args: &[&str]) -> Option<String> {
        requested_tex_path(args.iter().copied().map(OsString::from))
    }

    #[test]
    fn direct_launch_keeps_the_original_tex_path() {
        assert_eq!(
            request(&[r"C:\Drafts and notes\main.tex"]).as_deref(),
            Some(r"C:\Drafts and notes\main.tex"),
        );
        assert_eq!(request(&["--", "-draft.tex"]).as_deref(), Some("-draft.tex"));
    }

    #[test]
    fn unsupported_or_ambiguous_launch_arguments_leave_home_available() {
        for args in [&[][..], &["main.text"], &["draft.pdf"], &["one.tex", "two.tex"], &["--"]] {
            assert_eq!(request(args), None);
        }
    }
}
